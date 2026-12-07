// World: stores chunks received from the server so the bot knows where blocks are.
const { Vec3 } = require('vec3')

const SOLID_EXCEPTIONS = new Set([
  'air', 'cave_air', 'void_air', 'water', 'flowing_water', 'lava', 'flowing_lava',
  'short_grass', 'tall_grass', 'grass', 'fern', 'large_fern', 'dead_bush', 'seagrass', 'tall_seagrass',
  'snow_layer', 'torch', 'wall_torch', 'redstone_torch', 'vine', 'kelp', 'kelp_plant', 'deadbush',
  'yellow_flower', 'red_flower', 'dandelion', 'poppy', 'sweet_berry_bush', 'sugar_cane', 'reeds',
  'brown_mushroom', 'red_mushroom', 'rail', 'golden_rail', 'detector_rail', 'activator_rail',
  'lever', 'stone_button', 'wooden_button', 'ladder', 'cobweb', 'web', 'fire', 'light_block',
  'structure_void', 'standing_sign', 'wall_sign', 'carpet', 'glow_lichen', 'hanging_roots',
  'pink_petals', 'leaf_litter', 'bush', 'firefly_bush', 'short_dry_grass', 'tall_dry_grass', 'wildflowers'
])
const LIQUIDS = new Set(['water', 'flowing_water', 'lava', 'flowing_lava'])
const REPLACEABLE = new Set(['air', 'cave_air', 'void_air', 'water', 'flowing_water', 'short_grass', 'tall_grass',
  'grass', 'fern', 'large_fern', 'dead_bush', 'deadbush', 'seagrass', 'snow_layer', 'vine', 'fire',
  'short_dry_grass', 'tall_dry_grass', 'leaf_litter', 'bush', 'glow_lichen'])

class World {
  constructor (registry) {
    this.registry = registry
    this.Chunk = require('prismarine-chunk/src/bedrock/1.18/chunk')(registry)
    this.Block = require('prismarine-block')(registry)
    this.columns = new Map()
    this.minY = -64
    this.maxY = 320
    this.overrides = new Map() // blocks changed via update_block when column missing
  }

  key (cx, cz) { return cx + ',' + cz }

  setDimension (dim) {
    // 0 overworld, 1 nether, 2 end
    if (dim === 0) { this.minY = -64; this.maxY = 320 } else if (dim === 1) { this.minY = 0; this.maxY = 128 } else { this.minY = 0; this.maxY = 256 }
    this.columns.clear()
    this.overrides.clear()
  }

  getColumn (cx, cz) { return this.columns.get(this.key(cx, cz)) }

  newColumn (cx, cz) {
    const col = new this.Chunk({ x: cx, z: cz })
    this.columns.set(this.key(cx, cz), col)
    return col
  }

  unloadFar (cx, cz, radius) {
    for (const [k, col] of this.columns) {
      if (Math.abs(col.x - cx) > radius || Math.abs(col.z - cz) > radius) this.columns.delete(k)
    }
  }

  isLoaded (pos) {
    return this.columns.has(this.key(Math.floor(pos.x) >> 4, Math.floor(pos.z) >> 4))
  }

  // Returns a light object { name, stateId, solid, liquid, replaceable }
  getBlock (pos) {
    const x = Math.floor(pos.x); const y = Math.floor(pos.y); const z = Math.floor(pos.z)
    if (y < this.minY) return this._info('bedrock', -1)
    if (y >= this.maxY) return this._info('air', -1)
    const ok = x + ',' + y + ',' + z
    const col = this.getColumn(x >> 4, z >> 4)
    if (!col) {
      if (this.overrides.has(ok)) return this.overrides.get(ok)
      return null // unknown / not loaded
    }
    try {
      const b = col.getBlock(new Vec3(x & 15, y, z & 15))
      return this._info(b.name, b.stateId)
    } catch (e) {
      return this._info('air', -1)
    }
  }

  _info (name, stateId) {
    return {
      name,
      stateId,
      solid: !SOLID_EXCEPTIONS.has(name) && !name.endsWith('_button') && !name.endsWith('_sign') && !name.endsWith('_carpet') && !name.endsWith('pressure_plate') && !name.endsWith('_torch') && !name.endsWith('_sapling') && !name.endsWith('_tulip') && !name.endsWith('_flower') && !name.endsWith('_door') ? true : false,
      liquid: LIQUIDS.has(name),
      replaceable: REPLACEABLE.has(name)
    }
  }

  // block state properties (e.g. growth age of crops)
  props (pos) {
    try {
      const x = Math.floor(pos.x); const y = Math.floor(pos.y); const z = Math.floor(pos.z)
      const col = this.getColumn(x >> 4, z >> 4); if (!col) return {}
      const b = col.getBlock(new Vec3(x & 15, y, z & 15))
      return (b.getProperties && b.getProperties()) || b.properties || {}
    } catch (e) { return {} }
  }

  isSolid (pos) {
    const b = this.getBlock(pos)
    if (!b) return false
    return b.solid
  }

  // block_runtime_id from the network → set block
  setBlockByRuntimeId (pos, runtimeId) {
    const entry = this.registry.blocksByRuntimeId?.[runtimeId]
    const stateId = entry ? entry.stateId : 0
    this.setBlockStateId(pos, stateId)
  }

  setBlockStateId (pos, stateId) {
    const x = Math.floor(pos.x); const y = Math.floor(pos.y); const z = Math.floor(pos.z)
    const col = this.getColumn(x >> 4, z >> 4)
    if (!col) {
      const st = this.registry.blocksByStateId[stateId]
      this.overrides.set(x + ',' + y + ',' + z, this._info(st ? st.name : 'air', stateId))
      return
    }
    try {
      col.setBlock(new Vec3(x & 15, y, z & 15), this.Block.fromStateId(stateId, 0))
    } catch (e) {}
  }

  runtimeIdOf (pos) {
    const b = this.getBlock(pos)
    if (!b || b.stateId < 0) return 0
    // Find the runtime id that maps to this state id
    if (!this._stateToRuntime) {
      this._stateToRuntime = new Map()
      for (const rid in this.registry.blocksByRuntimeId) {
        this._stateToRuntime.set(this.registry.blocksByRuntimeId[rid].stateId, Number(rid))
      }
    }
    return this._stateToRuntime.get(b.stateId) ?? 0
  }

  resetRuntimeCache () { this._stateToRuntime = null }

  // Highest solid block at x,z (for finding ground)
  groundY (x, z, fromY) {
    for (let y = Math.floor(fromY); y > this.minY; y--) {
      const b = this.getBlock({ x, y, z })
      if (b && b.solid) return y
    }
    return null
  }

  // Find nearest blocks whose name matches (string or fn) around center
  findBlocks (center, match, maxDist = 32, count = 1) {
    const test = typeof match === 'function' ? match : (n) => n === match
    const found = []
    const cx = Math.floor(center.x); const cy = Math.floor(center.y); const cz = Math.floor(center.z)
    for (let r = 0; r <= maxDist && found.length < count * 4; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue
          for (let dy = -Math.min(r, 30); dy <= Math.min(r, 30); dy++) {
            const p = new Vec3(cx + dx, cy + dy, cz + dz)
            const b = this.getBlock(p)
            if (b && test(b.name)) found.push(p)
          }
        }
      }
    }
    found.sort((a, b) => a.distanceTo(center) - b.distanceTo(center))
    return found.slice(0, count)
  }
}

World.REPLACEABLE = REPLACEABLE
module.exports = World
