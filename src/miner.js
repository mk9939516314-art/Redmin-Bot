// Miner: mines ANY block by name like a real player. If the block isn't reachable on the surface
// it tunnels (stairs) through stone towards it, avoiding lava/water.
const { Vec3 } = require('vec3')
const log = require('./log')

const ALIAS = {
  coal: /^(deepslate_)?coal_ore$/, iron: /^(deepslate_)?iron_ore$/, gold: /^(deepslate_)?gold_ore$/, diamond: /^(deepslate_)?diamond_ore$/,
  emerald: /^(deepslate_)?emerald_ore$/, redstone: /^(deepslate_)?redstone_ore$/, lapis: /^(deepslate_)?lapis_ore$/, copper: /^(deepslate_)?copper_ore$/,
  wood: /_log$/, log: /_log$/, lakdi: /_log$/, tree: /_log$/, stone: /^(stone|cobblestone|deepslate|andesite|diorite|granite)$/, cobblestone: /^(stone|cobblestone)$/, patthar: /^(stone|cobblestone)$/,
  sugarcane: /^reeds$/, sugar_cane: /^reeds$/, cane: /^reeds$/, dirt: /^(dirt|grass_block)$/, mitti: /^(dirt|grass_block)$/, sand: /^sand$/, gravel: /^gravel$/, ore: /_ore$/
}

const NATURAL = /^(stone|cobblestone|deepslate|dirt|grass_block|podzol|mycelium|coarse_dirt|rooted_dirt|sand|sandstone|red_sand|gravel|clay|andesite|diorite|granite|tuff|calcite|dripstone_block|netherrack|basalt|blackstone|snow|ice|packed_ice|.*_ore|.*_log|.*_leaves|moss_block|mud|terracotta|.*_terracotta|dead_bush|bush)$/

function matcher (name) {
  const n = String(name || '').toLowerCase().replace(/^minecraft:/, '').trim().replace(/\s+/g, '_')
  if (ALIAS[n]) return ALIAS[n]
  return new RegExp('(^|_)' + n.replace(/[^a-z0-9_]/g, '') + '$')
}

// pickaxe tier needed for ores
function toolNeeded (blockName) {
  if (/(diamond|emerald|gold|redstone)_ore/.test(blockName)) return 'iron|diamond|netherite'
  if (/(iron|copper|lapis)_ore/.test(blockName)) return 'stone|iron|diamond|netherite'
  if (/(_ore|stone|cobblestone|deepslate|andesite|diorite|granite|obsidian)$/.test(blockName)) return 'wooden|stone|iron|golden|diamond|netherite'
  return null
}

class Miner {
  constructor (bot) { this.bot = bot }

  hasTool (blockName) {
    const need = toolNeeded(blockName)
    if (!need) return true
    const re = new RegExp('^(' + need + ')_pickaxe$')
    return this.bot.findSlot(n => re.test(n)) >= 0
  }

  dangerous (p) {
    const w = this.bot.world
    for (const v of [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]]) {
      const b = w.getBlock(p.offset(...v))
      if (b && b.liquid && /lava/.test(b.name)) return true
    }
    return false
  }

  async mine (blockName, count, signal, onDug = () => {}) {
    const bot = this.bot
    const re = matcher(blockName)
    const failed = new Set()
    let dug = 0; let noTool = null
    const deadline = Date.now() + 10 * 60 * 1000
    while (!signal.aborted && dug < count && Date.now() < deadline) {
      const found = bot.world.findBlocks(bot.pos, n => re.test(n), 40, 60)
        .filter(p => !failed.has(p.toString()))
        .sort((a, b) => a.distanceTo(bot.pos) - b.distanceTo(bot.pos))
      if (!found.length) break
      const target = found[0]
      const bn = bot.world.getBlock(target)?.name || blockName
      if (!this.hasTool(bn)) { noTool = bn; break }
      if (this.dangerous(target)) { failed.add(target.toString()); continue }
      log.info(`[mine] target ${bn} ${target} dist ${Math.round(target.distanceTo(bot.pos))}`)
      if (!bot.canReach(target, 4.2)) {
        let ok = await bot.goto(target, 3, { signal, timeoutMs: 25000 })
        if (!ok && !bot.canReach(target, 4.4)) {
          // not reachable on foot: walk to the surface right above/near it, then tunnel down/in
          const gy = bot.world.groundY(target.x, target.z, Math.min(target.y + 48, bot.world.maxY - 1))
          if (gy !== null && gy > target.y) await bot.goto(new Vec3(target.x + 0.5, gy + 1, target.z + 0.5), 1.5, { signal, timeoutMs: 40000 })
          if (!bot.canReach(target, 4.4)) ok = await this.tunnelTo(target, signal)
        }
        if (!ok && !bot.canReach(target, 4.6)) { failed.add(target.toString()); continue }
      }
      const r = await bot.digBlock(target)
      await bot.waitTicks(15)
      log.info(`[mine] ${bn} at ${target} -> ${r} (pos ${bot.pos.floored()}) blockNow=${bot.world.getBlock(target)?.name} items=${bot.items.size}`)
      if (r !== 'ok') { failed.add(target.toString()); continue }
      dug++
      onDug(dug)
      await this.pickup(signal)
    }
    await this.pickup(signal, 10)
    return { dug, noTool }
  }

  async pickup (signal, maxDist = 6) {
    const bot = this.bot
    await bot.waitTicks(30) // let drops fall to the ground (positions update from the server)
    const list = [...bot.items.entries()].filter(([, it]) => Math.hypot(it.pos.x - bot.pos.x, it.pos.z - bot.pos.z) <= maxDist + 4)
      .sort((a, b) => a[1].pos.distanceTo(bot.pos) - b[1].pos.distanceTo(bot.pos)).slice(0, 12)
    for (const [uid, it] of list) {
      if (signal.aborted) break
      const x = Math.floor(it.pos.x); const z = Math.floor(it.pos.z)
      const dest = new (require('vec3').Vec3)(x + 0.5, it.pos.y, z + 0.5) // item positions are kept live from move packets
      await bot.goto(dest, 0.6, { signal, timeoutMs: 8000 }).catch(() => {})
      await bot.waitTicks(6)
      log.info(`[pickup] item ${it.name} at ${it.pos.floored()} -> dest ${dest.floored()} bot now ${bot.pos.floored()} dist ${bot.pos.distanceTo(dest).toFixed(1)}`)
      bot.items.delete(uid) // picked up (or gone): stop chasing it
    }
  }

  // Dig a walkable staircase tunnel from our position to within reach of `target`.
  async tunnelTo (target, signal) {
    const bot = this.bot
    let bad = 0
    for (let guard = 0; guard < 120 && !signal.aborted; guard++) {
      if (bot.canReach(target, 4.2)) return true
      const feet = bot.pos.floored()
      const ddx = target.x - feet.x; const ddz = target.z - feet.z
      let sx = 0; let sz = 0
      if (Math.abs(ddx) >= Math.abs(ddz) && ddx !== 0) sx = Math.sign(ddx)
      else if (ddz !== 0) sz = Math.sign(ddz)
      else if (target.y < feet.y) { /* straight above: dig down */ } else sx = 1
      const dy = Math.max(-1, Math.min(1, target.y - feet.y - (Math.abs(ddx) + Math.abs(ddz) > 2 ? 0 : 0)))
      const nx = feet.x + sx; const nz = feet.z + sz
      const cells = []
      if (sx === 0 && sz === 0) cells.push(new Vec3(feet.x, feet.y - 1, feet.z))
      else if (dy > 0) cells.push(new Vec3(feet.x, feet.y + 2, feet.z), new Vec3(nx, feet.y + 2, nz), new Vec3(nx, feet.y + 1, nz))
      else if (dy < 0) cells.push(new Vec3(nx, feet.y + 1, nz), new Vec3(nx, feet.y, nz), new Vec3(nx, feet.y - 1, nz))
      else cells.push(new Vec3(nx, feet.y + 1, nz), new Vec3(nx, feet.y, nz))
      const newY = feet.y + dy
      for (const c of cells) {
        const b = bot.world.getBlock(c)
        if (!b) return false // unloaded
        if (b.liquid || this.dangerous(c)) { log.debug('tunnel: liquid ahead, abort'); return false }
        if (b.replaceable) continue
        if (b.name === 'bedrock') return false
        // never dig through player-built things (houses, doors, glass, planks...)
        if (!NATURAL.test(b.name)) { log.info('tunnel: refusing to dig non-natural block ' + b.name); return false }
        if (!this.hasTool(b.name) && toolNeeded(b.name)) return false
        const r = await bot.digBlock(c)
        if (r !== 'ok') { log.debug('tunnel dig failed', b.name, r); return false }
      }
      // floor must exist under the new cell, else we simply fall (fine) – but not into lava
      const floor = bot.world.getBlock(new Vec3(nx, newY - 1, nz))
      if (floor && floor.liquid && /lava/.test(floor.name)) return false
      const before = bot.pos.clone()
      const dest = new Vec3(nx + 0.5, newY, nz + 0.5)
      for (let t = 0; t < 60 && !signal.aborted; t++) {
        const flat = new Vec3(dest.x - bot.pos.x, 0, dest.z - bot.pos.z)
        if (flat.norm() < 0.3 && (dy > 0 ? bot.pos.y >= newY - 0.2 : bot.pos.y <= newY + 0.2)) break
        bot.yaw = -Math.atan2(flat.x, flat.z) * 180 / Math.PI
        bot.controls.forward = flat.norm() > 0.15
        bot.controls.jump = dy > 0 || bot.physics.horizontalCollision
        await bot.waitTicks(1)
      }
      bot.stopMoving()
      await bot.land()
      if (bot.pos.distanceTo(before) < 0.4) { if (++bad >= 3) return false } else bad = 0
    }
    return bot.canReach(target, 4.4)
  }
}

Miner.matcher = matcher
module.exports = Miner
