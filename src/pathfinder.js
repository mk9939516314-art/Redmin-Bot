// A* pathfinder over block positions (feet). Supports walking, 1-block step up (jump),
// dropping down up to 3 blocks, swimming through water.
const { Vec3 } = require('vec3')

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]

class Pathfinder {
  constructor (world) { this.world = world }

  passable (x, y, z) {
    const b = this.world.getBlock({ x, y, z })
    if (!b) return false
    if (b.name === 'lava' || b.name === 'flowing_lava' || b.name === 'fire' || b.name === 'cobweb' || b.name === 'web' || b.name === 'sweet_berry_bush') return false
    return !b.solid
  }

  standable (x, y, z) {
    // feet at y, head at y+1, floor at y-1
    if (!this.passable(x, y, z) || !this.passable(x, y + 1, z)) return false
    const floor = this.world.getBlock({ x, y: y - 1, z })
    if (!floor) return false
    if (floor.name === 'lava' || floor.name === 'flowing_lava' || floor.name === 'magma' || floor.name === 'cactus') return false
    if (floor.solid) return true
    const here = this.world.getBlock({ x, y, z })
    return !!(here && here.liquid && here.name.includes('water')) // swimming
  }

  neighbors (n) {
    const out = []
    for (const [dx, dz] of DIRS) {
      const x = n.x + dx; const z = n.z + dz
      const diag = dx !== 0 && dz !== 0
      if (diag) {
        // no corner cutting
        if (!this.passable(n.x + dx, n.y, n.z) || !this.passable(n.x, n.y, n.z + dz) ||
            !this.passable(n.x + dx, n.y + 1, n.z) || !this.passable(n.x, n.y + 1, n.z + dz)) continue
      }
      const base = diag ? 1.414 : 1
      if (this.standable(x, n.y, z)) { out.push({ x, y: n.y, z, cost: base }); continue }
      // step up 1 (jump)
      if (!diag && this.standable(x, n.y + 1, z) && this.passable(n.x, n.y + 2, n.z)) {
        out.push({ x, y: n.y + 1, z, cost: base + 1.5 }); continue
      }
      // drop down up to 3
      if (this.passable(x, n.y, z) && this.passable(x, n.y + 1, z)) {
        for (let d = 1; d <= 3; d++) {
          if (!this.passable(x, n.y - d + 1, z)) break
          if (this.standable(x, n.y - d, z)) { out.push({ x, y: n.y - d, z, cost: base + d * 0.5 }); break }
        }
      }
    }
    return out
  }

  // goal: Vec3 (block), range: how close is good enough
  find (start, goal, range = 1, maxNodes = 6000) {
    const s = { x: Math.floor(start.x), y: Math.floor(start.y), z: Math.floor(start.z) }
    const g = { x: Math.floor(goal.x), y: Math.floor(goal.y), z: Math.floor(goal.z) }
    const h = (n) => Math.abs(n.x - g.x) + Math.abs(n.y - g.y) * 1.5 + Math.abs(n.z - g.z)
    const key = (n) => n.x + ',' + n.y + ',' + n.z
    const open = [{ ...s, g: 0, f: h(s), parent: null }]
    const best = new Map([[key(s), 0]])
    const closed = new Set()
    let closest = open[0]
    let expanded = 0
    while (open.length && expanded < maxNodes) {
      // pop lowest f (binary-ish: small lists so linear is ok)
      let bi = 0
      for (let i = 1; i < open.length; i++) if (open[i].f < open[bi].f) bi = i
      const cur = open.splice(bi, 1)[0]
      const ck = key(cur)
      if (closed.has(ck)) continue
      closed.add(ck)
      expanded++
      const dist = Math.sqrt((cur.x - g.x) ** 2 + (cur.y - g.y) ** 2 + (cur.z - g.z) ** 2)
      if (h(cur) < h(closest)) closest = cur
      if (dist <= range) return { path: this.rebuild(cur), complete: true }
      for (const nb of this.neighbors(cur)) {
        const nk = key(nb)
        if (closed.has(nk)) continue
        const ng = cur.g + nb.cost
        if (ng < (best.get(nk) ?? Infinity)) {
          best.set(nk, ng)
          open.push({ x: nb.x, y: nb.y, z: nb.z, g: ng, f: ng + h(nb), parent: cur })
        }
      }
    }
    return { path: this.rebuild(closest), complete: false }
  }

  rebuild (n) {
    const p = []
    while (n) { p.push(new Vec3(n.x, n.y, n.z)); n = n.parent }
    return p.reverse()
  }
}

module.exports = Pathfinder
