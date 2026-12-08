// Mind: needs/drives, episodic memory, lessons from failures, reflection, inner thoughts, and self-driven
// development (player-like progression) - mostly rule based so it costs no AI tokens; the AI only "thinks"
// occasionally with a compact summary of this mind.
const log = require('./log')
const More = require('./more')

// what a new player works toward, in order (each is crafted from scratch by makeItem)
const PROGRESSION = ['crafting_table', 'wooden_pickaxe', 'wooden_sword', 'wooden_axe', 'stone_pickaxe', 'stone_sword', 'stone_axe', 'stone_shovel', 'furnace', 'torch', 'chest', 'bucket', 'iron_pickaxe', 'iron_sword', 'iron_axe', 'iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots', 'shield', 'bow', 'diamond_pickaxe']
const FOOD = /^(apple|bread|cooked_|baked_potato|golden_apple|carrot|melon_slice|sweet_berries|dried_kelp|pumpkin_pie|cookie)/

class Mind {
  constructor (c) {
    this.c = c
    const s = c.saved
    s.mind = s.mind || { memories: [], thoughts: [], lessons: [], relations: {}, progress: {}, born: Date.now() }
    this.m = s.mind
    this.needs = { hunger: 0, safety: 0, rest: 0, social: 0, resources: 0 }
    this.failures = new Map()
    this.lastDev = 0
    this.lastReflect = Date.now()
  }

  note (text, importance = 1) {
    this.m.memories.push({ t: Date.now(), text: String(text).slice(0, 160), imp: importance })
    if (this.m.memories.length > 150) { this.m.memories.sort((a, b) => b.imp - a.imp || b.t - a.t); this.m.memories = this.m.memories.slice(0, 110).sort((a, b) => a.t - b.t) }
    if (/failed|could not|cannot|denied|unknown|no recipe|need /i.test(text)) this.lesson(text)
  }

  lesson (text) {
    const key = String(text).slice(0, 60)
    this.failures.set(key, (this.failures.get(key) || 0) + 1)
    if (!this.m.lessons.includes(key)) { this.m.lessons.push(key); if (this.m.lessons.length > 12) this.m.lessons.shift() }
    this.c.save()
  }

  think (text) { this.m.thoughts.push({ t: Date.now(), text: String(text).slice(0, 200) }); if (this.m.thoughts.length > 30) this.m.thoughts.shift(); this.c.save() }

  relate (name, note) { const r = this.m.relations[name] || (this.m.relations[name] = { n: 0, note: '' }); r.n++; if (note) r.note = String(note).slice(0, 80) }

  updateNeeds () {
    const b = this.c.bot
    const food = b.inventory.some(it => it && FOOD.test(b.itemName(it) || ''))
    this.needs.hunger = (20 - (b.foods ?? 20)) / 20 + (food ? 0 : 0.3)
    this.needs.safety = Math.min(1, (20 - (b.health ?? 20)) / 20 + b.hostileMobs(12).length * 0.2)
    this.needs.rest = b.isNight() ? 0.7 : 0.1
    this.needs.social = Math.min(1, (Date.now() - (this.c.lastChatAt || 0)) / 3600000)
    const missing = PROGRESSION.find(i => !this.have(i))
    this.needs.resources = missing ? 0.5 : 0.1
    this.missing = missing
  }

  have (item) {
    const b = this.c.bot
    if (/^(iron|diamond|golden|stone|wooden|leather)_(helmet|chestplate|leggings|boots)$/.test(item)) return b.armor.some(a => b.itemName(a) === item) || b.countItem(n => n === item) > 0
    if (item === 'crafting_table' || item === 'furnace' || item === 'chest') return b.countItem(n => n === item) > 0 || !!b.world.findBlocks(b.pos, n => n === item, 24, 1)[0] || !!this.m.progress[item]
    return b.countItem(n => n === item) > 0
  }

  summary () {
    const n = this.needs
    return {
      needs: Object.fromEntries(Object.entries(n).map(([k, v]) => [k, Math.round(v * 100) / 100])),
      nextDevelopmentStep: this.missing || 'all basics done',
      goals: this.c.saved.goals || [],
      recentMemories: this.m.memories.slice(-6).map(x => x.text),
      lessons: this.m.lessons.slice(-5),
      lastThoughts: this.m.thoughts.slice(-2).map(x => x.text)
    }
  }

  // called every ~20s when nothing else is going on
  async tick () {
    const c = this.c; const b = c.bot
    if (!b.spawned || b.dead || c.task || c.skillRun) return
    this.updateNeeds()
    // 1) hunger without food -> hunt/forage (no AI)
    if (this.needs.hunger > 0.55 && !b.inventory.some(it => it && FOOD.test(b.itemName(it) || ''))) {
      const prey = ['cow', 'pig', 'sheep', 'chicken'].find(t => More.nearestMob(b, t, 40).length)
      if (prey) { c.startTask('hunt', async (signal) => { const r = await More.animal(c, signal, prey, 'kill'); const raw = ['beef', 'porkchop', 'mutton', 'chicken'].find(i => b.countItem(x => x === i) > 0); if (raw) await More.smeltItems(c, raw, 4, signal); this.note(`hunted ${prey}: ${r.ok}`, 2) }); return }
    }
    // 1b) autonomous quest chain (wood -> stone -> iron -> diamonds ...), backs off after failures, yields to people talking to it
    if (c.cfg.autonomy !== false && Date.now() - (c.lastChatAt || 0) > 90000 && Date.now() > (this.questCool || 0) && (c.saved.mindReady || c.saved.stage === 'done' || c.cfg.autonomy === true)) {
      this.questCool = Date.now() + 15000
      c.startTask('quest', async (signal) => {
        const r = await require('./quest').auto(c, signal)
        if (!r.ok) { this.failures.set('quest ' + r.stage, (this.failures.get('quest ' + r.stage) || 0) + 1); this.questCool = Date.now() + 60000 * Math.min(10, this.failures.get('quest ' + r.stage)); this.note(`quest ${r.stage} failed: ${r.reason}`, 2) } else this.questCool = Date.now() + 600000
      })
      return
    }
    // 2) self-development: craft the next missing basic (once per few minutes, skip things that keep failing)
    if (c.cfg.autoDevelop !== false && Date.now() - this.lastDev > 120000 && (c.saved.mindReady || c.saved.stage === 'done')) {
      this.lastDev = Date.now()
      const nxt = PROGRESSION.find(i => !this.have(i) && (this.failures.get('dev ' + i) || 0) < 2)
      if (nxt) {
        c.startTask('develop ' + nxt, async (signal) => {
          const r = await More.makeItem(c, nxt, 1, signal)
          if (r.ok) { this.m.progress[nxt] = Date.now(); this.note('learned to make ' + nxt, 3); if (/pickaxe|sword|axe|helmet|chestplate|leggings|boots/.test(nxt)) { await b.cont.equipBestArmor().catch(() => {}); await b.cont.equipBestWeapon().catch(() => {}) } }
          else { this.failures.set('dev ' + nxt, (this.failures.get('dev ' + nxt) || 0) + 1); this.note(`could not make ${nxt}: ${r.reason}`, 1) }
          c.save()
        })
        return
      }
    }
    // 3) reflection (rarely): compress recent memories into a lesson/thought via the AI, only if there is budget
    if (Date.now() - this.lastReflect > 25 * 60000 && c.agent.enabled && c.agent.enabled()) {
      this.lastReflect = Date.now()
      c.agent.idle('REFLECT: here is your mind state ' + JSON.stringify(this.summary()) + '. Think briefly (1-2 sentences) about what you have learned and what to do next as a player; call set goal via the goal tool if useful. Do not chat publicly unless a player is near.')
    }
  }
}

Mind.PROGRESSION = PROGRESSION
module.exports = Mind
