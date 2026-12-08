// Oracle: "sees" every loaded chunk (walls included, server sends full sub-chunks) and indexes the blocks
// a player cares about (ores, chests, spawners, lava, logs...). Also holds Minecraft ore-level knowledge.
const { Vec3 } = require('vec3')
const log = require('./log')

const INTEREST = /(_ore$|^ancient_debris$|^chest$|^trapped_chest$|^barrel$|^mob_spawner$|^spawner$|^lava$|^obsidian$|^budding_amethyst$|^end_portal_frame$|^sculk_shrieker$|^crafting_table$|^furnace$|^bed$|_log$|^diamond_block$|^gold_block$|^netherite_block$)/

// Bedrock 1.18+ ore distribution: [minY, bestY, maxY]
const LEVELS = {
  coal_ore: [0, 96, 320], iron_ore: [-64, 16, 72], copper_ore: [-16, 48, 112], gold_ore: [-64, -16, 32],
  redstone_ore: [-64, -59, 16], lapis_ore: [-64, 0, 64], diamond_ore: [-64, -59, 16], emerald_ore: [-16, 232, 320],
  ancient_debris: [8, 15, 22]
}

class Oracle {
  constructor (c) {
    this.c = c
    this.cols = new Map() // "cx,cz" -> { sig, at, list:[{n,x,y,z}] }
    this.timer = null
  }

  start () { if (!this.timer) this.timer = setInterval(() => { try { this.refresh(25) } catch (e) { log.debug('oracle', e.message) } }, 1000) }

  scanColumn (col) {
    const list = []
    const secs = col.sections || []
    const minCY = col.minCY !== undefined ? col.minCY : -4
    for (let i = 0; i < secs.length; i++) {
      const s = secs[i]; if (!s) continue
      let pal = s.palette && s.palette[0]
      if (pal && !pal.some(e => e && INTEREST.test(String(e.name || '').replace('minecraft:', '')))) continue
      const y0 = (s.y !== undefined ? s.y : minCY + i) * 16
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) {
        let b; try { b = col.getBlock(new Vec3(x, y0 + y, z)) } catch (e) { continue }
        const n = b && b.name ? b.name.replace('minecraft:', '') : ''
        if (n && INTEREST.test(n) && !(n === 'lava' && list.filter(q => q.n === 'lava').length > 600)) list.push({ n, x: (col.x << 4) + x, y: y0 + y, z: (col.z << 4) + z })
      }
    }
    return list
  }

  refresh (budgetMs = 20) {
    const w = this.c.bot.world; const t0 = Date.now()
    const me = this.c.bot.pos
    const cx = Math.floor(me.x) >> 4; const cz = Math.floor(me.z) >> 4
    const order = [...w.columns.entries()].sort((a, b) => Math.hypot(a[1].x - cx, a[1].z - cz) - Math.hypot(b[1].x - cx, b[1].z - cz))
    for (const [k, col] of order) {
      if (Date.now() - t0 > budgetMs) break
      const e = this.cols.get(k)
      const sig = (col.sections || []).length
      const near = Math.hypot(col.x - cx, col.z - cz) <= 4
      if (e && e.col === col && e.sig === sig && (!near || Date.now() - e.at < 60000)) continue
      this.cols.set(k, { col, sig, at: Date.now(), list: sig ? this.scanColumn(col) : [] })
    }
    for (const k of [...this.cols.keys()]) if (!w.columns.has(k)) this.cols.delete(k)
  }

  // nearest matches (string name | regex | fn), verified against the live world
  find (match, from, opts = {}) {
    const test = typeof match === 'function' ? match : match instanceof RegExp ? (n) => match.test(n) : (n) => n === match
    const max = opts.maxDist || 200; const out = []
    const w = this.c.bot.world
    for (const e of this.cols.values()) for (const q of e.list) {
      if (!test(q.n)) continue
      if (opts.minY !== undefined && q.y < opts.minY) continue
      if (opts.maxY !== undefined && q.y > opts.maxY) continue
      const d = Math.hypot(q.x - from.x, (q.y - from.y) * 1.3, q.z - from.z)
      if (d > max) continue
      out.push({ n: q.n, p: new Vec3(q.x, q.y, q.z), d })
    }
    out.sort((a, b) => a.d - b.d)
    const res = []
    for (const o of out) {
      const bl = w.getBlock(o.p)
      if (bl && bl.name === o.n) res.push(o)
      if (res.length >= (opts.count || 10)) break
    }
    return res
  }

  hasLavaNear (p, r = 1) {
    const w = this.c.bot.world
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) for (let dz = -r; dz <= r; dz++) {
      const b = w.getBlock(p.offset(dx, dy, dz)); if (b && /lava/.test(b.name)) return true
    }
    return false
  }

  // connected vein around an ore block (up to 40 blocks)
  vein (p) {
    const w = this.c.bot.world; const n = (w.getBlock(p) || {}).name
    const seen = new Set([p.toString()]); const q = [p]; const out = []
    while (q.length && out.length < 40) {
      const cur = q.shift(); out.push(cur)
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const np = cur.offset(dx, dy, dz); const k = np.toString()
        if (seen.has(k)) continue; seen.add(k)
        const b = w.getBlock(np); if (b && b.name === n) q.push(np)
      }
    }
    return out
  }

  // compact knowledge digest for the AI / mind: what exists around, how far, at what depth
  summary (from) {
    const agg = {}
    for (const e of this.cols.values()) for (const q of e.list) {
      if (!/_ore$|ancient_debris|spawner|^chest$/.test(q.n)) continue
      const d = Math.round(Math.hypot(q.x - from.x, q.z - from.z))
      const a = agg[q.n] || (agg[q.n] = { n: 0, near: 1e9, y: q.y })
      a.n++; if (d < a.near) { a.near = d; a.y = q.y }
    }
    const o = {}
    for (const [k, v] of Object.entries(agg)) o[k] = `${v.n} (nearest ${v.near}m, y=${v.y})`
    return o
  }
}

Oracle.LEVELS = LEVELS
module.exports = Oracle
