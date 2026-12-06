// Builder: turns a structure request into a list of blocks, then places them one by one
// like a survival player — walking around the build, using blocks from its own inventory.
const { Vec3 } = require('vec3')
const log = require('./log')

const MAX_BLOCKS = 600
const NON_PLACEABLE = /(_pickaxe|_axe|_shovel|_hoe|_sword|bucket|apple|bread|beef|pork|chicken|mutton|cod|salmon|potato|carrot|seeds|stick|coal|ingot|nugget|diamond$|emerald$|bow|arrow|string|feather|flint$|bone|rotten|leather|helmet|chestplate|leggings|boots|book|paper|egg|wheat$|sapling|torch|bed$|sign|door|_boat|minecart|shears|compass|clock|map)/

// Directions for "front" of a build (where the door goes): based on bot yaw
function facingDir (yaw) {
  const a = ((yaw % 360) + 360) % 360
  if (a >= 315 || a < 45) return new Vec3(0, 0, 1) // south
  if (a < 135) return new Vec3(-1, 0, 0) // west
  if (a < 225) return new Vec3(0, 0, -1) // north
  return new Vec3(1, 0, 0) // east
}

const Blueprints = {
  // returns array of {x,y,z,role}. Local coords: x = width (right), z = depth (forward), y = up.
  house ({ width = 7, length = 7, height = 4 }) {
    width = clamp(width, 4, 15); length = clamp(length, 4, 15); height = clamp(height, 3, 6)
    const out = []
    const doorX = Math.floor(width / 2)
    for (let x = 0; x < width; x++) {
      for (let z = 0; z < length; z++) {
        out.push({ x, y: 0, z, role: 'floor' })
        const edge = x === 0 || z === 0 || x === width - 1 || z === length - 1
        if (edge) {
          for (let y = 1; y <= height; y++) {
            if (z === 0 && x === doorX && (y === 1 || y === 2)) continue // door gap (front)
            const corner = (x === 0 || x === width - 1) && (z === 0 || z === length - 1)
            const windowSpot = !corner && y === 2 && ((x === 0 || x === width - 1) ? z % 3 === 1 : (z === length - 1 && x % 3 === 1))
            out.push({ x, y, z, role: windowSpot ? 'window' : 'wall' })
          }
        }
        out.push({ x, y: height + 1, z, role: 'roof' })
      }
    }
    return out
  },
  tower ({ width = 4, height = 8 }) {
    width = clamp(width, 3, 9); height = clamp(height, 3, 10)
    const out = []
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        for (let z = 0; z < width; z++) {
          const edge = x === 0 || z === 0 || x === width - 1 || z === width - 1
          if (y === 0 || edge) {
            if (z === 0 && x === Math.floor(width / 2) && (y === 1 || y === 2)) continue
            out.push({ x, y, z, role: 'wall' })
          }
        }
      }
    }
    // battlements
    for (let x = 0; x < width; x++) for (let z = 0; z < width; z++) {
      const edge = x === 0 || z === 0 || x === width - 1 || z === width - 1
      if (edge && (x + z) % 2 === 0) out.push({ x, y: height, z, role: 'wall' })
    }
    return out
  },
  wall ({ length = 10, height = 3 }) {
    length = clamp(length, 2, 40); height = clamp(height, 1, 6)
    const out = []
    for (let x = 0; x < length; x++) for (let y = 0; y < height; y++) out.push({ x, y, z: 0, role: 'wall' })
    return out
  },
  floor ({ width = 6, length = 6 }) {
    width = clamp(width, 1, 20); length = clamp(length, 1, 20)
    const out = []
    for (let x = 0; x < width; x++) for (let z = 0; z < length; z++) out.push({ x, y: 0, z, role: 'floor' })
    return out
  },
  pyramid ({ width = 9 }) {
    width = clamp(width, 3, 15)
    const out = []
    for (let l = 0; l * 2 < width; l++) {
      for (let x = l; x < width - l; x++) for (let z = l; z < width - l; z++) {
        const edge = x === l || z === l || x === width - l - 1 || z === width - l - 1
        if (edge || l === 0) out.push({ x, y: l, z, role: 'wall' })
      }
    }
    return out
  },
  pillar ({ height = 5 }) {
    height = clamp(height, 1, 10)
    const out = []
    for (let y = 0; y < height; y++) out.push({ x: 0, y, z: 0, role: 'wall' })
    return out
  },
  bridge ({ length = 10 }) {
    length = clamp(length, 2, 40)
    const out = []
    for (let z = 0; z < length; z++) {
      for (let x = 0; x < 3; x++) out.push({ x, y: -1, z, role: 'floor' })
      out.push({ x: -1, y: 0, z, role: 'wall' }); out.push({ x: 3, y: 0, z, role: 'wall' })
    }
    return out
  },
  custom ({ blocks = [] }) {
    return blocks.slice(0, MAX_BLOCKS).map(b => ({ x: b.x | 0, y: b.y | 0, z: b.z | 0, role: b.role || 'wall', block: b.block }))
  }
}

function clamp (v, a, b) { v = Number(v) || a; return Math.max(a, Math.min(b, Math.round(v))) }

class Builder {
  constructor (bot) { this.bot = bot }

  placeableItems () {
    const inv = this.bot.inventorySummary()
    const out = {}
    for (const [name, count] of Object.entries(inv)) {
      if (NON_PLACEABLE.test(name)) continue
      if (!this.bot.registry.blocksByName[name]) continue
      out[name] = count
    }
    return out
  }

  // Map roles (wall/floor/roof/window) to actual block items the bot owns.
  pickMaterials (plan, prefs = {}) {
    const have = this.placeableItems()
    const sorted = Object.entries(have).sort((a, b) => b[1] - a[1]).map(e => e[0])
    const glassy = sorted.find(n => n.includes('glass'))
    const main = (prefs.material && have[prefs.material]) ? prefs.material : sorted.find(n => !n.includes('glass')) || sorted[0]
    const second = sorted.find(n => n !== main && !n.includes('glass') && !n.includes('dirt')) || main
    return {
      wall: main,
      floor: prefs.floor && have[prefs.floor] ? prefs.floor : (have[second] > 10 ? second : main),
      roof: prefs.roof && have[prefs.roof] ? prefs.roof : (have[second] > 10 ? second : main),
      window: glassy || null // null → leave as gap
    }
  }

  needed (plan, mats) {
    const need = {}
    for (const b of plan) {
      const m = b.block || mats[b.role]
      if (!m) continue
      need[m] = (need[m] || 0) + 1
    }
    return need
  }

  // origin: Vec3 world pos of local (0,0,0). dir: forward vector.
  toWorld (b, origin, dir) {
    const right = new Vec3(-dir.z, 0, dir.x) // perpendicular
    return origin.plus(new Vec3(right.x * b.x + dir.x * b.z, b.y, right.z * b.x + dir.z * b.z)).floored()
  }

  // Default origin: a few blocks in front of the bot, on the ground
  defaultOrigin (type, params) {
    const bot = this.bot
    const dir = facingDir(bot.yaw)
    const w = params.width || params.length || 5
    const right = new Vec3(-dir.z, 0, dir.x)
    let o = bot.pos.floored().plus(dir.scaled(3)).minus(right.scaled(Math.floor(w / 2)))
    if (type === 'bridge') o = bot.pos.floored().plus(dir.scaled(1)).minus(right)
    // find ground: origin y = first air above solid ground
    const g = bot.world.groundY(o.x, o.z, o.y + 6)
    if (g !== null && type !== 'bridge') o.y = (type === 'house' || type === 'tower' || type === 'floor' || type === 'pyramid') ? g : g + 1
    return { origin: o, dir }
  }

  async build (type, params = {}, signal, onProgress = () => {}) {
    const bp = Blueprints[type]
    if (!bp) throw new Error('Unknown build type ' + type)
    const plan = bp(params)
    const { origin, dir } = params.origin ? { origin: new Vec3(params.origin.x, params.origin.y, params.origin.z), dir: facingDir(this.bot.yaw) } : this.defaultOrigin(type, params)
    const mats = this.pickMaterials(plan, params)
    if (!mats.wall) return { ok: false, reason: 'no_blocks', need: plan.length }
    const need = this.needed(plan, mats)
    const have = this.placeableItems()
    const missing = {}
    for (const [m, n] of Object.entries(need)) if ((have[m] || 0) < n) missing[m] = n - (have[m] || 0)

    const targets = plan.map(b => ({ pos: this.toWorld(b, origin, dir), item: b.block || mats[b.role], done: false, tries: 0 }))
      .filter(t => t.item)
    this.lastTargets = targets
    log.info(`Building ${type} at ${origin} with ${targets.length} blocks, mats`, mats)
    onProgress({ stage: 'start', total: targets.length, origin, mats, missing })

    let placed = 0; let skipped = 0
    let progress = true
    while (progress && !signal.aborted) {
      progress = false
      // order: lowest y first, then nearest to bot
      const todo = targets.filter(t => !t.done && t.tries < 4)
        .sort((a, b) => a.pos.y - b.pos.y || a.pos.distanceTo(this.bot.pos) - b.pos.distanceTo(this.bot.pos))
      for (const t of todo) {
        if (signal.aborted) break
        const cur = this.bot.blockAt(t.pos)
        if (cur && !cur.replaceable) { t.done = true; if (cur.name === t.item) placed++; progress = true; continue }
        if (this.bot.countItem(t.item) <= 0) {
          // try any other placeable block as substitute
          const alt = Object.keys(this.placeableItems())[0]
          if (!alt) { onProgress({ stage: 'out_of_blocks', placed, total: targets.length }); return { ok: false, reason: 'out_of_blocks', placed, total: targets.length } }
          t.item = alt
        }
        if (!this.hasSupport(t.pos)) continue // place later when neighbours exist
        if (!this.bot.canReach(t.pos, 4.3)) {
          const stand = this.standSpot(t.pos)
          await this.bot.goto(stand || t.pos, stand ? 0.8 : 3.2, { signal, timeoutMs: 20000 })
          if (!this.bot.canReach(t.pos, 4.5)) { t.tries++; continue }
        }
        let r = await this.bot.placeBlock(t.pos, t.item)
        if (r === 'self') {
          await this.stepAway(t.pos, signal)
          r = await this.bot.placeBlock(t.pos, t.item)
        }
        if (r === 'ok' || r === 'already') { t.done = true; placed++; progress = true } else if (r === 'occupied') { t.done = true; skipped++; progress = true } else { t.tries++; if (r !== 'no_support') progress = true }
        if (placed % 10 === 0 && placed) onProgress({ stage: 'progress', placed, total: targets.length })
        await this.bot.waitTicks(2) // human-like pace
      }
    }
    const left = targets.filter(t => !t.done).length
    onProgress({ stage: 'done', placed, total: targets.length, left })
    return { ok: left === 0, placed, total: targets.length, left, skipped }
  }

  hasSupport (pos) {
    for (const v of [[0, -1, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]) {
      const b = this.bot.blockAt(pos.offset(...v))
      if (b && b.solid) return true
    }
    return false
  }

  // a standable spot within reach of pos, outside of the target block
  standSpot (pos) {
    const pf = this.bot.pathfinder
    let best = null; let bd = Infinity
    for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) for (let dy = -3; dy <= 2; dy++) {
      const x = pos.x + dx; const y = pos.y + dy; const z = pos.z + dz
      if (dx === 0 && dz === 0 && (dy === 0 || dy === -1)) continue
      if (!pf.standable(x, y, z)) continue
      const eye = new Vec3(x + 0.5, y + 1.62, z + 0.5)
      const d = eye.distanceTo(pos.offset(0.5, 0.5, 0.5))
      if (d > 4.2 || d < 1.5) continue
      const fromBot = this.bot.pos.distanceTo(new Vec3(x, y, z))
      if (fromBot < bd) { bd = fromBot; best = new Vec3(x + 0.5, y, z + 0.5) }
    }
    return best
  }

  async stepAway (pos, signal) {
    const spot = this.standSpot(pos)
    if (spot) await this.bot.goto(spot, 0.6, { signal, timeoutMs: 8000 })
  }
}

Builder.Blueprints = Blueprints
Builder.facingDir = facingDir
module.exports = Builder
