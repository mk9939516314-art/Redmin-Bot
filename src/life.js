// Life: what Redmin does on its own like a new player — go to base, look around for a few minutes,
// build a small home (bed + chest), set it as home, sleep at night. State is saved so it happens once.
const { Vec3 } = require('vec3')
const log = require('./log')
const Miner = require('./miner')

const sleep = (ms) => new Promise(r => setTimeout(r, ms))

class Life {
  constructor (c) { this.c = c; this.cfg = c.cfg; this.timer = null }

  start () {
    clearInterval(this.timer)
    this.timer = setInterval(() => this.tick().catch(e => log.debug('life', e.message)), 15000)
    setTimeout(() => this.tick().catch(e => log.debug('life', e.message)), 6000)
  }

  async tick () {
    const c = this.c; const b = c.bot
    if (!b.spawned || b.dead || c.task) return
    const st = c.saved
    if (this.cfg.autonomy && st.stage !== 'done') return this.begin()
    if (b.isNight() && st.bed && !this._slept) { this._slept = true; return this.sleepNow() }
    if (!b.isNight()) this._slept = false
  }

  begin () {
    const c = this.c
    c.startTask('settle-in', async (signal) => {
      const st = c.saved
      if (!st.stage || st.stage === 'explore') { await this.explore(signal); if (signal.aborted) return; st.stage = 'house'; c.save() }
      if (st.stage === 'house') { await this.buildHome(signal); if (signal.aborted) return; st.stage = 'done'; c.saved.mindReady = true; c.save() }
    })
  }

  scan () {
    const b = this.c.bot; const out = {}
    const kinds = { trees: /_log$/, water: /^water$/, lava: /^lava$/, coal: /coal_ore$/, iron: /iron_ore$/, stone: /^stone$/, sand: /^sand$/, bed: /_bed$/, chest: /^chest$/, crafting: /^crafting_table$/, village_door: /_door$/ }
    for (const [k, re] of Object.entries(kinds)) {
      const f = b.world.findBlocks(b.pos, n => re.test(n), 40, 40)
      if (f.length) { f.sort((a, z) => a.distanceTo(b.pos) - z.distanceTo(b.pos)); out[k] = { count: f.length, nearest: `${f[0].x},${f[0].y},${f[0].z}` } }
    }
    return out
  }

  async explore (signal) {
    const c = this.c; const b = c.bot
    const [bx, by, bz] = this.cfg.base
    const base = new Vec3(bx, by, bz)
    log.info(`[life] going to base ${base}`)
    await b.goto(base, 3, { signal, timeoutMs: 240000 })
    const total = this.cfg.exploreMinutes * 60000; const t0 = Date.now()
    const wps = []
    for (const r of [10, 22, 34]) for (let a = 0; a < 8; a++) wps.push(new Vec3(bx + Math.round(Math.cos(a * Math.PI / 4) * r), by, bz + Math.round(Math.sin(a * Math.PI / 4) * r)))
    let i = 0; const seen = {}
    while (!signal.aborted && Date.now() - t0 < total) {
      const wp = wps[i++ % wps.length]
      const g = b.world.groundY(wp.x, wp.z, by + 20)
      if (g !== null) await b.goto(new Vec3(wp.x, g + 1, wp.z), 2, { signal, timeoutMs: 20000 })
      // look around 360° like a curious new player
      for (let k = 0; k < 8 && !signal.aborted; k++) { b.yaw = (b.yaw + 45) % 360; await b.waitTicks(8) }
      Object.assign(seen, this.scan())
      for (const p of b.players.values()) seen.lastPlayerSeen = p.username
      log.info('[life] explored', i, 'points')
    }
    c.saved.knowledge = { base: { x: bx, y: by, z: bz }, ...seen, exploredAt: new Date().toISOString() }
    c.save()
    c.report('finished exploring the base area. What I found: ' + JSON.stringify(c.saved.knowledge))
  }

  // find a flat, dry 9x9 patch near the base
  findSite () {
    const b = this.c.bot; const [bx, by, bz] = this.cfg.base
    let best = null
    for (let d = 8; d <= 30 && !best; d += 3) {
      for (let dx = -d; dx <= d; dx += 3) for (let dz = -d; dz <= d; dz += 3) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== d) continue
        const ys = []; let bad = false
        for (let x = 0; x < 9 && !bad; x += 2) for (let z = 0; z < 9 && !bad; z += 2) {
          const wx = bx + dx + x; const wz = bz + dz + z
          const g = b.world.groundY(wx, wz, by + 12)
          const blk = g === null ? null : b.world.getBlock(new Vec3(wx, g, wz))
          if (g === null || !blk || blk.liquid || /leaves|log/.test(blk.name)) bad = true; else ys.push(g)
        }
        if (!bad && Math.max(...ys) - Math.min(...ys) <= 1) { best = new Vec3(bx + dx, Math.max(...ys) + 1, bz + dz); break }
      }
    }
    return best
  }

  async buildHome (signal) {
    const c = this.c; const b = c.bot
    const site = this.findSite()
    if (!site) { c.report('could not find a flat place near base for a house'); return }
    log.info('[life] house site', site)
    // materials: real gathering is slow; with OP we get a starter kit (crafting is not implemented)
    if (this.cfg.cheatTools && c.opOk) {
      for (const it of ['oak_planks 64', 'cobblestone 64', 'glass 12', 'oak_door 1', 'white_bed 1', 'chest 1', 'torch 8', 'crafting_table 1', 'furnace 1', 'stone_pickaxe 1', 'stone_axe 1', 'stone_sword 1', 'bread 16']) await b.command(`give "${this.cfg.username}" ${it}`)
      await b.waitTicks(30)
    }
    await b.goto(site.offset(-2, 0, -2), 2, { signal, timeoutMs: 60000 })
    b.yaw = 0 // face +z (south)
    await c.ensureMaterials('house', { width: 7, length: 7, height: 4 }, signal)
    const res = await c.builder.build('house', { width: 7, length: 7, height: 4, origin: { x: site.x, y: site.y, z: site.z } }, signal)
    log.info('[life] house build', JSON.stringify(res))
    const T = c.builder.lastTargets || []
    if (!T.length) return
    const xs = T.map(t => t.pos.x); const zs = T.map(t => t.pos.z)
    const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)]
    const y = site.y
    // go inside through the door, place bed + chest + crafting table in the interior
    const cells = []
    for (let x = x0 + 1; x < x1; x++) for (let z = z0 + 1; z < z1; z++) { const k = b.world.getBlock(new Vec3(x, y, z)); const k2 = b.world.getBlock(new Vec3(x, y + 1, z)); if (k && k.replaceable && k2 && k2.replaceable) cells.push(new Vec3(x, y, z)) }
    if (cells.length >= 3) {
      await b.goto(cells[Math.floor(cells.length / 2)], 1.5, { signal, timeoutMs: 30000 })
      const bedAt = cells[0]; const chestAt = cells[cells.length - 1]
      const rb = await b.placeBlock(bedAt, 'white_bed'); const rc = await b.placeBlock(chestAt, 'chest')
      log.info('[life] placed bed', rb, 'chest', rc)
      if (rb === 'ok' || rb === 'already') c.saved.bed = { x: bedAt.x, y: bedAt.y, z: bedAt.z }
      if (rc === 'ok' || rc === 'already') c.saved.chest = { x: chestAt.x, y: chestAt.y, z: chestAt.z }
      await b.placeBlock(cells[Math.floor(cells.length / 2) + 1] || cells[1], 'crafting_table')
      await b.placeBlock(new Vec3(x0 + 1, y + 2, z0 + 1), 'torch').catch(() => {})
    }
    c.saved.home = { x: Math.floor((x0 + x1) / 2), y, z: Math.floor((z0 + z1) / 2) }
    c.saved.houseBox = { x0, x1, z0, z1, y }
    c.save()
    c.report(`built my house at ${JSON.stringify(c.saved.home)} (bed: ${!!c.saved.bed}, chest: ${!!c.saved.chest}). Home is set.`)
  }

  sleepNow () {
    const c = this.c; const b = c.bot
    c.startTask('sleep', async (signal) => {
      let bed = c.saved.bed ? new Vec3(c.saved.bed.x, c.saved.bed.y, c.saved.bed.z) : null
      if (!bed) { const f = b.world.findBlocks(b.pos, n => /_bed$/.test(n), 48, 3); bed = f[0] }
      if (!bed) { c.report('no bed known, cannot sleep'); return }
      await b.goto(bed, 2, { signal, timeoutMs: 90000 })
      for (let i = 0; i < 4 && !signal.aborted && b.isNight(); i++) { await b.useBlock(bed); await b.waitTicks(100) }
      c.report(b.isNight() ? 'tried to sleep but still night (bed may be unusable or others awake)' : 'slept through the night, it is morning')
    })
  }
}

module.exports = Life
