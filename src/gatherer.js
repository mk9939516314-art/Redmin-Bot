// Gatherer: the bot collects resources itself — chops trees, digs dirt/sand, mines stone
// (stone only drops cobblestone if it has a pickaxe, same as a real player).
const { Vec3 } = require('vec3')
const log = require('./log')

const RESOURCES = {
  wood: { blocks: n => /_log$/.test(n) && !n.startsWith('stripped'), item: n => /_log$/.test(n) },
  log: { alias: 'wood' },
  lakdi: { alias: 'wood' },
  dirt: { blocks: n => n === 'dirt' || n === 'grass_block' || n === 'grass', item: n => n === 'dirt' },
  mitti: { alias: 'dirt' },
  sand: { blocks: n => n === 'sand', item: n => n === 'sand' },
  stone: { blocks: n => n === 'stone' || n === 'cobblestone', item: n => n === 'cobblestone', needs: '_pickaxe' },
  cobblestone: { alias: 'stone' },
  patthar: { alias: 'stone' },
  gravel: { blocks: n => n === 'gravel', item: n => n === 'gravel' || n === 'flint' },
  coal: { blocks: n => n === 'coal_ore' || n === 'deepslate_coal_ore', item: n => n === 'coal', needs: '_pickaxe' },
  iron: { blocks: n => n === 'iron_ore' || n === 'deepslate_iron_ore', item: n => n === 'raw_iron', needs: 'stone_pickaxe|iron_pickaxe|diamond_pickaxe|netherite_pickaxe' }
}

class Gatherer {
  constructor (bot) { this.bot = bot }

  resolve (name) {
    let r = RESOURCES[String(name || '').toLowerCase()]
    if (r && r.alias) r = RESOURCES[r.alias]
    return r
  }

  async gather (name, count = 32, signal, onProgress = () => {}) {
    const res = this.resolve(name)
    if (!res) return { ok: false, reason: 'unknown_resource' }
    const bot = this.bot
    if (res.needs) {
      const re = new RegExp(res.needs)
      if (bot.findSlot(n => re.test(n)) < 0) return { ok: false, reason: 'need_tool', tool: res.needs }
    }
    const start = bot.countItem(res.item)
    const failed = new Set()
    let dug = 0
    const deadline = Date.now() + 8 * 60 * 1000
    while (!signal.aborted && bot.countItem(res.item) - start < count && Date.now() < deadline) {
      const candidates = bot.world.findBlocks(bot.pos, (n) => res.blocks(n), 48, 30)
        .filter(p => !failed.has(p.toString()) && this.exposed(p))
      if (!candidates.length) { log.info('No more', name, 'nearby'); break }
      const target = candidates[0]
      // stand near it
      if (!bot.canReach(target, 4.2)) {
        const ok = await bot.goto(target, 3, { signal, timeoutMs: 30000 })
        if (!ok && !bot.canReach(target, 4.5)) { failed.add(target.toString()); continue }
      }
      const r = await bot.digBlock(target)
      if (r !== 'ok') { failed.add(target.toString()); continue }
      dug++
      // walk over the drop to pick it up (auto pickup like normal players)
      await bot.goto(target.offset(0.5, 0, 0.5), 0.8, { signal, timeoutMs: 6000 }).catch(() => {})
      await bot.waitTicks(6)
      // chop the rest of the tree trunk above if reachable
      if (dug % 4 === 0) onProgress({ stage: 'progress', got: bot.countItem(res.item) - start, count })
    }
    // collect any drops lying around
    await this.collectDrops(signal, 10)
    const got = bot.countItem(res.item) - start
    return { ok: got >= count, got, dug }
  }

  exposed (p) {
    // has at least one non-solid neighbour → reachable by a player
    for (const v of [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]) {
      const b = this.bot.world.getBlock(p.offset(...v))
      if (b && !b.solid) return true
    }
    return false
  }

  async collectDrops (signal, maxDist = 12) {
    const bot = this.bot
    for (const it of [...bot.items.values()]) {
      if (signal.aborted) break
      if (it.pos.distanceTo(bot.pos) > maxDist) continue
      await bot.goto(it.pos, 0.8, { signal, timeoutMs: 6000 })
      await bot.waitTicks(4)
    }
  }
}

Gatherer.RESOURCES = RESOURCES
module.exports = Gatherer
