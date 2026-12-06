// Offline simulation: fake server world (flat grass + a tree) to test movement, pathfinding,
// building and gathering logic end-to-end without a real server.
const { Vec3 } = require('vec3')
const Bot = require('../src/bot')
const Controller = require('../src/controller')
const cfg = { host: 'x', port: 1, username: 'Redmin', version: '1.26.60', dataFolder: '/tmp/rbdata', aiKey: '', chatMode: 'smart', nicknames: ['bot'], ignore: [], autoGather: true, stockTarget: 0, greet: '', greetPlayers: false, owners: ['redshotog'], protect: false, cheatTools: false, autonomy: false, autonomyMinutes: 99, aiModel: 'x', aiBaseUrl: 'http://127.0.0.1:1' }
const bot = new Bot(cfg)
const reg = bot.registry
reg.handleStartGame({ itemstates: reg.itemsArray.map(i => ({ name: 'minecraft:' + i.name, runtime_id: i.id })), block_network_ids_are_hashes: false })
// Use the real item palette from minecraft-data (ids = vanilla ids)
const W = bot.world
const st = (n) => reg.blocksByName[n].defaultState
for (let cx = -3; cx <= 3; cx++) for (let cz = -3; cz <= 3; cz++) {
  const col = W.newColumn(cx, cz); bot.subReady.add(cx + ',' + cz)
  for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) {
    col.setBlock(new Vec3(x, 63, z), W.Block.fromStateId(st('grass_block'), 0))
    col.setBlock(new Vec3(x, 62, z), W.Block.fromStateId(st('dirt'), 0))
  }
}
// a wall obstacle and a tree
for (let z = -4; z <= 4; z++) for (let y = 64; y <= 66; y++) W.setBlockStateId(new Vec3(5, y, z), st('stone'))
for (let y = 64; y <= 68; y++) W.setBlockStateId(new Vec3(-8, y, 6), st('oak_log'))
for (let y = 64; y <= 67; y++) W.setBlockStateId(new Vec3(-12, y, -9), st('birch_log'))

const sent = []
const itemId = (n) => reg.itemsByName[n].id
bot.client = {
  queue: (name, p) => handle(name, p), write: (name, p) => handle(name, p)
}
let tick = 0; const breaks = {}
function handle (name, p) {
  sent.push(name)
  if (name === 'inventory_transaction' && p.transaction.transaction_type === 'item_use') {
    const d = p.transaction.transaction_data
    const off = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]][d.face]
    const pos = new Vec3(d.block_position.x + off[0], d.block_position.y + off[1], d.block_position.z + off[2])
    const eye = bot.pos.offset(0, 1.62, 0)
    if (eye.distanceTo(pos.offset(0.5, 0.5, 0.5)) > 6) throw new Error('placed too far ' + eye.distanceTo(pos))
    const it = bot.inventory[d.hotbar_slot]
    if (!it || it.network_id !== d.held_item.network_id) throw new Error('held item mismatch')
    const name = reg.items[it.network_id].name
    setTimeout(() => { W.setBlockStateId(pos, st(name)); it.count--; if (!it.count) bot.inventory[d.hotbar_slot] = null }, 30)
  }
  if (name === 'player_auth_input') {
    tick++
    for (const a of p.block_action || []) {
      const k = `${a.position.x},${a.position.y},${a.position.z}`
      if (a.action === 'start_break') breaks[k] = tick
      if (a.action === 'predict_break' && breaks[k] !== undefined) {
        const b = W.getBlock(a.position)
        W.setBlockStateId(new Vec3(a.position.x, a.position.y, a.position.z), st('air'))
        const drop = b.name === 'grass_block' ? 'dirt' : b.name === 'stone' ? 'cobblestone' : b.name
        give(drop, 1)
      }
    }
  }
  if (name === 'item_stack_request') {
    const a = p.requests[0].actions[0]
    if (a.type_id === 'swap') { /* bot already swapped locally */ }
  }
}
function give (n, c) {
  const id = itemId(n)
  let slot = bot.inventory.findIndex(i => i && i.network_id === id && i.count < 64)
  if (slot < 0) slot = bot.inventory.findIndex(i => !i)
  if (!bot.inventory[slot]) bot.inventory[slot] = { network_id: id, count: 0, metadata: 0, has_stack_id: true, stack_id: slot + 1, block_runtime_id: 0, extra: { has_nbt: false, can_place_on: [], can_destroy: [] } }
  bot.inventory[slot].count += c
}
bot.pos = new Vec3(0.5, 64, 0.5)
bot.spawned = true; bot.closed = false
bot.tickTimer = setInterval(() => bot.tick(), 5) // 10x speed
const ctrl = new Controller(bot, cfg)
const chats = []; bot.chat = (m) => { chats.push(m); console.log('  [bot chat]', m) }
bot.players.set('9', { username: 'Redshot', pos: new Vec3(10.5, 64, 0.5), runtimeId: 9n })

const assert = (c, m) => { if (!c) { console.log('✘', m); process.exitCode = 1 } else console.log('✔', m) }
;(async () => {
  // 1. physics: stands on ground
  await bot.waitTicks(20)
  assert(Math.abs(bot.pos.y - 64) < 0.01, 'stands on ground y=' + bot.pos.y.toFixed(2))
  // 2. pathfind around the stone wall to the player
  let ok = await bot.goto(new Vec3(10.5, 64, 0.5), 1.5, { timeoutMs: 20000 })
  assert(ok, 'walked around wall to player, pos ' + bot.pos.floored())
  // 3. jump onto 1-block step
  W.setBlockStateId(new Vec3(12, 64, 3), st('stone'))
  ok = await bot.goto(new Vec3(12.5, 65, 3.5), 0.6, { timeoutMs: 10000 })
  assert(ok && Math.abs(bot.pos.y - 65) < 0.05, 'jumped up a block, y=' + bot.pos.y.toFixed(2))
  await bot.goto(new Vec3(0.5, 64, 0.5), 1, { timeoutMs: 20000 })
  // 4. gather wood (tree chopping) with no tools
  const g = await ctrl.gatherer.gather('wood', 6, { aborted: false })
  assert(g.got >= 6, `gathered wood ${JSON.stringify(g)}`)
  // 5. build a small house via chat (keyword mode) — give blocks first
  give('oak_planks', 64); give('oak_planks', 64); give('cobblestone', 64); give('glass', 10)
  bot.yaw = 180 // face north
  const Tools = require('../src/tools')
  const r1 = await Tools.run(ctrl, 'build', { structure: 'house', width: 5, length: 5, height: 3 }, { requester: 'Redshot', owner: false })
  assert(/started/.test(r1), 'build tool: ' + r1)
  await new Promise(r => setTimeout(r, 300))
  assert(ctrl.task && ctrl.task.name.startsWith('build'), 'build task running')
  await ctrl.task.promise
  const placedPlace = sent.filter(s => s === 'inventory_transaction').length
  assert(placedPlace > 40, 'placed blocks: ' + placedPlace)
  // permissions: non-owner can never run raw commands / give items via OP
  assert(/denied/.test(await Tools.run(ctrl, 'command', { command: 'stop' }, { requester: 'Hacker', owner: false })), 'non-owner command denied')
  assert(/denied/.test(await Tools.run(ctrl, 'get_item', { player: 'Hacker', item: 'diamond' }, { requester: 'Hacker', owner: false })), 'non-owner get_item denied')
  assert(/denied/.test(await Tools.run(ctrl, 'tp_player', { player: 'Victim', x: 0, y: 0, z: 0 }, { requester: 'Hacker', owner: false })), 'non-owner cannot tp others')
  // mining: tunnel to a buried coal ore
  for (let x = -26; x <= -14; x++) for (let z = -26; z <= -14; z++) for (let y = 48; y <= 62; y++) W.setBlockStateId(new Vec3(x, y, z), st('stone'))
  W.setBlockStateId(new Vec3(-20, 58, -20), st('coal_ore'))
  give('stone_pickaxe', 1)
    const res = await ctrl.miner.mine('coal', 1, { aborted: false })
  assert(res.dug === 1, 'mined buried coal ' + JSON.stringify(res))
  clearInterval(bot.tickTimer); ctrl.shutdown()
  console.log('packets sent:', [...new Set(sent)].join(', '))
  process.exit(process.exitCode || 0)
})().catch(e => { console.error(e); process.exit(1) })
