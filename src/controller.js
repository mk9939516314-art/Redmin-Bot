// Controller: connects chat → brain → actions, runs one task at a time, and keeps the bot
// "alive" like a normal member when idle (looks at people, wanders, keeps stock of blocks).
const fs = require('fs')
const path = require('path')
const { Vec3 } = require('vec3')
const Builder = require('./builder')
const Gatherer = require('./gatherer')
const Miner = require('./miner')
const Agent = require('./agent')
const Life = require('./life')
const More = require('./more')
const log = require('./log')

class Controller {
  constructor (bot, cfg) {
    this.bot = bot
    this.cfg = cfg
    this.builder = new Builder(bot)
    this.gatherer = new Gatherer(bot)
    this.miner = new Miner(bot)
    this.agent = new Agent(this, cfg)
    this.life = new Life(this)
    this.lastRequester = ''
    this.opOk = null
    this.task = null // { name, signal, promise }
    this.lastSeen = new Map()
    this.statePath = path.join(cfg.dataFolder, 'state.json')
    this.saved = this.load()
    this.mind = new (require('./mind'))(this)
    this.modes = new (require('./modes'))(this)
    this.oracle = new (require('./oracle'))(this)
    this.persona = new (require('./persona'))(this)
    this.selfdev = new (require('./selfdev'))(this)
    this.cooldown = new Map()
    this.talking = new Map()
    this.lastChatAt = 0
    this.thinking = Promise.resolve()

    bot.on('chat', (c) => this.onChat(c))
    bot.on('spawn', () => this.onSpawn())
    bot.on('death', () => { this.stopTask(); this.report('you died and respawned') })
    bot.on('respawn', () => {
      setTimeout(() => this.protect(), 2500)
      // recover dropped items at the place we died
      const dp = bot.deathPos
      if (dp && !this.task) setTimeout(() => this.startTask('recover items', async (signal) => {
        await bot.goto(dp, 2, { signal, timeoutMs: 120000 })
        await this.miner.pickup(signal, 12)
        await bot.cont.equipBestArmor().catch(() => {}); await bot.cont.equipBestWeapon().catch(() => {})
        this.report('recovered items near death spot. inventory: ' + JSON.stringify(bot.inventorySummary()))
      }), 4000)
    })
  }

  load () {
    try { return JSON.parse(fs.readFileSync(this.statePath, 'utf8')) } catch (e) { return {} }
  }

  save () {
    try { fs.mkdirSync(this.cfg.dataFolder, { recursive: true }); fs.writeFileSync(this.statePath, JSON.stringify(this.saved, null, 2)) } catch (e) {}
  }

  onSpawn () {
    clearInterval(this.idleTimer)
    this.idleTimer = setInterval(() => this.idleTick().catch(e => log.debug('idle', e.message)), 1000)
    if (process.env.TEST_SCRIPT && !this._scripted) { this._scripted = true; try { const l = JSON.parse(process.env.TEST_SCRIPT); setTimeout(() => this.runScript(l).catch(e => log.error('script', e.stack)), 8000) } catch (e) { log.error('bad TEST_SCRIPT') } }
    if (process.env.TEST_CHAT && !this._chatTest) { this._chatTest = true; try { const l = JSON.parse(process.env.TEST_CHAT); l.forEach((m, i) => setTimeout(() => this.onChat({ username: m[0], message: m[1], whisper: false }), 9000 + i * 22000)) } catch (e) { log.error('bad TEST_CHAT') } }
    setTimeout(() => this.protect(), 4000)
    this.life.start()
    if (this.cfg.modes !== false) this.modes.start()
    this.oracle.start(); if (this.cfg.persona !== false) this.persona.start()
    if (!this.mindTimer) this.mindTimer = setInterval(() => this.mind.tick().catch(e => log.debug('mind', e.message)), 20000)
    if (!this.survTimer) this.survTimer = setInterval(() => this.survivalTick().catch(e => log.debug('surv', e.message)), 700)
    clearInterval(this.idleAgentTimer)
    if (this.cfg.autonomy) this.idleAgentTimer = setInterval(() => { if (!this.task && Date.now() - this.lastChatAt > 120000) this.agent.idle('Nobody asked for anything. If you feel like it, do something useful or fun like a normal player (mine, collect wood, explore nearby, check on players); otherwise do nothing.') }, this.cfg.autonomyMinutes * 60000)
  }

  // run a list of actions one after another (used by live tests: TEST_SCRIPT env)
  async runScript (list) {
    for (const a of list) {
      log.info('[script]', JSON.stringify(a))
      if (a.tool) { const out = await require('./tools').run(this, a.tool, a.args || {}, { requester: 'RedshotOG', owner: true }); log.info('[script] →', String(out).slice(0, 300)) } else await this.execute(a, 'script')
      await new Promise(r => setTimeout(r, 300))
      while (this.task) await new Promise(r => setTimeout(r, 500))
    }
    log.info('[script] done')
  }

  shutdown () { clearInterval(this.idleTimer); this.stopTask() }

  state () {
    const b = this.bot
    return {
      position: b.pos ? b.pos.floored().toString() : null,
      health: b.health,
      gamemode: b.gamemode,
      inventory: b.inventorySummary(),
      currentTask: this.task ? this.task.name : 'idle',
      nearbyPlayers: [...b.players.values()].filter(p => p.pos.distanceTo(b.pos) < 40).map(p => `${p.username} (${Math.round(p.pos.distanceTo(b.pos))}m)`),
      online: b.onlinePlayers(),
      hunger: b.foods,
      rawSlots: b.inventory.map((it, i) => it ? `${i}:${it.network_id}x${it.count}` : null).filter(Boolean).join(' '),
      opPowers: this.opOk,
      nearbyHostileMobs: b.hostileMobs(16).slice(0, 5).map(m => `${m.type} (${Math.round(m.pos.distanceTo(b.pos))}m)`),
      home: this.saved.home || null,
      goals: (this.saved.goals || []).slice(0, 5),
      mind: this.mind.summary(),
      armor: b.armor.map(a => b.itemName(a)).filter(Boolean)
    }
  }

  shouldRespond (username, message, whisper) {
    if (whisper) return true
    const m = message.toLowerCase()
    const name = this.cfg.username.toLowerCase()
    if (m.includes(name) || m.includes('@' + name)) return true
    for (const n of this.cfg.nicknames) if (n && m.includes(n)) return true
    if (this.cfg.chatMode === 'all') return true
    // conversation window: we spoke to this person recently
    const win = this.isOwner(username) ? 240000 : 90000
    if (Date.now() - (this.talking.get(username) || 0) < win) return true
    if (/\bre+d?m(i|e)?n+\b|\bredmi\b|\brdmin\b/.test(m)) return true
    // alone with one person
    if (this.bot.onlinePlayers().length <= 1 && this.cfg.chatMode !== 'mention') return true
    return false
  }

  onChat ({ username, message, whisper }) {
    try { this.persona.onEvent('chat') } catch (e) {}
    log.info(`<${username}> ${message}`)
    this.lastChatAt = Date.now()
    if (this.cfg.ignore.includes(username.toLowerCase())) return
    if (!this.shouldRespond(username, message, whisper)) { this.agent.overhear(username, message); return }
    const last = this.cooldown.get(username) || 0
    if (Date.now() - last < 150) return
    this.cooldown.set(username, Date.now())
    this.talking.set(username, Date.now())
    this.lastRequester = username
    this.agent.chat(username, message, whisper)
  }

  // feedback from tasks → the AI decides if/what to say
  report (msg) {
    log.info('[report]', msg)
    try { this.mind.note(msg, /failed|could not|died/.test(msg) ? 2 : 1) } catch (e) {}
    try { if (/failed|could not|stuck|cannot|nahi/i.test(msg)) this.persona.onEvent('fail'); else if (/diamonds? (ho gaye|mil)|papa ye lo/i.test(msg)) this.persona.onEvent('win') } catch (e) {}
    this.agent.notify(msg, this.lastRequester)
  }

  isOwner (n) { return this.agent.isOwner(n) }

  stopTask (keepSkill) {
    if (!keepSkill && this.skillRun) this.skillRun.aborted = true
    if (this.task) { this.task.signal.aborted = true; this.task = null }
    this.bot.stopMoving()
  }

  startTask (name, fn) {
    this.stopTask(true)
    const signal = { aborted: false }
    const task = { name, signal, fn, retries: 0, moving: /goto|come|follow|mine|explore|travel|harvest|collect|fetch|branch|walk|jump/i.test(name) }
    this.task = task
    task.promise = (async () => {
      try { await fn(signal) } catch (e) { log.error(`task ${name} failed`, e.stack) }
      if (this.task === task) this.task = null
      this.bot.stopMoving()
    })()
  }

  async execute (action, requester) {
    const b = this.bot
    if (!action || action.type === 'none') return
    const playerName = action.player || requester
    switch (action.type) {
      case 'stop': this.stopTask(); break
      case 'follow': {
        this.startTask('follow ' + playerName, async (signal) => {
          while (!signal.aborted) {
            const p = b.findPlayer(playerName)
            if (!p) { await b.waitTicks(20); continue }
            if (p.pos.distanceTo(b.pos) > 3) await b.goto(p.pos, 2.5, { signal, timeoutMs: 8000 })
            else { b.lookAt(p.pos.offset(0, 1.6, 0)); await b.waitTicks(10) }
          }
        })
        break
      }
      case 'come': {
        const p = b.findPlayer(playerName)
        if (!p) { this.report(`${playerName} tu dikh nahi raha, coords bata.`); break }
        this.startTask('come ' + playerName, async (signal) => {
          const ok = await b.goto(p.pos, 2, { signal })
          if (!ok) this.report('Raasta nahi mil raha yaar, thoda paas aa.')
        })
        break
      }
      case 'goto': {
        const t = new Vec3(+action.x, +action.y, +action.z)
        if ([t.x, t.y, t.z].some(Number.isNaN)) break
        this.startTask('goto ' + t, async (signal) => {
          const ok = await b.goto(t, 1.5, { signal, timeoutMs: 180000 })
          this.report(ok ? 'Pahunch gaya!' : 'Wahan tak nahi pahunch paya.')
        })
        break
      }
      case 'build':
      case 'build_custom': {
        const structure = action.type === 'build_custom' ? 'custom' : String(action.structure || 'house').toLowerCase()
        const params = { ...action }
        // face the requester so the build appears in front of both of us
        const p = b.findPlayer(requester)
        if (p && p.pos.distanceTo(b.pos) < 30) b.lookAt(p.pos.offset(0, 1.6, 0))
        this.startTask('build ' + (action.name || structure), async (signal) => {
          if (p && p.pos.distanceTo(b.pos) > 6 && p.pos.distanceTo(b.pos) < 60) {
            await b.goto(p.pos, 3, { signal, timeoutMs: 30000 })
            b.yaw = p ? b.yaw : b.yaw
          }
          // check materials first; auto-gather if needed and allowed
          await this.ensureMaterials(structure, params, signal)
          if (signal.aborted) return
          const res = await this.builder.build(structure, params, signal, (ev) => {
            if (ev.stage === 'out_of_blocks') this.report(`Blocks khatam! ${ev.placed}/${ev.total} lag gaye. Mujhe blocks drop karo ya bolo "lakdi la".`)
          })
          if (res.reason === 'no_blocks') this.report('Mere paas ek bhi block nahi hai 😅 kuch blocks drop karo ya bolo "lakdi la".')
          else if (res.ok) this.report(`Ho gaya! ${structure === 'custom' ? (action.name || 'build') : structure} ready ✅ (${res.placed} blocks)`)
          else if (res.reason !== 'out_of_blocks') this.report(`Build ${res.placed}/${res.total} pe ruka — kuch jagah block nahi lag paya.`)
        })
        break
      }
      case 'gather': {
        const r = action.resource || 'wood'
        const count = Math.min(+action.count || 32, 256)
        this.startTask(`gather ${r}`, async (signal) => {
          const res = await this.gatherer.gather(r, count, signal)
          if (res.reason === 'need_tool') this.report(`${r} ke liye pickaxe chahiye bhai. Ek pickaxe drop kar de.`)
          else if (res.reason === 'unknown_resource') this.report(`${r} kaise laau samajh nahi aaya.`)
          else this.report(res.ok ? `${res.got} ${r} le aaya ✅` : `Sirf ${res.got} ${r} mila, aas paas aur nahi hai.`)
        })
        break
      }
      case 'give': {
        const p = b.findPlayer(playerName)
        this.startTask('give ' + playerName, async (signal) => {
          if (p) { await b.goto(p.pos, 2, { signal, timeoutMs: 30000 }); b.lookAt(p.pos.offset(0, 1.6, 0)) }
          const item = String(action.item || 'all').toLowerCase().replace('minecraft:', '').replace(/\s+/g, '_')
          if (item === 'all') {
            for (let i = 0; i < 36; i++) if (b.inventory[i]) { await b.dropItem(b.itemName(b.inventory[i]), 64); await b.waitTicks(3) }
          } else {
            const ok = await b.dropItem(n => n === item || n.includes(item), +action.count || 64)
            if (!ok) this.report(`Mere paas ${item} nahi hai.`)
          }
        })
        break
      }
      case 'sethome':
        this.saved.home = { x: Math.floor(b.pos.x), y: Math.floor(b.pos.y), z: Math.floor(b.pos.z) }
        this.save()
        break
      case 'home':
        if (!this.saved.home) { this.report('Home set nahi hai. Bolo "sethome".'); break }
        this.startTask('home', async (signal) => { await b.goto(new Vec3(this.saved.home.x, this.saved.home.y, this.saved.home.z), 1.5, { signal, timeoutMs: 180000 }) })
        break
      case 'inventory': {
        const inv = Object.entries(b.inventorySummary()).map(([k, v]) => `${k} x${v}`).join(', ')
        this.report(inv ? 'Mere paas: ' + inv.slice(0, 220) : 'Inventory khaali hai.')
        break
      }
      default: log.debug('unknown action', action)
    }
  }

  async ensureMaterials (structure, params, signal) {
    const plan = Builder.Blueprints[structure]?.(params) || []
    const count = () => Object.values(this.builder.placeableItems()).reduce((a, c) => a + c, 0)
    const need = plan.length
    if (count() >= need || !this.cfg.autoGather) return
    this.report(`need ${need} blocks, have ${count()}; gathering logs/dirt/stone myself first`)
    for (const kind of ['log', 'dirt', 'stone', 'sand']) {
      for (let round = 0; round < 6 && count() < need && !signal.aborted; round++) {
        const r = await this.miner.mine(kind, Math.min(need - count(), 40), signal)
        if (r.dug === 0) break
      }
      if (count() >= need) break
    }
  }

  // ───────────── survival: protection, food, fighting ─────────────
  // With OP the bot gives itself near-immortality (resistance/regeneration/saturation) so it can't die.
  async protect () {
    const b = this.bot
    if (!b.spawned || b.dead || !this.cfg.protect) return
    const me = '"' + this.cfg.username + '"'
    const r = await b.command(`effect ${me} resistance 1000000 4 true`)
    this.opOk = r.success || /effect|resistance|added|given/i.test(r.text)
    if (!this.opOk) { if (!this._opWarned) { this._opWarned = true; log.warn(`OP nahi mila (${r.text}). Server console me chalao: op ${this.cfg.username}`) } return }
    for (const e of ['regeneration 1000000 2', 'saturation 1000000 2', 'fire_resistance 1000000 0', 'water_breathing 1000000 0']) await b.command(`effect ${me} ${e} true`)
    if (this.cfg.invisible) await b.command(`effect ${me} invisibility 1000000 0 true`)
    log.info('🛡️ Protection effects applied (no death)')
    this._protectAt = Date.now()
  }

  async survivalTick () {
    const b = this.bot
    if (b.spawned && b.lastPacketAt && Date.now() - b.lastPacketAt > 45000) { log.warn('watchdog: no packets for 45s, rejoining'); b.rejoin(); return }
    if (!b.spawned || b.dead || !b.pos) return
    // refresh effects regularly (they last long, but respawns/milk clear them)
    if (this.cfg.protect && Date.now() - (this._protectAt || 0) > 10 * 60 * 1000 && !this._protecting) { this._protecting = true; this.protect().finally(() => { this._protecting = false; this._protectAt = Date.now() }) }
    // water bucket clutch: falling fast with a water bucket -> place water below
    if (b.physics.vel.y < -0.55 && !this._clutching && b.countItem(n => n === 'water_bucket') > 0) {
      let below = null
      for (let d = 1; d <= 6; d++) { const p = b.pos.floored().offset(0, -d, 0); const x = b.world.getBlock(p); if (x && x.solid) { below = p; break } }
      if (below && b.pos.y - below.y < 5) { this._clutching = true; b.useItemOn(below, 'water_bucket').finally(() => setTimeout(() => { this._clutching = false }, 3000)) }
    }
    // hunger: eat real food when low
    if (b.foods <= 12 && Date.now() - (this._ateAt || 0) > 20000) { this._ateAt = Date.now(); await b.eat() }
    // fight hostiles that come close (always) or when asked
    const mobs = b.hostileMobs(this.fightNow > Date.now() ? 12 : 5)
    if (mobs.length) {
      const m = mobs[0]
      const d = m.pos.distanceTo(b.pos)
      if (!this.task && d <= 6 && !this.cfg.noDefend) { this.startTask('defend', async (signal) => { const r = await require('./combat').engage(this, signal, { seconds: 20 }); this.report(`defended: ${JSON.stringify(r)}`) }); return }
      if (d <= 3.4) { if (Date.now() - (this._hitAt || 0) > 550) { this._hitAt = Date.now(); await b.attack(m) } } else if (!this.task && this.fightNow > Date.now()) { b.goto(m.pos, 2.5, { timeoutMs: 4000 }).catch(() => {}) }
    }
  }

  // Need a tool for a block: craft is not implemented → with OP give a basic one (documented).
  async ensureTool (blockName, signal) {
    if (!this.cfg.cheatTools || this.opOk === false) return false
    const tier = /(diamond|emerald|gold|redstone)_ore/.test(blockName) ? 'iron_pickaxe' : /(iron|copper|lapis)_ore/.test(blockName) ? 'stone_pickaxe' : 'wooden_pickaxe'
    const r = await this.bot.command(`give "${this.cfg.username}" ${tier} 1`)
    await this.bot.waitTicks(20)
    return r.success
  }

  // ───────────── idle life: behave like an online member ─────────────
  async idleTick () {
    const b = this.bot
    if (!b.spawned || b.dead || this.task) return
    this._idle = (this._idle || 0) + 1
    const near = b.nearestPlayer(12)
    if (near) {
      b.lookAt(near.pos.offset(0, 1.6, 0))
      // greet players that just came close
      const last = this.lastSeen.get(near.username) || 0
      this.lastSeen.set(near.username, Date.now())
    }
    // stock up building material when nobody needs us (autonomous survival)
    if (this.cfg.autoGather && this._idle % 600 === 0) {
      const have = Object.values(this.builder.placeableItems()).reduce((a, c) => a + c, 0)
      if (have < this.cfg.stockTarget) {
        this.startTask('stock wood', async (signal) => {
          await this.gatherer.gather('wood', Math.min(64, this.cfg.stockTarget - have), signal)
          if (this.saved.home) await b.goto(new Vec3(this.saved.home.x, this.saved.home.y, this.saved.home.z), 2, { signal, timeoutMs: 60000 })
        })
      }
    }
  }
}

module.exports = Controller
