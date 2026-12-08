// Reactive layer (like mindcraft "modes"): always running, cheap, no AI.
// unstuck, self_preservation, item_collecting, torch_placing, idle_staring, auto-equip.
const { Vec3 } = require('vec3')
const log = require('./log')
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

const DANGER = /(lava|fire|magma|campfire|cactus|sweet_berry_bush|wither_rose|powder_snow)/
const NATURAL = /^(stone|cobblestone|deepslate|dirt|grass_block|sand|gravel|clay|andesite|diorite|granite|tuff|netherrack|snow|ice|mud|podzol|coarse_dirt|.*_leaves|.*_ore|.*_log|moss_block|sandstone)$/

class Modes {
  constructor (c) {
    this.c = c
    this.hist = [] // {t,x,y,z,fwd}
    this.stuckCount = 0
    this.lastStuckAt = 0
    this.busy = false
    this.lastEquipCheck = 0
    this.lastTorch = 0
    this.lastLook = 0
    this.lastItemScan = 0
    this.stats = { unstuck: 0, escapes: 0 }
  }

  start () { if (!this.timer) this.timer = setInterval(() => this.tick().catch(e => log.debug('modes', e.message)), 250) }

  blockName (p) { const x = this.c.bot.world.getBlock(p); return x ? x.name : 'unloaded' }

  async tick () {
    const c = this.c; const b = c.bot
    if (!b.spawned || b.dead || this.busy) return
    const now = Date.now()
    if (await this.selfPreservation()) return
    this.watchStuck(now)
    if (now - this.lastEquipCheck > 8000) { this.lastEquipCheck = now; this.autoEquip() }
    if (!c.task && !c.skillRun) {
      if (now - this.lastItemScan > 1500) { this.lastItemScan = now; await this.collectItems() }
      this.idleStare(now)
      if (now - this.lastTorch > 7000) { this.lastTorch = now; await this.torches() }
    }
  }

  // ───── self preservation ─────
  async selfPreservation () {
    const c = this.c; const b = c.bot
    const f = b.pos.floored()
    const feet = this.blockName(f); const head = this.blockName(f.offset(0, 1, 0)); const below = this.blockName(f.offset(0, -1, 0))
    // standing in / on something that hurts -> step out
    if (DANGER.test(feet) || DANGER.test(head) || (/lava|magma/.test(below) && b.physics.onGround)) {
      this.busy = true
      try {
        this.stats.escapes++
        c.stopTask()
        if (b.countItem(n => n === 'water_bucket') > 0 && /lava/.test(feet + head)) await b.useItemOn(f.offset(0, -1, 0), 'water_bucket').catch(() => {})
        const best = this.safestDirection()
        b.controls.jump = true; b.controls.forward = true; b.controls.sprint = true
        if (best) b.lookAt(f.offset(best.x * 4, 0, best.z * 4))
        await b.waitTicks(14)
        b.controls.forward = b.controls.sprint = b.controls.jump = false
        c.report('escaped danger (' + (feet + '/' + head + '/' + below) + ')')
      } finally { this.busy = false }
      return true
    }
    // buried in a solid block -> dig out
    const headBlk = b.world.getBlock(f.offset(0, 1, 0))
    if (headBlk && headBlk.solid && !headBlk.liquid && b.physics.onGround) {
      this.busy = true
      try { await b.digBlock(f.offset(0, 1, 0), NATURAL.test(headBlk.name)); await b.waitTicks(6) } finally { this.busy = false }
      return true
    }
    // swimming for too long: head for the nearest bank / keep floating
    if (b.physics.inWater && !c.task) {
      const bank = this.nearestLand()
      if (bank) { b.lookAt(bank); b.controls.forward = true } else b.controls.forward = false
      b.controls.jump = true
      return false
    } else if (!c.task && !b.physics.inWater && this._swam) { b.controls.forward = false; b.controls.jump = false }
    this._swam = b.physics.inWater
    return false
  }

  safestDirection () {
    const b = this.c.bot; const f = b.pos.floored()
    let best = null; let bestScore = -1e9
    for (let k = 0; k < 8; k++) {
      const a = k * Math.PI / 4; const dx = Math.round(Math.sin(a)); const dz = -Math.round(Math.cos(a))
      let score = 0
      for (let d = 1; d <= 4; d++) {
        const p = f.offset(dx * d, 0, dz * d)
        const n = this.blockName(p); const nb = this.blockName(p.offset(0, -1, 0))
        if (DANGER.test(n) || DANGER.test(nb)) score -= 10
        else if (n === 'air' || /grass|flower/.test(n)) score += 1
        else score -= 2
        if (nb === 'air') score -= 3
      }
      if (score > bestScore) { bestScore = score; best = { x: dx, z: dz } }
    }
    return best
  }

  nearestLand () {
    const b = this.c.bot; const f = b.pos.floored()
    for (let r = 1; r <= 12; r++) for (let k = 0; k < 16; k++) {
      const a = k * Math.PI / 8; const p = f.offset(Math.round(Math.sin(a) * r), 0, -Math.round(Math.cos(a) * r))
      const g = b.world.getBlock(p.offset(0, -1, 0)); const here = b.world.getBlock(p)
      if (g && g.solid && here && !here.liquid) return p.offset(0.5, 0, 0.5)
    }
    return null
  }

  // ───── stuck detection & recovery ─────
  watchStuck (now) {
    const c = this.c; const b = c.bot
    this.hist.push({ t: now, x: b.pos.x, y: b.pos.y, z: b.pos.z, fwd: !!b.controls.forward })
    while (this.hist.length && now - this.hist[0].t > 6000) this.hist.shift()
    if (!c.task || this.hist.length < 20 || now - this.hist[0].t < 5500) return
    if (!c.task.moving && !this.hist.every(h => h.fwd) && this.hist.filter(h => h.fwd).length < this.hist.length * 0.7) return
    const a = this.hist[0]; const moved = Math.hypot(b.pos.x - a.x, b.pos.z - a.z) + Math.abs(b.pos.y - a.y) * 0.5
    if (moved < 0.8 && this.hist.filter(h => h.fwd).length > this.hist.length * 0.7 && now - this.lastStuckAt > 4000) {
      this.lastStuckAt = now
      this.recover().catch(e => log.warn('unstuck failed: ' + e.message))
    }
  }

  async recover () {
    const c = this.c; const b = c.bot
    this.busy = true
    const task = c.task
    const redo = task && task.fn && task.name
    this.stuckCount = Date.now() - this.lastRecover < 90000 ? this.stuckCount + 1 : 1
    this.lastRecover = Date.now()
    this.stats.unstuck++
    log.info(`[unstuck] level ${this.stuckCount} at ${b.pos.floored()} task=${task && task.name}`)
    try {
      c.stopTask()
      b.controls.forward = b.controls.sprint = false
      await b.waitTicks(2)
      const lvl = this.stuckCount
      const f = b.pos.floored()
      const yaw = b.yaw * Math.PI / 180
      const fx = Math.round(-Math.sin(yaw)); const fz = Math.round(Math.cos(yaw))
      if (lvl === 1) { // hop forward
        b.controls.forward = true; b.controls.jump = true; await b.waitTicks(12); b.controls.jump = false; b.controls.forward = false
      } else if (lvl === 2) { // sidestep a random way
        b.yaw += (Math.random() < 0.5 ? 90 : -90) + (Math.random() * 40 - 20)
        b.controls.forward = true; b.controls.jump = true; b.controls.sprint = true; await b.waitTicks(25); b.controls.forward = b.controls.jump = b.controls.sprint = false
      } else if (lvl === 3) { // dig through whatever natural blocks block the way
        for (const off of [[fx, 0, fz], [fx, 1, fz], [0, 2, 0]]) {
          const p = f.offset(off[0], off[1], off[2]); const n = this.blockName(p)
          if (n !== 'air' && NATURAL.test(n)) { await b.digBlock(p); await b.waitTicks(4) }
        }
        b.controls.forward = true; await b.waitTicks(10); b.controls.forward = false
      } else if (lvl === 4) { // boxed in: pillar up / bridge out
        await require('./more').tower(c, { aborted: false }, 3).catch(() => {})
      } else { // give up on this goal, pick something else
        c.report('I am stuck at ' + f + ' while "' + (task && task.name) + '" - dropping that plan and trying something else')
        c.mind && c.mind.lesson('stuck during ' + (task && task.name))
        this.stuckCount = 0
        return
      }
      // resume the interrupted goal once (movement tasks re-plan from the new position)
      if (redo && lvl <= 4 && (task.retries || 0) < 3) {
        c.startTask(task.name, task.fn); if (c.task) c.task.retries = (task.retries || 0) + 1
      }
    } finally { this.busy = false }
  }

  // ───── helpers ─────
  autoEquip () {
    const b = this.c.bot
    const hasArmor = b.inventory.some(it => it && /_(helmet|chestplate|leggings|boots)$/.test(b.itemName(it) || ''))
    if (hasArmor) b.cont.equipBestArmor().catch(() => {})
  }

  async collectItems () {
    const b = this.c.bot
    const items = [...b.items.values()].filter(i => i.pos.distanceTo(b.pos) < 10)
    if (!items.length || b.dead) return
    this.c.startTask('collect items', async (signal) => { await this.c.miner.pickup(signal, 10) })
  }

  async torches () {
    const c = this.c; const b = c.bot
    if (b.countItem(n => n === 'torch') < 1) return
    const f = b.pos.floored()
    const dark = b.pos.y < 55 || b.isNight()
    if (!dark) return
    c.saved.torches = c.saved.torches || []
    if (c.saved.torches.some(t => Math.hypot(t.x - f.x, t.z - f.z) < 6 && Math.abs(t.y - f.y) < 4)) return
    const p = f.offset(0, 0, 0)
    const below = b.world.getBlock(p.offset(0, -1, 0)); const here = b.world.getBlock(p)
    if (below && below.solid && here && here.replaceable) {
      const r = await b.placeBlock(p, 'torch')
      if (r === 'ok' || r === 'placed') { c.saved.torches.push({ x: f.x, y: f.y, z: f.z }); if (c.saved.torches.length > 80) c.saved.torches.shift() }
    }
  }

  idleStare (now) {
    const b = this.c.bot
    if (now - this.lastLook < 2500) return
    this.lastLook = now
    let target = null; let best = 18
    for (const p of b.players.values()) { const d = p.pos.distanceTo(b.pos); if (d < best) { best = d; target = p.pos.offset(0, 1.6, 0) } }
    if (!target) for (const m of b.mobs.values()) { const d = m.pos.distanceTo(b.pos); if (d < Math.min(best, 12) && !/item|xp_orb|arrow/.test(m.type)) { best = d; target = m.pos.offset(0, 1, 0) } }
    if (target) b.lookAt(target)
  }
}

module.exports = Modes
