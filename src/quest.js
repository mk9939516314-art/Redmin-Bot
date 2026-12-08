// Quest: a real player's progression, driven by what the bot *knows* (Oracle sees every loaded chunk, walls included)
// and by what it owns - no fixed script. wood -> stone -> coal -> iron -> iron gear -> deep dive -> diamonds -> gear -> give to owner -> stairs out.
const { Vec3 } = require('vec3')
const log = require('./log')
const More = require('./more')

const has = (b, n) => b.countItem(x => x === n)
const TIERS = ['wooden', 'stone', 'iron', 'diamond', 'netherite']
const tierOf = (b) => { let t = -1; TIERS.forEach((n, i) => { if (has(b, n + '_pickaxe') > 0) t = i }); return t }
const needTier = (ore) => /diamond|gold|redstone|emerald|ancient/.test(ore) ? 2 : /iron|lapis|copper/.test(ore) ? 1 : 0
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

async function ensurePick (c, signal, tier) {
  const b = c.bot
  while (tierOf(b) < tier && !signal.aborted) {
    const next = TIERS[Math.max(0, tierOf(b) + 1)] + '_pickaxe'
    const r = await More.makeItem(c, next, 1, signal)
    if (!r.ok) return r
  }
  await b.cont.equipBestWeapon().catch(() => {})
  return { ok: true }
}

// mine the nearest oracle-known ore blocks until we own `want` of `item`
async function gatherOre (c, signal, re, item, want, opt = {}) {
  const b = c.bot; const o = c.oracle
  const failed = new Set()
  for (let guard = 0; guard < 90 && !signal.aborted && has(b, item) < want; guard++) {
    o.refresh(40)
    const list = o.find(re, b.pos, { count: 25, maxDist: opt.maxDist || 160, minY: opt.minY, maxY: opt.maxY }).filter(x => !failed.has(x.p.toString()))
    if (!list.length) return { ok: has(b, item) > 0, reason: 'no_more_known', got: has(b, item) }
    const t = list.find(x => !o.hasLavaNear(x.p, 1))
    if (!t) return { ok: has(b, item) > 0, reason: 'only_lava_adjacent', got: has(b, item) }
    const pk = await ensurePick(c, signal, needTier(t.n)); if (!pk.ok) return { ok: false, reason: pk.reason }
    log.info(`[quest] ore ${t.n} at ${t.p} d=${Math.round(t.d)} (have ${has(b, item)}/${want})`)
    if (!b.canReach(t.p, 4.2)) {
      const flat = Math.hypot(t.p.x - b.pos.x, t.p.z - b.pos.z)
      if (flat < 40 && Math.abs(t.p.y - b.pos.y) < 8) await b.goto(t.p, 3, { signal, timeoutMs: 15000 }).catch(() => {})
      if (!b.canReach(t.p, 4.2)) await c.miner.tunnelTo(t.p, signal)
    }
    if (!b.canReach(t.p, 4.6)) { failed.add(t.p.toString()); continue }
    const r = await b.digBlock(t.p)
    await b.waitTicks(12)
    if (r !== 'ok') { failed.add(t.p.toString()); continue }
    await c.miner.pickup(signal, 6)
    if (opt.onGot) opt.onGot(has(b, item))
  }
  return { ok: has(b, item) >= want, got: has(b, item) }
}

// dig a walkable staircase down (or up) to feet-level y, heading in a direction whose chunks are loaded
async function stairsTo (c, signal, y) {
  const b = c.bot
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]]
  let dir = c._stairDir || dirs[Math.floor(Math.random() * 4)]
  for (let guard = 0; guard < 25 && !signal.aborted; guard++) {
    if (Math.abs(b.pos.y - y) <= 1.2) return true
    const span = Math.min(40, Math.abs(b.pos.y - y) + 4)
    const tx = Math.floor(b.pos.x) + dir[0] * span; const tz = Math.floor(b.pos.z) + dir[1] * span
    const ok = await c.miner.tunnelTo(new Vec3(tx, y, tz), signal)
    if (!ok) { dir = dirs[(dirs.findIndex(d => d === dir) + 1 + guard) % 4] || dirs[0]; await sleep(200) }
    c._stairDir = dir
  }
  return Math.abs(b.pos.y - y) <= 1.5
}

async function surface (c, signal) {
  const b = c.bot
  for (let guard = 0; guard < 30 && !signal.aborted; guard++) {
    const gy = b.world.groundY(Math.floor(b.pos.x), Math.floor(b.pos.z), 319)
    if (gy !== null && gy <= b.pos.y - 0.5 && b.world.getBlock(new Vec3(Math.floor(b.pos.x), Math.floor(b.pos.y) + 2, Math.floor(b.pos.z)))?.name === 'air') return true
    const dir = c._stairDir || [1, 0]
    const ax = Math.floor(b.pos.x) + dir[0] * 8; const az = Math.floor(b.pos.z) + dir[1] * 8
    const ty = (b.world.groundY(ax, az, 319) ?? (b.pos.y + 10)) + 1
    const ok = await c.miner.tunnelTo(new Vec3(ax, ty, az), signal)
    if (!ok) c._stairDir = [[1, 0], [0, 1], [-1, 0], [0, -1]][guard % 4]
  }
  return false
}

async function giveToOwner (c, signal, item, count) {
  const b = c.bot
  const owner = c.cfg.owners[0]
  const loc = b.locate(owner)
  if (!loc) return false
  await More.travel(c, signal, () => (b.locate(owner) || loc).pos, { stop: 2.5, timeoutMs: 240000 })
  const p = b.findPlayer(owner)
  if (p) b.lookAt(p.pos.offset(0, 1.6, 0))
  return b.dropItem(n => n === item, count)
}

const STAGES = [
  { name: 'wooden_tools', done: (b) => tierOf(b) >= 0, run: async (c, s) => More.makeItem(c, 'wooden_pickaxe', 1, s) },
  { name: 'stone_tools', done: (b) => tierOf(b) >= 1 && has(b, 'stone_sword') + has(b, 'iron_sword') + has(b, 'diamond_sword') > 0, run: async (c, s) => { let r = await ensurePick(c, s, 1); if (r.ok) r = await More.makeItem(c, 'stone_sword', 1, s); if (r.ok) await More.makeItem(c, 'furnace', 1, s); return r } },
  { name: 'coal', done: (b) => has(b, 'coal') + has(b, 'torch') >= 8, run: async (c, s) => { const r = await gatherOre(c, s, /coal_ore$/, 'coal', 12); return r.ok ? r : { ok: false, reason: 'coal: ' + r.reason } } },
  { name: 'iron_pickaxe', done: (b) => tierOf(b) >= 2, run: async (c, s) => { const r = await gatherOre(c, s, /(^|_)iron_ore$/, 'raw_iron', 4); if (!r.ok) return { ok: false, reason: 'iron: ' + r.reason }; return ensurePick(c, s, 2) } },
  { name: 'iron_gear', done: (b) => has(b, 'iron_sword') + has(b, 'diamond_sword') > 0 && ['helmet', 'chestplate', 'leggings', 'boots'].every(p => b.armor.some(a => /iron|diamond/.test(b.itemName(a) || '') && (b.itemName(a) || '').endsWith(p)) || has(b, 'iron_' + p) || has(b, 'diamond_' + p)), run: async (c, s) => {
    const b = c.bot
    await gatherOre(c, s, /(^|_)iron_ore$/, 'raw_iron', 26)
    for (const it of ['iron_sword', 'iron_chestplate', 'iron_leggings', 'iron_helmet', 'iron_boots']) { await More.makeItem(c, it, 1, s) }
    await b.cont.equipBestArmor().catch(() => {}); await b.cont.equipBestWeapon().catch(() => {})
    return { ok: true }
  } },
  { name: 'diamonds', done: (b) => has(b, 'diamond_pickaxe') > 0 && ['helmet', 'chestplate', 'leggings', 'boots'].every(p => b.armor.some(a => (b.itemName(a) || '') === 'diamond_' + p) || has(b, 'diamond_' + p)), run: async (c, s) => diamondRun(c, s) }
]

async function diamondRun (c, signal, opts = {}) {
  const b = c.bot; const o = c.oracle
  const want = opts.count || 29
  c.report('diamond run shuru: nichle levels me jaa raha hu (oracle ne ores dekh liye hain)')
  const known = () => o.find(/diamond_ore$/, b.pos, { count: 1, maxDist: 220 })
  if (!known().length) {
    // nothing in view: dive to the diamond layer and explore outward from there
    await stairsTo(c, signal, -57)
    for (let hop = 0; hop < 10 && !known().length && !signal.aborted; hop++) {
      c.report('diamond nahi dikha, thoda door explore kar raha hu')
      await c.miner.tunnelTo(new Vec3(Math.floor(b.pos.x) + (hop % 2 ? -1 : 1) * 60, -57, Math.floor(b.pos.z) + (hop % 3 - 1) * 60), signal)
      o.refresh(80)
    }
  }
  const r = await gatherOre(c, signal, /diamond_ore$/, 'diamond', want, { onGot: (n) => { if (n % 5 === 0) c.report(`${n} diamonds ho gaye!`) } })
  log.info('[quest] diamonds gathered', JSON.stringify(r))
  const COST = { diamond_pickaxe: 3, diamond_chestplate: 8, diamond_leggings: 7, diamond_boots: 4, diamond_helmet: 5, diamond_sword: 2 }
  for (const it of Object.keys(COST)) {
    if (has(b, it) > 0 || b.armor.some(a => (b.itemName(a) || '') === it)) continue
    if (has(b, 'diamond') < COST[it]) continue
    await More.makeItem(c, it, 1, signal).catch(() => {})
  }
  await b.cont.equipBestArmor().catch(() => {}); await b.cont.equipBestWeapon().catch(() => {})
  const left = has(b, 'diamond')
  await surface(c, signal)
  if (left > 0 && opts.give !== false) { const ok = await giveToOwner(c, signal, 'diamond', left); c.report(ok ? `papa ye lo ${left} diamonds!` : `${left} diamonds mere paas hain, papa ko dene hain`) }
  return { ok: has(b, 'diamond_pickaxe') > 0, got: r.got }
}

async function auto (c, signal, opts = {}) {
  const b = c.bot
  for (const st of STAGES) {
    if (signal.aborted) return { ok: false, reason: 'aborted' }
    if (st.done(b)) continue
    c.report('quest stage: ' + st.name)
    const r = await st.run(c, signal)
    log.info(`[quest] stage ${st.name} -> ${JSON.stringify(r)}`)
    if (!r || !r.ok) return { ok: false, stage: st.name, reason: r && r.reason }
    c.mind.note(`quest ${st.name} done`, 3)
  }
  return { ok: true }
}

module.exports = { auto, gatherOre, stairsTo, surface, diamondRun, giveToOwner, STAGES }
