// High-level player skills: crafting chains, smelting, storage, farming, animals, combat, exploration,
// portals, shelter, tower, branch mining, goals. Everything works without OP.
const { Vec3 } = require('vec3')
const log = require('./log')
const Miner = require('./miner')
const Skills = require('./skills')
const Containers = require('./containers')
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

const RAW = { log: /_log$/, cobblestone: /^(cobblestone|stone)$/, dirt: /^dirt$/, sand: /^sand$/, gravel: /^gravel$/, clay_ball: /^clay$/, coal: /^(deepslate_)?coal_ore$/, raw_iron: /^(deepslate_)?iron_ore$/, raw_gold: /^(deepslate_)?gold_ore$/, raw_copper: /^(deepslate_)?copper_ore$/, diamond: /^(deepslate_)?diamond_ore$/, redstone: /^(deepslate_)?redstone_ore$/, lapis_lazuli: /^(deepslate_)?lapis_ore$/, emerald: /^(deepslate_)?emerald_ore$/, quartz: /^quartz_ore$/, obsidian: /^obsidian$/ }
const MINE_ALIAS = { oak_log: 'log', birch_log: 'log', spruce_log: 'log', jungle_log: 'log', acacia_log: 'log', dark_oak_log: 'log', cobblestone: 'stone', raw_iron: 'iron', raw_gold: 'gold', raw_copper: 'copper', lapis_lazuli: 'lapis', diamond: 'diamond', coal: 'coal', redstone: 'redstone', emerald: 'emerald', sand: 'sand', gravel: 'gravel', dirt: 'dirt', obsidian: 'obsidian', quartz: 'quartz', clay_ball: 'clay' }
const TAG_DEFAULT = { 'minecraft:planks': 'oak_planks', 'minecraft:logs': 'oak_log', 'minecraft:logs_that_burn': 'oak_log', 'minecraft:stone_tool_materials': 'cobblestone', 'minecraft:stone_crafting_materials': 'cobblestone', 'minecraft:coals': 'coal', 'minecraft:wool': 'white_wool', 'minecraft:wooden_slabs': 'oak_slab' }

function has (b, name) { return b.countItem(n => n === name) }
function tagHave (b, ing) {
  const inv = b.cont.counts()
  return Object.keys(inv).find(n => inv[n] >= (ing.count || 1) && b.cont.ingOk(n, ing))
}

// Craft anything: gathers/crafts/smelts ingredients recursively. Needs a crafting table for 3x3 recipes (placed automatically).
async function makeItem (c, name, count, signal, depth = 0) {
  const b = c.bot
  name = String(name).replace(/^minecraft:/, '').toLowerCase()
  if (depth > 7) return { ok: false, reason: 'too_deep:' + name }
  if (has(b, name) >= count) return { ok: true }
  const need = count - has(b, name)
  const recs = b.cont.recipeFor(name)
  if (recs.length) {
    // pick the recipe whose ingredients we can most easily make
    const rec = recs.find(r => b.cont.canCraft(r, Math.ceil(need / r.outputCount))) || recs[0]
    const times = Math.ceil(need / rec.outputCount)
    // make each missing ingredient
    for (let t = 0; t < 1; t++) {
      const tally = {}
      for (const ing of rec.input) {
        let target
        if (ing.descriptor_type === 'name') target = String(ing.name).replace(/^minecraft:/, '').replace(/:\d+$/, '')
        else target = TAG_DEFAULT[ing.tag] || String(ing.tag).replace('minecraft:', '')
        if (ing.descriptor_type === 'item_tag' && tagHave(b, ing)) continue
        tally[target] = (tally[target] || 0) + (ing.count || 1) * times
      }
      for (const [tgt, n] of Object.entries(tally)) {
        if (has(b, tgt) >= n) continue
        // planks from any log type
        const r = await makeItem(c, tgt, n, signal, depth + 1)
        if (!r.ok) return { ok: false, reason: `need ${tgt}: ${r.reason}` }
      }
    }
    if (b.cont.needsTable(name) && !(b.cont.open && b.cont.open.windowType !== 'inventory')) {
      const st = await ensureStation(c, 'crafting_table', signal)
      if (!st.ok) return { ok: false, reason: 'no crafting table: ' + st.reason }
      const ok = await b.cont.openBlock(st.pos, signal)
      if (!ok) return { ok: false, reason: 'could not open crafting table' }
    }
    const r = await b.cont.craft(name, times)
    await b.cont.close()
    return r.ok ? { ok: true } : { ok: false, reason: r.reason }
  }
  // smeltable?
  const smeltSrc = Object.entries(Containers.SMELT).find(([, out]) => out === name)
  if (smeltSrc && RAW[smeltSrc[0]] !== undefined || (smeltSrc && has(b, smeltSrc[0]))) {
    const src = smeltSrc[0]
    if (has(b, src) < need) { const r = await makeItem(c, src, need, signal, depth + 1); if (!r.ok) return r }
    return smeltItems(c, src, need, signal)
  }
  // raw gather
  const key = MINE_ALIAS[name]
  if (key || RAW[name]) {
    let res = await c.miner.mine(key || name, need, signal)
    for (let k = 0; k < 3 && !res.noTool && has(b, name) < count && !signal.aborted; k++) { await c.miner.pickup(signal, 10); await b.waitTicks(20); if (has(b, name) >= count) break; const more = await c.miner.mine(key || name, count - has(b, name), signal); res = { dug: (res.dug || 0) + more.dug, noTool: more.noTool }; if (!more.dug) break }
    if (res.noTool) {
      const pick = res.noTool.includes('iron') || /diamond|gold|redstone|emerald/.test(res.noTool) ? 'iron_pickaxe' : res.noTool.includes('coal') || /stone|ore/.test(res.noTool) ? (/iron|lapis|copper/.test(res.noTool) ? 'stone_pickaxe' : 'wooden_pickaxe') : 'wooden_pickaxe'
      const tier = /diamond|gold|redstone|emerald|obsidian/.test(res.noTool) ? 'iron_pickaxe' : /iron|lapis|copper/.test(res.noTool) ? 'stone_pickaxe' : 'wooden_pickaxe'
      const rr = await makeItem(c, tier || pick, 1, signal, depth + 1)
      if (!rr.ok) return { ok: false, reason: 'need tool ' + tier + ': ' + rr.reason }
      await c.miner.mine(key || name, need - res.dug, signal)
    }
    return has(b, name) >= count ? { ok: true } : { ok: false, reason: `could only get ${has(b, name)}/${count} ${name}` }
  }
  return { ok: false, reason: 'no recipe or source for ' + name }
}

function freeSpotNear (b) {
  const f = b.pos.floored()
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1], [2, 0], [0, 2], [-2, 0], [0, -2]]) {
    const p = f.offset(dx, 0, dz)
    const here = b.world.getBlock(p); const below = b.world.getBlock(p.offset(0, -1, 0)); const above = b.world.getBlock(p.offset(0, 1, 0))
    if (here && here.replaceable && above && above.replaceable && below && below.solid) return p
  }
  return null
}

async function ensureStation (c, kind, signal) {
  const b = c.bot
  const re = kind === 'chest' ? /^(chest|barrel|trapped_chest)$/ : new RegExp('^' + kind + '$')
  const found = b.world.findBlocks(b.pos, n => re.test(n), 10, 4).sort((x, y) => x.distanceTo(b.pos) - y.distanceTo(b.pos))
  if (found.length) return { ok: true, pos: found[0] }
  if (has(b, kind) < 1) {
    const r = await makeItem(c, kind, 1, signal, 1)
    if (!r.ok) return { ok: false, reason: r.reason }
  }
  const spot = freeSpotNear(b)
  if (!spot) return { ok: false, reason: 'no free spot to place ' + kind }
  const r = await b.placeBlock(spot, kind)
  if (r !== 'ok') { await b.waitTicks(4); if (!b.world.getBlock(spot) || b.world.getBlock(spot).name !== kind) return { ok: false, reason: 'placing ' + kind + ' failed: ' + r } }
  return { ok: true, pos: spot }
}

async function smeltItems (c, input, count, signal) {
  const b = c.bot
  const kind = /beef|porkchop|chicken|mutton|rabbit|cod|salmon|potato|kelp/.test(input) ? 'smoker' : 'furnace'
  let st = await ensureStation(c, kind === 'smoker' ? 'furnace' : 'furnace', signal)
  if (!st.ok) return { ok: false, reason: st.reason }
  const o = await b.cont.openBlock(st.pos, signal)
  if (!o) return { ok: false, reason: 'could not open furnace' }
  const r = await b.cont.smeltOpen(input, count, signal)
  await b.cont.close()
  return r.ok ? { ok: true, got: r.got } : { ok: false, reason: r.reason }
}

const ESSENTIAL = /(pickaxe|axe|shovel|hoe|sword|bow|crossbow|shield|helmet|chestplate|leggings|boots|torch|bucket|flint|shears|fishing_rod|elytra|ender_pearl|arrow|totem)$|^(bread|apple|cooked_|golden_apple|torch|crafting_table|furnace|chest)/

async function storeItems (c, signal, filter) {
  const b = c.bot
  let pos = c.saved && c.saved.chest ? new Vec3(c.saved.chest.x, c.saved.chest.y, c.saved.chest.z) : null
  const blk = pos && b.world.getBlock(pos)
  if (!blk || !/chest|barrel/.test(blk.name)) {
    const st = await ensureStation(c, 'chest', signal)
    if (!st.ok) return { ok: false, reason: st.reason }
    pos = st.pos
    if (c.saved) { c.saved.chest = { x: pos.x, y: pos.y, z: pos.z }; c.save && c.save() }
  }
  const o = await b.cont.openBlock(pos, signal)
  if (!o) return { ok: false, reason: 'could not open chest' }
  const test = filter ? (n => new RegExp(filter, 'i').test(n)) : (n => !ESSENTIAL.test(n))
  const moved = await b.cont.put(test, 9999)
  const v = b.cont.view()
  await b.cont.close()
  return { ok: true, moved, chest: v && v.items.slice(0, 20) }
}

async function fetchFromChest (c, item, count, signal) {
  const b = c.bot
  const pos = c.saved && c.saved.chest ? new Vec3(c.saved.chest.x, c.saved.chest.y, c.saved.chest.z) : (b.world.findBlocks(b.pos, n => /chest|barrel/.test(n), 30, 1)[0])
  if (!pos) return { ok: false, reason: 'no chest known' }
  const o = await b.cont.openBlock(pos, signal)
  if (!o) return { ok: false, reason: 'could not open chest' }
  let got = 0
  for (let i = 0; i < o.slots.length && got < count; i++) { const it = o.slots[i]; if (it && (item === 'all' || b.cont.nm(it) === item)) got += await b.cont.take(i, count - got) }
  await b.cont.close()
  return { ok: got > 0, got }
}

// ───── farming ─────
const CROPS = { wheat: 'wheat_seeds', carrots: 'carrot', potatoes: 'potato', beetroot: 'beetroot_seeds', melon_stem: 'melon_seeds', pumpkin_stem: 'pumpkin_seeds', nether_wart: 'nether_wart' }
const CROP_BLOCKS = /^(wheat|carrots|potatoes|beetroot|nether_wart|melon_block|pumpkin|reeds|cactus|cocoa|sweet_berry_bush|bamboo|kelp)$/

async function harvest (c, signal, radius = 10) {
  const b = c.bot; let n = 0
  const cells = b.world.findBlocks(b.pos, nm => CROP_BLOCKS.test(nm), radius, 60).sort((x, y) => x.distanceTo(b.pos) - y.distanceTo(b.pos))
  for (const p of cells) {
    if (signal.aborted) break
    const blk = b.world.getBlock(p)
    if (!blk) continue
    const props = b.world.props(p)
    const age = props.growth ?? props.age ?? props.growth_stage
    if (['wheat', 'carrots', 'potatoes', 'beetroot', 'nether_wart', 'cocoa', 'sweet_berry_bush'].includes(blk.name) && age !== undefined && Number(age) < (blk.name === 'beetroot' || blk.name === 'nether_wart' ? 3 : 7)) continue
    if (blk.name === 'reeds' || blk.name === 'cactus' || blk.name === 'bamboo') { const below = b.world.getBlock(p.offset(0, -1, 0)); if (!below || below.name === blk.name === false) continue }
    if (!b.canReach(p, 4.4)) await b.goto(p, 3, { signal, timeoutMs: 15000 })
    const r = await b.digBlock(p)
    if (r === 'ok') {
      n++
      const seed = CROPS[blk.name]
      await b.waitTicks(6)
      if (seed && has(b, seed) > 0 && /^(wheat|carrots|potatoes|beetroot|nether_wart)$/.test(blk.name)) await b.useItemOn(p.offset(0, -1, 0), seed)
    }
  }
  await c.miner.pickup(signal, 8)
  return n
}

async function plant (c, signal, seed, radius = 6) {
  const b = c.bot; let n = 0
  seed = seed || ['wheat_seeds', 'carrot', 'potato', 'beetroot_seeds'].find(s => has(b, s) > 0)
  if (!seed) return { ok: false, reason: 'no seeds/crops in inventory' }
  // till dirt next to water with a hoe, then plant
  const hoe = ['netherite_hoe', 'diamond_hoe', 'iron_hoe', 'stone_hoe', 'golden_hoe', 'wooden_hoe'].find(h => has(b, h) > 0)
  const dirts = b.world.findBlocks(b.pos, nm => /^(dirt|grass_block|farmland)$/.test(nm), radius, 40).filter(p => { const a = b.world.getBlock(p.offset(0, 1, 0)); return a && a.replaceable }).sort((x, y) => x.distanceTo(b.pos) - y.distanceTo(b.pos))
  for (const p of dirts.slice(0, 24)) {
    if (signal.aborted) break
    if (!b.canReach(p, 4.2)) await b.goto(p, 3, { signal, timeoutMs: 12000 })
    let blk = b.world.getBlock(p)
    if (blk.name !== 'farmland') { if (!hoe) return { ok: n > 0, planted: n, reason: n ? '' : 'need a hoe' }; await b.useItemOn(p, hoe); await b.waitTicks(4); blk = b.world.getBlock(p) }
    if (blk.name === 'farmland' && has(b, seed) > 0) { await b.useItemOn(p, seed); await b.waitTicks(3); n++ }
  }
  return { ok: n > 0, planted: n }
}

// ───── animals ─────
const FOOD_FOR = { cow: 'wheat', sheep: 'wheat', mooshroom: 'wheat', pig: 'carrot', chicken: 'wheat_seeds', horse: 'golden_apple', donkey: 'golden_carrot', wolf: 'bone', cat: 'cod', ocelot: 'cod', parrot: 'wheat_seeds', rabbit: 'carrot', llama: 'hay_block', goat: 'wheat', camel: 'cactus', fox: 'sweet_berries', panda: 'bamboo', turtle: 'seagrass', bee: 'poppy' }

function nearestMob (b, type, max = 40) {
  const re = new RegExp('^' + String(type).replace(/[^a-z_]/gi, '') + '$', 'i')
  return [...b.mobs.values()].filter(m => re.test(m.type) && m.pos.distanceTo(b.pos) <= max).sort((x, y) => x.pos.distanceTo(b.pos) - y.pos.distanceTo(b.pos))
}

async function animal (c, signal, type, action, item) {
  const b = c.bot
  const list = nearestMob(b, type)
  if (!list.length) return { ok: false, reason: `no ${type} nearby` }
  const doOne = async (m, act) => {
    if (!b.pos.distanceTo(m.pos) < 3) await b.goto(m.pos, 2, { signal, timeoutMs: 15000 })
    if (act === 'kill') { for (let i = 0; i < 12 && b.mobs.has(String(m.runtimeId)); i++) { await b.attack(m); await b.waitTicks(10) } return }
    const it = item || (act === 'milk' ? 'bucket' : act === 'shear' ? 'shears' : act === 'tame' ? FOOD_FOR[type] : act === 'ride' ? null : FOOD_FOR[type])
    if (it && has(b, it) < 1) throw new Error('need ' + it)
    await b.interactEntity(m, it)
  }
  try {
    if (action === 'breed') { for (const m of list.slice(0, 2)) await doOne(m, 'feed'); return { ok: true, note: 'fed 2 animals' } }
    if (action === 'kill' || action === 'hunt') { await doOne(list[0], 'kill'); await c.miner.pickup(signal, 8); return { ok: true } }
    await doOne(list[0], action)
    return { ok: true }
  } catch (e) { return { ok: false, reason: e.message } }
}

// ───── combat (see combat.js) ─────
async function fight (c, signal, targetType, seconds = 30, allowPlayer = false) {
  const Combat = require('./combat')
  const b = c.bot
  if (allowPlayer && targetType && b.findPlayer(targetType)) return Combat.engage(c, signal, { seconds, player: () => b.findPlayer(targetType) })
  return Combat.engage(c, signal, { seconds, type: targetType || null })
}

// ───── exploration / structures / places ─────
const SIGS = {
  village: ['bell', 'hay_block', 'composter', 'lectern'], desert_pyramid: ['chiseled_sandstone'], jungle_temple: ['tripwire_hook', 'mossy_cobblestone'],
  ocean_monument: ['prismarine_bricks', 'sea_lantern', 'dark_prismarine'], mineshaft: ['cobweb', 'rail'], stronghold: ['end_portal_frame', 'stone_bricks'],
  ancient_city: ['sculk_shrieker', 'reinforced_deepslate', 'sculk_catalyst'], trial_chambers: ['trial_spawner', 'vault', 'copper_bulb'], woodland_mansion: ['dark_oak_planks'],
  pillager_outpost: ['dark_oak_log'], ruined_portal: ['crying_obsidian', 'obsidian'], nether_fortress: ['nether_brick_fence', 'nether_wart'], bastion: ['gilded_blackstone', 'polished_blackstone_bricks'],
  end_city: ['purpur_block', 'purpur_pillar'], shipwreck: ['oak_planks'], igloo: ['snow_block'], swamp_hut: ['spruce_planks'], dungeon: ['mossy_cobblestone', 'spawner'], spawner: ['spawner'],
  diamond: ['diamond_ore', 'deepslate_diamond_ore'], ancient_debris: ['ancient_debris'], chest: ['chest'], portal: ['portal', 'end_portal']
}

function scan (c, what, radius = 60) {
  const b = c.bot
  const names = SIGS[what] || [what]
  const set = new Set(names)
  const hits = b.world.findBlocks(b.pos, n => set.has(n), radius, 5)
  return hits.sort((x, y) => x.distanceTo(b.pos) - y.distanceTo(b.pos))
}

function remember (c, name, pos) {
  c.saved.places = c.saved.places || {}
  c.saved.places[String(name).toLowerCase()] = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) }
  c.save && c.save()
}

async function exploreFor (c, signal, what, maxMinutes = 8) {
  const b = c.bot
  const end = Date.now() + maxMinutes * 60000
  let ang = Math.random() * Math.PI * 2; let r = 40
  const found = () => { const h = scan(c, what, 64); return h.length ? h[0] : null }
  let f = found()
  while (!f && !signal.aborted && Date.now() < end) {
    const target = b.pos.offset(Math.cos(ang) * r, 0, Math.sin(ang) * r)
    const gy = b.world.groundY(Math.floor(target.x), Math.floor(target.z), 120)
    await b.goto(new Vec3(target.x, gy !== null ? gy + 1 : b.pos.y, target.z), 3, { signal, timeoutMs: 40000 })
    ang += 0.9; r = Math.min(r + 10, 90)
    f = found()
  }
  if (f) { remember(c, what, f); return { ok: true, at: `${f.x},${f.y},${f.z}` } }
  return { ok: false, reason: 'not found nearby (explored ~' + maxMinutes + ' min)' }
}

function compass (c) {
  const b = c.bot
  const out = {}
  const add = (n, p) => { const dx = p.x - b.pos.x; const dz = p.z - b.pos.z; out[n] = { x: p.x, y: p.y, z: p.z, dist: Math.round(Math.hypot(dx, dz)), dir: Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : (dz > 0 ? 'south' : 'north') } }
  if (c.saved.home) add('home', c.saved.home)
  if (c.cfg.base) add('base', { x: c.cfg.base[0], y: c.cfg.base[1], z: c.cfg.base[2] })
  for (const [k, v] of Object.entries(c.saved.places || {})) add(k, v)
  out.you = b.pos.floored().toString()
  return out
}

// ───── shelter / tower / branch mine / portal ─────
async function shelter (c, signal) {
  const b = c.bot
  const mat = ['cobblestone', 'dirt', 'oak_planks', 'stone', 'netherrack', 'sand'].find(m => has(b, m) >= 12)
  if (!mat) { const r = await makeItem(c, 'dirt', 14, signal); if (!r.ok) return { ok: false, reason: 'no building blocks: ' + r.reason } }
  const m = mat || 'dirt'
  const f = b.pos.floored(); let placed = 0
  const cells = []
  for (let dy = 0; dy <= 2; dy++) for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) { if (dx === 0 && dz === 0 && dy < 2) continue; if (dy === 2 || dx !== 0 || dz !== 0) cells.push(f.offset(dx, dy, dz)) }
  cells.sort((a, z) => a.y - z.y)
  for (const p of cells) { if (signal.aborted) break; const r = await b.placeBlock(p, m); if (r === 'ok') placed++; await b.waitTicks(2) }
  return { ok: placed > 0, placed }
}

async function tower (c, signal, n = 5) {
  const b = c.bot
  const m = ['cobblestone', 'dirt', 'oak_planks', 'stone', 'sand'].find(x => has(b, x) >= 1)
  if (!m) return { ok: false, reason: 'no blocks' }
  let up = 0
  for (let i = 0; i < n && !signal.aborted; i++) {
    const cell = b.pos.floored()
    b.controls.jump = true
    for (let k = 0; k < 14 && b.pos.y < cell.y + 1.05; k++) await b.waitTicks(1)
    b.controls.jump = false
    const r = await b.placeBlock(cell, m)
    await b.waitTicks(8)
    if (r === 'ok') up++
  }
  return { ok: up > 0, up }
}

async function branchMine (c, signal, length = 24, y = null) {
  const b = c.bot
  if (y !== null && Math.abs(b.pos.y - y) > 2) { const r = await Skills.mineAt(b, { direction: b.pos.y > y ? 'down' : 'up', count: Math.abs(Math.round(b.pos.y - y)) }, signal) }
  const dirs = ['front']; let dug = []
  const main = await Skills.mineAt(b, { direction: 'front', count: length }, signal)
  dug = dug.concat(main.dug)
  for (let i = 3; i < length && !signal.aborted; i += 3) { /* side branches */ }
  await c.miner.pickup(signal, 8)
  return { ok: dug.length > 0, dug: dug.length }
}

async function buildPortal (c, signal) {
  const b = c.bot
  if (has(b, 'obsidian') < 10) return { ok: false, reason: `need 10 obsidian (have ${has(b, 'obsidian')}) and a diamond pickaxe to mine it` }
  if (has(b, 'flint_and_steel') < 1) { const r = await makeItem(c, 'flint_and_steel', 1, signal); if (!r.ok) return { ok: false, reason: 'need flint_and_steel: ' + r.reason } }
  const f = b.pos.floored()
  const o = f.offset(2, 0, 0) // frame in X-Y plane: x..x+3, y..y+4
  const cells = []
  for (let x = 0; x < 4; x++) { cells.push(o.offset(x, 0, 0)); cells.push(o.offset(x, 4, 0)) }
  for (let y = 1; y < 4; y++) { cells.push(o.offset(0, y, 0)); cells.push(o.offset(3, y, 0)) }
  for (const p of cells) { if (signal.aborted) break; if (!b.canReach(p, 4)) await b.goto(p.offset(0, 0, 2), 1.5, { signal, timeoutMs: 8000 }); await b.placeBlock(p, 'obsidian'); await b.waitTicks(2) }
  await b.useItemOn(o.offset(1, 0, 0), 'flint_and_steel')
  await b.waitTicks(20)
  const lit = b.world.getBlock(o.offset(1, 1, 0))
  if (lit && /portal/.test(lit.name)) { remember(c, 'portal', o.offset(1, 1, 0)); return { ok: true, at: o.offset(1, 1, 0).toString() } }
  return { ok: false, reason: 'frame built but portal not lit (check obsidian/flint)' }
}

async function enterPortal (c, signal) {
  const b = c.bot
  const ps = b.world.findBlocks(b.pos, n => n === 'portal', 40, 1)
  if (!ps.length) return { ok: false, reason: 'no nether portal nearby' }
  const dim0 = b.dimension
  await b.goto(ps[0].offset(0.5, 0, 0.5), 0.4, { signal, timeoutMs: 20000 })
  for (let i = 0; i < 30 && b.dimension === dim0 && !signal.aborted; i++) await sleep(500)
  return { ok: b.dimension !== dim0, dimension: b.dimension }
}

async function jumpTo (c, signal, x, y, z) {
  const b = c.bot
  const t = new Vec3(x + 0.5, y, z + 0.5)
  b.lookAt(t.offset(0, 1.6, 0))
  b.controls.forward = true; b.controls.sprint = true
  await b.waitTicks(4)
  b.controls.jump = true; await b.waitTicks(2); b.controls.jump = false
  for (let i = 0; i < 25 && b.pos.distanceTo(t) > 1.2 && !signal.aborted; i++) await b.waitTicks(1)
  b.controls.forward = false; b.controls.sprint = false
  return b.pos.distanceTo(t) <= 1.8
}

// ───── enchant / trade (container windows) ─────
async function enchant (c, signal, item, level = 1) {
  const b = c.bot
  const st = await ensureStation(c, 'enchanting_table', signal)
  if (!st.ok) return { ok: false, reason: st.reason }
  if (has(b, 'lapis_lazuli') < level) return { ok: false, reason: 'need lapis_lazuli x' + level }
  const o = await b.cont.openBlock(st.pos, signal)
  if (!o) return { ok: false, reason: 'could not open enchanting table' }
  let opts = null
  const h = p => { opts = p.options }
  b.client.once('player_enchant_options', h)
  await b.cont.put(n => n === item, 1, 'enchant_input', 0)
  await b.cont.put(n => n === 'lapis_lazuli', level, 'enchant_lapis', 1)
  await sleep(800)
  log.info('[enchant] options ' + JSON.stringify(opts || null).slice(0, 300))
  if (!opts || !opts.length) { await b.cont.close(); return { ok: false, reason: 'no enchant options (need bookshelves/xp?)' } }
  const pick = opts[Math.min(level - 1, opts.length - 1)]
  const r = await b.cont.req([{ type_id: 'craft_recipe_optional', legacy_type_id: 15, recipe_network_id: pick.enchant_slot !== undefined ? pick.enchant_slot : pick.slot, filtered_string_index: 0 }], 2500)
  await sleep(500)
  const v = b.cont.view()
  await b.cont.close()
  return { ok: r.status === 'ok', status: r.status, window: v }
}

// Long distance travel: hop toward the target, re-reading its position (player may move)
async function travel (c, signal, target, opts = {}) {
  const b = c.bot
  const stop = opts.stop || 2.5
  let fails = 0
  const t0 = Date.now()
  for (let hop = 0; hop < 120 && !signal.aborted && Date.now() - t0 < (opts.timeoutMs || 600000); hop++) {
    const dest = typeof target === 'function' ? target() : target
    if (!dest) return false
    const d = Math.hypot(dest.x - b.pos.x, dest.z - b.pos.z)
    if (d <= stop && Math.abs(dest.y - b.pos.y) < 6) return true
    const step = Math.min(d, fails > 1 ? 14 : 28)
    const dirx = (dest.x - b.pos.x) / (d || 1); const dirz = (dest.z - b.pos.z) / (d || 1)
    // when blocked, try sidestepping left/right of the straight line
    const side = fails > 0 ? ((fails % 2) ? 1 : -1) * Math.min(fails * 6, 24) : 0
    const hx = b.pos.x + dirx * step - dirz * side; const hz = b.pos.z + dirz * step + dirx * side
    let gy = b.world.groundY(Math.floor(hx), Math.floor(hz), Math.max(b.pos.y + 12, dest.y + 6))
    if (gy === null) gy = d <= step ? dest.y : b.pos.y
    const ok = await b.goto(new Vec3(hx, gy + (d <= step ? 0 : 1), hz), d <= step ? stop : 3, { signal, timeoutMs: 45000 })
    if (!ok || b.pos.distanceTo(new Vec3(hx, b.pos.y, hz)) > 6) fails++; else fails = Math.max(0, fails - 1)
    if (fails > 8) return false
  }
  return false
}

module.exports = { travel, makeItem, ensureStation, smeltItems, storeItems, fetchFromChest, harvest, plant, animal, fight, scan, remember, exploreFor, compass, shelter, tower, branchMine, buildPortal, enterPortal, jumpTo, enchant, SIGS, nearestMob }
