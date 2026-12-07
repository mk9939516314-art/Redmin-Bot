// Precise "real player" skills: see what is around, mine/place/fill exact blocks.
const { Vec3 } = require('vec3')

const DIRS = { front: 0, forward: 0, aage: 0, samne: 0, back: 1, peeche: 1, left: 2, right: 3, up: 4, upar: 4, down: 5, niche: 5, neeche: 5 }

function facing (b) {
  const r = b.yaw * Math.PI / 180
  let dx = -Math.sin(r); let dz = Math.cos(r)
  if (Math.abs(dx) > Math.abs(dz)) { dz = 0; dx = Math.sign(dx) } else { dx = 0; dz = Math.sign(dz) }
  return new Vec3(dx, 0, dz)
}
const cardinal = (f) => f.x > 0 ? 'east(+x)' : f.x < 0 ? 'west(-x)' : f.z > 0 ? 'south(+z)' : 'north(-z)'

function dirVec (b, name) {
  const k = DIRS[String(name || '').toLowerCase()]
  if (k === undefined) return null
  const f = facing(b)
  return [f, f.scaled(-1), new Vec3(f.z, 0, -f.x), new Vec3(-f.z, 0, f.x), new Vec3(0, 1, 0), new Vec3(0, -1, 0)][k]
}

const nm = (b, p) => { const x = b.world.getBlock(p); return x ? x.name : 'unloaded' }

function look (b) {
  const feet = b.pos.floored(); const f = facing(b)
  const line = (off) => [1, 2, 3, 4].map(d => nm(b, feet.plus(f.scaled(d)).offset(0, off, 0)))
  const counts = {}
  for (let dx = -6; dx <= 6; dx++) for (let dy = -3; dy <= 4; dy++) for (let dz = -6; dz <= 6; dz++) {
    const n = nm(b, feet.offset(dx, dy, dz))
    if (n !== 'air' && n !== 'unloaded') counts[n] = (counts[n] || 0) + 1
  }
  const top = Object.entries(counts).sort((a, c) => c[1] - a[1]).slice(0, 12).map(([k, v]) => `${k}:${v}`).join(', ')
  const specials = b.world.findBlocks(b.pos, n => /chest|bed$|crafting_table|furnace|barrel/.test(n), 20, 8).map(p => `${nm(b, p)}@${p.x},${p.y},${p.z}`)
  return JSON.stringify({
    position: feet.toString(), facing: cardinal(f),
    feet_block: nm(b, feet), below: nm(b, feet.offset(0, -1, 0)), above_head: nm(b, feet.offset(0, 2, 0)),
    in_front_feet_level: line(0), in_front_head_level: line(1), in_front_below: line(-1),
    left: nm(b, feet.plus(new Vec3(f.z, 0, -f.x))), right: nm(b, feet.plus(new Vec3(-f.z, 0, f.x))), behind: nm(b, feet.minus(f)),
    scene: scene(b),
    nearby_block_counts: top, containers_and_beds: specials,
    items_on_ground: [...b.items.values()].filter(i => i.pos.distanceTo(b.pos) < 12).length
  })
}

const ARROWS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']
function bearing (b, p) { const a = Math.atan2(p.x - b.pos.x, -(p.z - b.pos.z)); return ARROWS[((Math.round(a / (Math.PI / 4)) % 8) + 8) % 8] }

// compact awareness of everything around (entities, hazards, time) - cheap enough for every AI call
function scene (b, radius = 40) {
  const near = (p) => Math.round(p.distanceTo(b.pos))
  const host = b.hostileMobs(radius).slice(0, 6).map(m => `${m.type} ${near(m.pos)}m ${bearing(b, m.pos)}`)
  const hostSet = new Set(b.hostileMobs(radius).map(m => m))
  const passive = {}
  for (const m of b.mobs.values()) { if (hostSet.has(m) || m.pos.distanceTo(b.pos) > radius) continue; if (/^(item|xp_orb|arrow|boat|minecart|falling_block|armor_stand|painting|lightning_bolt|fishing_hook|thrown_trident|snowball|egg|ender_pearl|area_effect_cloud)$/.test(m.type)) continue; passive[m.type] = (passive[m.type] || 0) + 1 }
  const players = [...b.players.values()].filter(p => p.pos.distanceTo(b.pos) <= radius).map(p => `${p.username} ${near(p.pos)}m ${bearing(b, p.pos)}`)
  const items = [...b.items.values()].filter(i => i.pos.distanceTo(b.pos) < 16).length
  const f = b.pos.floored()
  const haz = []
  for (let k = 0; k < 8; k++) {
    const a = k * Math.PI / 4
    for (let d = 1; d <= 6; d++) {
      const x = Math.round(f.x + Math.sin(a) * d); const z = Math.round(f.z - Math.cos(a) * d)
      const g = b.world.groundY(x, z, f.y + 3)
      const blk = b.world.getBlock(new Vec3(x, f.y, z)); const blkB = b.world.getBlock(new Vec3(x, f.y - 1, z))
      const nmF = (blk && blk.name) || ''; const nmB = (blkB && blkB.name) || ''
      if (/lava/.test(nmF + nmB)) { haz.push(`lava ${d}m ${ARROWS[k]}`); break }
      if (g !== null && f.y - g > 3) { haz.push(`drop ${f.y - g} ${d}m ${ARROWS[k]}`); break }
      if (/water/.test(nmF + nmB) && d <= 3) { haz.push(`water ${d}m ${ARROWS[k]}`); break }
    }
  }
  return `hostile[${host.join('; ')}] animals${JSON.stringify(passive)} players[${players.join('; ')}] items=${items} hazards[${[...new Set(haz)].slice(0, 5).join('; ')}] day=${!b.isNight()} facing=${cardinal(facing(b))}`
}

async function reach (b, p, signal, range = 3.5) {
  if (b.canReach && b.canReach(p, range + 0.6)) return true
  return b.goto(p, range, { signal, timeoutMs: 20000 })
}

// Mine exact block(s): either at x,y,z or `count` blocks in a direction (front/down/up/left/right/back).
async function mineAt (b, args, signal) {
  const done = []
  const dig = async (p) => {
    const blk = b.world.getBlock(p)
    if (!blk || blk.name === 'air') return 'air'
    if (!(await reach(b, p, signal))) return 'unreachable'
    const r = await b.digBlock(p, args.x !== undefined)
    await b.waitTicks(8)
    if (r === 'ok') done.push(blk.name)
    return r
  }
  if (args.x !== undefined && args.y !== undefined && args.z !== undefined) {
    const r = await dig(new Vec3(+args.x, +args.y, +args.z).floored())
    return { dug: done, last: r }
  }
  const d = dirVec(b, args.direction || 'front')
  if (!d) return { dug: [], last: 'bad_direction' }
  const n = Math.max(1, Math.min(Number(args.count) || 1, 64))
  const f0 = b.pos.floored(); const base = f0.clone()
  for (let i = 1; i <= n && !signal.aborted; i++) {
    if (d.y === -1) {                      // dig down: block under feet, then drop into the hole
      const p = base.offset(0, -i, 0)
      const r = await dig(p); if (r !== 'ok' && r !== 'air') return { dug: done, last: r }
      await b.waitTicks(10)
    } else if (d.y === 1) {                // dig up (pillar of blocks above head)
      const r = await dig(base.offset(0, 1 + i, 0)); if (r !== 'ok' && r !== 'air') return { dug: done, last: r }
    } else {                               // horizontal: digs feet+head level, steps forward
      const t = base.plus(d.scaled(i))
      const r1 = await dig(t.offset(0, 1, 0)); const r2 = await dig(t)
      if (r1 === 'unbreakable' || r2 === 'unbreakable') return { dug: done, last: 'unbreakable' }
      if (args.walk !== false) await b.goto(new Vec3(t.x + 0.5, t.y, t.z + 0.5), 0.6, { signal, timeoutMs: 8000 })
    }
  }
  return { dug: done, last: 'ok' }
}

async function placeAt (b, args, signal) {
  const item = String(args.item || args.block || '').toLowerCase().replace(/^minecraft:/, '')
  let p
  if (args.x !== undefined) p = new Vec3(+args.x, +args.y, +args.z).floored()
  else { const d = dirVec(b, args.direction || 'front'); p = b.pos.floored().plus(d || facing(b)).offset(0, d && d.y ? 0 : 0, 0) }
  if (!(await reach(b, p, signal, 3.2))) return 'unreachable'
  return b.placeBlock(p, item)
}

// Jump and place a block under our own feet (refill a hole from the inside / climb out)
async function pillar (b, item) {
  const cell = b.pos.floored()
  const roof = b.world.getBlock(cell.offset(0, 2, 0))
  if (roof && !roof.replaceable && roof.name !== 'bedrock') await b.digBlock(cell.offset(0, 2, 0))
  b.controls.jump = true
  for (let i = 0; i < 14 && b.pos.y < cell.y + 1.05; i++) await b.waitTicks(1)
  b.controls.jump = false
  const peak = b.pos.y
  const r = await b.placeBlock(cell, item)
  await b.waitTicks(8)
  console.log(`[pillar] cell=${cell} peakY=${peak.toFixed(2)} place=${r} nowY=${b.pos.y.toFixed(2)} blk=${(b.world.getBlock(cell) || {}).name}`)
  return r
}

// Fill a box with a block. Works bottom-up, repeats passes so supported blocks unlock the rest.
async function fill (b, args, signal) {
  const item = String(args.item || args.block || 'dirt').toLowerCase().replace(/^minecraft:/, '')
  const a = [args.x1, args.y1, args.z1].map(Number); const c = [args.x2, args.y2, args.z2].map(Number)
  if ([...a, ...c].some(v => !Number.isFinite(v))) return { placed: 0, error: 'need x1,y1,z1,x2,y2,z2' }
  const lo = a.map((v, i) => Math.floor(Math.min(v, c[i]))); const hi = a.map((v, i) => Math.floor(Math.max(v, c[i])))
  if ((hi[0] - lo[0] + 1) * (hi[1] - lo[1] + 1) * (hi[2] - lo[2] + 1) > 600) return { placed: 0, error: 'region too big (max 600)' }
  let placed = 0; let noItem = false
  // standing inside the region (e.g. in the hole we just dug)? refill upwards from the inside
  let fails = 0
  for (let guard = 0; guard < 40 && !signal.aborted; guard++) {
    const f = b.pos.floored()
    const inside = f.x >= lo[0] && f.x <= hi[0] && f.z >= lo[2] && f.z <= hi[2] && f.y <= hi[1]
    if (!inside) break
    const r = await pillar(b, item)
    if (r === 'no_item') return { placed, error: `out of ${item}` }
    if (r === 'ok') placed++
    else if (++fails > 3) break
  }
  for (let pass = 0; pass < 4 && !signal.aborted && !noItem; pass++) {
    let missing = 0
    for (let y = lo[1]; y <= hi[1] && !noItem; y++) for (let x = lo[0]; x <= hi[0]; x++) for (let z = lo[2]; z <= hi[2]; z++) {
      if (signal.aborted) break
      const p = new Vec3(x, y, z); const cur = b.world.getBlock(p)
      if (!cur || !cur.replaceable) continue
      if (!(await reach(b, p, signal, 3))) { missing++; continue }
      const r = await b.placeBlock(p, item)
      if (r === 'no_item') { noItem = true; break }
      if (r === 'ok' || r === 'placed') placed++; else missing++
      await b.waitTicks(2)
    }
    if (!missing) break
  }
  return { placed, error: noItem ? `out of ${item}` : null }
}

module.exports = { scene, bearing, look, mineAt, placeAt, fill, facing, dirVec }
