// Tools the AI agent can call. Permissions are enforced HERE in code (never by trusting the model):
// the OWNER (RedshotOG) may do anything, everyone else only gets helpful, harmless things.
const { Vec3 } = require('vec3')
const Miner = require('./miner')
const Skills = require('./skills')
const More = require('./more')

let _bot = null
const clean = (s) => String(s || '').replace(/[^\w .-]/g, '').trim().slice(0, 32)
const q = (name) => '"' + clean(name) + '"'
const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d }

const DEFS = [
  ['say', 'Send a chat message in game (normal player chat). Use for every spoken reply. Keep it short, natural.', { message: 'string' }, ['message']],
  ['status', 'Get your own state: health, hunger, position, inventory, nearby players and mobs, current task, online players.', {}, []],
  ['come_to', 'Walk to a player (stop next to them).', { player: 'string' }, ['player']],
  ['follow', 'Keep following a player until told to stop.', { player: 'string' }, ['player']],
  ['stop', 'Stop whatever you are doing now.', {}, []],
  ['goto', 'Walk to coordinates.', { x: 'number', y: 'number', z: 'number' }, ['x', 'y', 'z']],
  ['mine', 'Mine/collect blocks like a real player (tunnels through stone to reach ores). block can be: coal, iron, gold, diamond, copper, redstone, lapis, emerald, wood/log, stone, dirt, sand, gravel or any exact block name like oak_log, deepslate. count = how many blocks to break.', { block: 'string', count: 'number' }, ['block']],
  ['look', 'LOOK AROUND like a real player: returns which way you face, the blocks in front of you (feet/head level, 1-4 blocks), below/above/left/right/behind, counts of nearby blocks, chests/beds/tables nearby. Call this BEFORE acting on "the block in front", "below me", "this tree" etc.', {}, []],
  ['mine_at', 'Break exact blocks. Either give x,y,z for one block, or direction (front|back|left|right|up|down) + count to dig a line, e.g. "mine 3 blocks down" = direction down, count 3; "break the sugarcane in front" = direction front, count 1. Also works for plants (sugarcane is reeds).', { x: 'number', y: 'number', z: 'number', direction: 'string', count: 'number' }, []],
  ['place_at', 'Place one block (item from inventory) at x,y,z, or in a direction relative to you (front|back|left|right|up|down).', { item: 'string', x: 'number', y: 'number', z: 'number', direction: 'string' }, ['item']],
  ['fill', 'Fill a box region with a block from inventory, e.g. refill a hole with dirt. Coordinates of two opposite corners (use look/status to get positions). Only replaces air/water/grass.', { item: 'string', x1: 'number', y1: 'number', z1: 'number', x2: 'number', y2: 'number', z2: 'number' }, ['item', 'x1', 'y1', 'z1', 'x2', 'y2', 'z2']],
  ['craft', 'Craft any item (gathers/crafts every ingredient, places a crafting table, smelts if needed). e.g. wooden_pickaxe, torch, bed, chest, furnace, iron_sword, bucket, shield, boat, bow, armor pieces.', { item: 'string', count: 'number' }, ['item']],
  ['smelt', 'Smelt/cook items in a furnace (places one if needed): raw_iron, sand, beef, porkchop, chicken, potato, cobblestone, logs->charcoal.', { item: 'string', count: 'number' }, ['item']],
  ['store', 'Put items into a chest (uses/places one near you). filter = regex of item names, empty = everything except tools/food/armor. Use for "samaan chest me rakh".', { filter: 'string' }, []],
  ['fetch', 'Take items out of the known/nearest chest.', { item: 'string', count: 'number' }, ['item']],
  ['container', 'Raw container control (anvil, grindstone, smithing, brewing stand, hopper, shulker, ender chest, chest, furnace...). action: open (x,y,z) | view | put (item,count,slot_type,slot) | take (slot,count,slot_type) | close.', { action: 'string', x: 'number', y: 'number', z: 'number', item: 'string', count: 'number', slot: 'number', slot_type: 'string' }, ['action']],
  ['equip_gear', 'Wear the best armor you have and hold the best weapon.', {}, []],
  ['farm', 'Farming. action: plant (seed optional, tills with hoe) | harvest (auto-replants) | collect_xp.', { action: 'string', seed: 'string' }, ['action']],
  ['animal', 'Animals. type: cow|sheep|pig|chicken|horse|wolf|cat|...  action: feed|breed|milk|shear|tame|ride|kill (kill=hunt for food, then picks drops).', { type: 'string', action: 'string', item: 'string' }, ['type', 'action']],
  ['fight', 'Fight. target = mob type (zombie, skeleton, creeper...) or empty for any hostile nearby; uses best sword/bow, strafes, eats and retreats if hurt, loots drops. Players are only attacked if the OWNER orders it.', { target: 'string', seconds: 'number' }, []],
  ['explore', 'Explore to find something and remember it: village, desert_pyramid, jungle_temple, ocean_monument, mineshaft, stronghold, ancient_city, trial_chambers, woodland_mansion, pillager_outpost, ruined_portal, nether_fortress, bastion, end_city, dungeon, spawner, diamond, ancient_debris, chest, or any block name. scan_only=true just scans loaded area.', { what: 'string', minutes: 'number', scan_only: 'boolean' }, ['what']],
  ['remember', 'Remember the current position (or given x,y,z) under a name (e.g. "farm", "iron cave").', { name: 'string', x: 'number', y: 'number', z: 'number' }, ['name']],
  ['recall', 'List remembered places and distance/direction (compass) from you; includes home and base.', {}, []],
  ['goto_place', 'Walk to a remembered place by name.', { name: 'string' }, ['name']],
  ['use', 'Interact like a player. what: block (x,y,z or direction: door/gate/trapdoor/lever/button/bell/lectern/bed/chest/anything) | item (hold+use in air: eat, ender_pearl, firework_rocket, bow with hold_ms) | item_on (use item on block x,y,z: bucket water/lava, flint_and_steel, bone_meal, hoe, boat, spawn_egg, minecart) | entity (type; item optional) | mount/dismount.', { what: 'string', item: 'string', x: 'number', y: 'number', z: 'number', direction: 'string', type: 'string', hold_ms: 'number' }, ['what']],
  ['shelter', 'Quickly wall yourself in (3x3x3 box) for night/danger.', {}, []],
  ['tower', 'Pillar straight up n blocks (jump-place), also good to escape holes.', { n: 'number' }, []],
  ['branch_mine', 'Strip/branch mine: go to level y (diamond ~ -58, iron 16) and dig a long tunnel.', { length: 'number', y: 'number' }, []],
  ['portal', 'Nether portal. action: build (needs 10 obsidian + flint&steel) | enter (walk into nearest portal).', { action: 'string' }, ['action']],
  ['jump_to', 'Sprint-jump (parkour) across a gap to x,y,z.', { x: 'number', y: 'number', z: 'number' }, ['x', 'y', 'z']],
  ['enchant', 'Enchant an item at an enchanting table (places one if you have it). level 1-3 (needs lapis + xp).', { item: 'string', level: 'number' }, ['item']],
  ['goal', 'Long-term goals. action: set (text) | list | done (text).', { action: 'string', text: 'string' }, ['action']],
  ['learn_skill', 'SELF-DEVELOPMENT (owner only): when asked for something you have no tool for, WRITE a new reusable skill. code = body of an async JS function with (api, args). api.tool(name,args) calls ANY of your tools and waits for it; api.sleep(ms); api.info(); api.say(t); api.blockAt(x,y,z); api.findBlocks(name,radius); api.entities(); api.pos(); api.log(t). Use await, loops must be bounded. No require/fetch/process. Then call run_skill.', { name: 'string', description: 'string', code: 'string' }, ['name', 'code']],
  ['run_skill', 'Run a skill you learned earlier (see skills list in status).', { name: 'string', args: 'object' }, ['name']],
  ['quest', 'Autonomous player progression driven by what you know of the world: goal auto (wood->stone->coal->iron->iron gear->diamonds), iron, or diamonds (dive deep, mine diamonds you can see through walls, craft diamond gear, give the rest to the owner, stair out). count = diamonds wanted.', { goal: 'string', count: 'number' }, []],
  ['oracle', 'Ask your world knowledge (sees ALL loaded chunks through walls, ~190 blocks): where is block/ore? name e.g. diamond_ore, iron_ore, chest, lava, spawner. Returns nearest coordinates + depth.', { block: 'string' }, ['block']],
  ['rejoin', 'Disconnect and rejoin the server (fresh connection, keeps inventory). Owner only.', {}, []],
  ['find_block', 'Search loaded world around you for a block type and report nearest coordinates (no moving).', { block: 'string' }, ['block']],
  ['collect_drops', 'Pick up dropped items lying around.', {}, []],
  ['give_item', 'Walk to a player and drop items from your inventory for them. item can be "all".', { player: 'string', item: 'string', count: 'number' }, ['player', 'item']],
  ['drop_item', 'Drop items from your inventory right where you stand.', { item: 'string', count: 'number' }, ['item']],
  ['equip', 'Hold an item from inventory in your hand.', { item: 'string' }, ['item']],
  ['eat', 'Eat food from your inventory.', {}, []],
  ['attack_mobs', 'Fight hostile mobs near you (default) so you can protect yourself/others.', {}, []],
  ['build', 'Build a structure using blocks from inventory (gathers materials if needed). structure: house|tower|wall|floor|pyramid|pillar|bridge', { structure: 'string', width: 'number', length: 'number', height: 'number', material: 'string' }, ['structure']],
  ['dance', 'Do a fun emote with your body: crouch/stand repeatedly, jump, spin, look around. style: crouch | jump | spin | mix. seconds = duration.', { style: 'string', seconds: 'number' }, []],
  ['look_at', 'Turn to look at a player.', { player: 'string' }, ['player']],
  ['sleep', 'Go to your bed and sleep (works at night).', {}, []],
  ['sethome', 'Remember current position as home.', {}, []],
  ['go_home', 'Walk to saved home.', {}, []],
  ['rescue_player', 'Rescue a player who is stuck/trapped/lost/in danger: teleports them to a safe surface spot (needs OP). Non-owners can only rescue themselves.', { player: 'string' }, ['player']],
  ['tp_player', 'Teleport a player to another player or to coordinates (needs OP). Non-owners may only teleport THEMSELVES (to a player or to you).', { player: 'string', to_player: 'string', x: 'number', y: 'number', z: 'number' }, ['player']],
  ['heal_player', 'Heal + feed a player with effects (needs OP). Non-owners only for themselves.', { player: 'string' }, ['player']],
  ['get_item', 'OWNER ONLY. Give an item to a player with /give (OP).', { player: 'string', item: 'string', count: 'number' }, ['player', 'item']],
  ['command', 'OWNER ONLY. Run any server command (OP), e.g. "time set day", "gamemode creative RedshotOG", "weather clear". Write it without the slash.', { command: 'string' }, ['command']]
]

function defs () {
  return DEFS.map(([name, description, props, required]) => ({
    type: 'function',
    function: {
      name,
      description,
      parameters: { type: 'object', properties: Object.fromEntries(Object.entries(props).map(([k, t]) => [k, { type: t }])), required }
    }
  }))
}

async function run (c, name, args, ctx) {
  const b = c.bot
  for (const k of ['player', 'to_player']) if (args && args[k]) args[k] = b.resolveName(args[k]) || args[k]
  const isOwner = ctx.owner
  const me = ctx.requester
  const only = (p) => isOwner || !p || clean(p).toLowerCase() === String(me).toLowerCase()
  switch (name) {
    case 'say': { const m = String(args.message || '').slice(0, 250); if (m) b.chat(m); return 'sent' }
    case 'status': return JSON.stringify(c.state())
    case 'stop': c.stopTask(); return 'stopped'
    case 'come_to': {
      const who = args.player || me
      const loc = b.locate(who)
      if (!loc) return 'cannot find that player anywhere (not online or no locator position)'
      c.startTask('come ' + loc.username, async (signal) => {
        const ok = await More.travel(c, signal, () => { const l = b.locate(who); return l && l.pos }, { stop: 2.5 })
        c.report(ok ? `reached ${loc.username}` : `could not get to ${loc.username} (tried hop-by-hop)`)
      })
      return `walking to ${loc.username} (${Math.round(loc.pos.distanceTo(b.pos))} blocks away${loc.visible ? '' : ', tracking via locator bar'})`
    }
    case 'follow': {
      const pn = args.player || me
      c.startTask('follow ' + pn, async (signal) => {
        while (!signal.aborted) {
          let p = b.findPlayer(pn)
          if (!p) { const l = b.locate(pn); if (l && l.pos.distanceTo(b.pos) > 6) { await More.travel(c, signal, () => { const q = b.locate(pn); return q && q.pos }, { stop: 4, timeoutMs: 60000 }); continue } await b.waitTicks(20); continue }
          if (p.pos.distanceTo(b.pos) > 3) await b.goto(p.pos, 2.5, { signal, timeoutMs: 8000 })
          else { b.lookAt(p.pos.offset(0, 1.6, 0)); await b.waitTicks(10) }
        }
      })
      return 'following ' + pn
    }
    case 'goto': {
      const t = new Vec3(num(args.x, NaN), num(args.y, NaN), num(args.z, NaN))
      if ([t.x, t.y, t.z].some(Number.isNaN)) return 'bad coordinates'
      c.startTask('goto ' + t, async (signal) => {
        const ok = await More.travel(c, signal, t, { stop: 1.8, timeoutMs: 600000 })
        c.report(ok ? 'arrived at ' + t : 'could not reach ' + t)
      })
      return 'walking'
    }
    case 'mine': {
      const count = Math.max(1, Math.min(num(args.count, 8), isOwner ? 256 : 64))
      const block = String(args.block || 'stone')
      c.startTask('mine ' + block, async (signal) => {
        let res = await c.miner.mine(block, count, signal)
        if (res.noTool && !signal.aborted) {
          const got = await c.ensureTool(res.noTool, signal)
          if (got) res = await c.miner.mine(block, count - res.dug, signal)
        }
        const left = res.noTool ? `need a better pickaxe for ${res.noTool}` : ''
        c.report(`mining ${block} finished: broke ${res.dug}/${count}. ${left} inventory: ${JSON.stringify(b.inventorySummary())}`)
      })
      return `started mining ${block} x${count}`
    }
    case 'look': return Skills.look(b)
    case 'mine_at': {
      c.startTask('mine_at', async (signal) => {
        const r = await Skills.mineAt(b, args, signal)
        await c.miner.pickup(signal, 6)
        c.report(`mine_at finished: broke ${JSON.stringify(r.dug)} result=${r.last}. inventory: ${JSON.stringify(b.inventorySummary())}`)
      })
      return 'started breaking blocks'
    }
    case 'place_at': {
      c.startTask('place_at', async (signal) => {
        const r = await Skills.placeAt(b, args, signal)
        c.report(`place_at ${args.item} result=${r}`)
      })
      return 'started placing'
    }
    case 'fill': {
      c.startTask('fill', async (signal) => {
        const r = await Skills.fill(b, args, signal)
        c.report(`fill finished: placed ${r.placed} ${args.item}${r.error ? ' (' + r.error + ')' : ''}`)
      })
      return 'started filling'
    }
    case 'craft': {
      c.startTask('craft ' + args.item, async (signal) => {
        const r = await More.makeItem(c, String(args.item), Math.max(1, Math.min(num(args.count, 1), 64)), signal)
        c.report(`craft ${args.item}: ${r.ok ? 'done' : 'failed - ' + r.reason}. inventory: ${JSON.stringify(b.inventorySummary())}`)
      })
      return 'crafting started'
    }
    case 'smelt': c.startTask('smelt', async (signal) => { const r = await More.smeltItems(c, String(args.item), num(args.count, 1), signal); c.report(`smelt ${args.item}: ${r.ok ? 'got ' + r.got : 'failed - ' + r.reason}`) }); return 'smelting started'
    case 'store': c.startTask('store', async (signal) => { const r = await More.storeItems(c, signal, args.filter); c.report(`store: ${r.ok ? 'moved ' + r.moved + ' items' : 'failed - ' + r.reason}`) }); return 'storing started'
    case 'fetch': c.startTask('fetch', async (signal) => { const r = await More.fetchFromChest(c, String(args.item), num(args.count, 64), signal); c.report(`fetch ${args.item}: ${r.ok ? 'got ' + r.got : 'failed - ' + r.reason}`) }); return 'fetching started'
    case 'container': {
      const a = String(args.action || '')
      if (a === 'open') { const o = await b.cont.openBlock(new Vec3(num(args.x, 0), num(args.y, 0), num(args.z, 0)).floored(), { aborted: false }); return o ? JSON.stringify(b.cont.view()) : 'could not open' }
      if (a === 'view') return JSON.stringify(b.cont.view())
      if (a === 'close') { await b.cont.close(); return 'closed' }
      if (a === 'put') { const n = await b.cont.put(String(args.item) === 'all' ? 'all' : (x => x === args.item), num(args.count, 64), args.slot_type || 'container', args.slot === undefined ? null : num(args.slot, 0)); return 'moved ' + n }
      if (a === 'take') { const n = await b.cont.take(num(args.slot, 0), num(args.count, 64), args.slot_type || 'container'); return 'took ' + n }
      return 'unknown action'
    }
    case 'equip_gear': { const n = await b.cont.equipBestArmor(); await b.cont.equipBestWeapon(); return `armor pieces equipped: ${n}` }
    case 'farm': {
      const a = String(args.action || '')
      c.startTask('farm ' + a, async (signal) => {
        if (a === 'plant') { const r = await More.plant(c, signal, args.seed); c.report(`plant: ${r.ok ? 'planted ' + r.planted : 'failed - ' + r.reason}`) }
        else if (a === 'harvest') { const n = await More.harvest(c, signal); c.report(`harvested ${n} crops. inventory: ${JSON.stringify(b.inventorySummary())}`) }
        else if (a === 'collect_xp') { for (const m of [...b.mobs.values()].filter(m => m.type === 'xp_orb').slice(0, 15)) { if (signal.aborted) break; await b.goto(m.pos, 0.8, { signal, timeoutMs: 6000 }) } c.report('collected xp orbs') }
      })
      return 'farm task started'
    }
    case 'animal': c.startTask('animal', async (signal) => { const r = await More.animal(c, signal, String(args.type), String(args.action), args.item); c.report(`animal ${args.action} ${args.type}: ${r.ok ? 'ok' : 'failed - ' + r.reason}`) }); return 'animal task started'
    case 'fight': {
      const t = args.target ? String(args.target) : ''
      const isPlayer = t && !!b.findPlayer(t)
      if (isPlayer && !isOwner) return 'denied: only papa can order fights with players'
      c.startTask('fight', async (signal) => { const r = await More.fight(c, signal, t, Math.min(num(args.seconds, 30), 120), isPlayer && isOwner); c.report(`fight finished: ${JSON.stringify(r)}`) })
      return 'fighting'
    }
    case 'explore': {
      if (args.scan_only) { const h = More.scan(c, String(args.what)); if (h[0]) More.remember(c, String(args.what), h[0]); return h.length ? JSON.stringify(h.slice(0, 3).map(p => `${p.x},${p.y},${p.z}`)) : 'none in loaded area' }
      c.startTask('explore ' + args.what, async (signal) => { const r = await More.exploreFor(c, signal, String(args.what), Math.min(num(args.minutes, 6), 15)); c.report(`explore ${args.what}: ${r.ok ? 'found at ' + r.at : r.reason}`) })
      return 'exploring'
    }
    case 'remember': { const p = args.x !== undefined ? new Vec3(num(args.x, 0), num(args.y, 64), num(args.z, 0)) : b.pos; More.remember(c, String(args.name), p); return 'remembered ' + args.name }
    case 'recall': return JSON.stringify(More.compass(c))
    case 'goto_place': { const pl = (c.saved.places || {})[String(args.name).toLowerCase()] || (String(args.name).toLowerCase() === 'home' ? c.saved.home : null); if (!pl) return 'unknown place'; c.startTask('goto ' + args.name, async (signal) => { await b.goto(new Vec3(pl.x, pl.y, pl.z), 2, { signal, timeoutMs: 180000 }) }); return 'walking' }
    case 'use': {
      const w = String(args.what)
      const pos = () => args.x !== undefined ? new Vec3(num(args.x, 0), num(args.y, 0), num(args.z, 0)).floored() : b.pos.floored().plus(Skills.dirVec(b, args.direction || 'front') || Skills.facing(b))
      if (w === 'block') { const p = pos(); if (!b.canReach(p, 4.5)) await b.goto(p, 3, { timeoutMs: 15000 }); await b.useBlock(p); await b.waitTicks(4); const blk = b.world.getBlock(p); return `used ${blk && blk.name} at ${p}; container open: ${JSON.stringify(b.cont.view())}` }
      if (w === 'item') { const ok = await b.useItem(args.item, num(args.hold_ms, 0)); return ok ? 'used ' + args.item : 'dont have ' + args.item }
      if (w === 'item_on') { const p = pos(); const ok = await b.useItemOn(p, args.item); await b.waitTicks(4); return ok ? `used ${args.item} on ${b.world.getBlock(p) && b.world.getBlock(p).name} at ${p}` : 'dont have ' + args.item }
      if (w === 'entity' || w === 'mount') { const l = More.nearestMob(b, String(args.type || 'boat'), 12); if (!l[0]) return 'no such entity nearby'; await b.goto(l[0].pos, 2, { timeoutMs: 8000 }); await b.interactEntity(l[0], args.item); return 'interacted with ' + l[0].type }
      if (w === 'dismount') { b.client.queue('interact', { action_id: 'leave_vehicle', target_entity_id: b.runtimeId, has_position: false }); return 'dismount sent' }
      return 'unknown use'
    }
    case 'shelter': c.startTask('shelter', async (signal) => { const r = await More.shelter(c, signal); c.report(`shelter: ${JSON.stringify(r)}`) }); return 'building shelter'
    case 'tower': c.startTask('tower', async (signal) => { const r = await More.tower(c, signal, Math.min(num(args.n, 5), 40)); c.report(`tower: ${JSON.stringify(r)}`) }); return 'towering up'
    case 'branch_mine': c.startTask('branch_mine', async (signal) => { const r = await More.branchMine(c, signal, Math.min(num(args.length, 24), 128), args.y === undefined ? null : num(args.y, 0)); c.report(`branch_mine: ${JSON.stringify(r)} inventory: ${JSON.stringify(b.inventorySummary())}`) }); return 'mining tunnel'
    case 'portal': c.startTask('portal', async (signal) => { const r = args.action === 'enter' ? await More.enterPortal(c, signal) : await More.buildPortal(c, signal); c.report(`portal ${args.action}: ${JSON.stringify(r)}`) }); return 'portal task'
    case 'jump_to': c.startTask('jump_to', async (signal) => { const ok = await More.jumpTo(c, signal, num(args.x, 0), num(args.y, 64), num(args.z, 0)); c.report('jump ' + (ok ? 'landed' : 'missed')) }); return 'jumping'
    case 'enchant': c.startTask('enchant', async (signal) => { const r = await More.enchant(c, signal, String(args.item), num(args.level, 1)); c.report(`enchant: ${JSON.stringify(r)}`) }); return 'enchanting'
    case 'goal': {
      c.saved.goals = c.saved.goals || []
      if (args.action === 'set' && args.text) { c.saved.goals.push(String(args.text).slice(0, 120)); c.save && c.save(); return 'goal added' }
      if (args.action === 'done') { c.saved.goals = c.saved.goals.filter(g => !g.toLowerCase().includes(String(args.text || '').toLowerCase())); c.save && c.save(); return 'goal done' }
      return JSON.stringify(c.saved.goals)
    }
    case 'learn_skill': { if (!isOwner) return 'denied: only papa can teach new skills'; const r = c.selfdev.learn(args.name, args.description, args.code); return r.ok ? `skill ${r.name} saved. now call run_skill` : 'rejected: ' + r.reason }
    case 'run_skill': {
      const sk = c.selfdev.skills.get(String(args.name).toLowerCase())
      if (!sk) return 'unknown skill; known: ' + c.selfdev.list().join(' | ')
      c.selfdev.run(sk.name, args.args || {}, ctx).then(r => c.report(`skill ${sk.name}: ${r.ok ? 'finished ' + (r.result || '') : 'failed - ' + r.reason}`))
      return 'skill started'
    }
    case 'quest': {
      if (!isOwner) return 'denied: owner only'
      const Q = require('./quest'); const g = String(args.goal || 'auto').toLowerCase()
      c.startTask('quest ' + g, async (signal) => {
        let r
        if (/diamond/.test(g)) { r = await Q.auto(c, signal); if (r.ok || r.stage === 'diamonds') r = await Q.diamondRun(c, signal, { count: num(args.count, 29) }) }
        else if (/iron/.test(g)) { const st = Q.STAGES.filter(x => /iron|coal|tools/.test(x.name)); r = { ok: true }; for (const x of st) { if (x.done(b)) continue; const rr = await x.run(c, signal); if (!rr.ok) { r = rr; break } } }
        else r = await Q.auto(c, signal)
        c.report('quest ' + g + ': ' + JSON.stringify(r))
      })
      return 'quest started: ' + g
    }
    case 'oracle': {
      c.oracle.refresh(80)
      const re = new RegExp(String(args.block || 'diamond_ore').replace(/[^a-z_|*]/gi, '').replace(/\*/g, '.*'))
      const r = c.oracle.find(re, b.pos, { count: 8, maxDist: 250 })
      if (!r.length) return 'nothing known matching ' + args.block + '. Known: ' + JSON.stringify(c.oracle.summary(b.pos))
      return r.map(x => `${x.n} at ${x.p.x},${x.p.y},${x.p.z} (${Math.round(x.d)}m)`).join('; ')
    }
    case 'rejoin': if (!isOwner) return 'denied: owner only'; setTimeout(() => b.rejoin(), 800); return 'rejoining in a moment'
    case 'find_block': {
      const re = Miner.matcher(args.block)
      const f = b.world.findBlocks(b.pos, n => re.test(n), 48, 3)
      return f.length ? 'nearest: ' + f.map(p => `${p.x},${p.y},${p.z} (${Math.round(p.distanceTo(b.pos))}m)`).join(' | ') : 'none loaded within 48 blocks'
    }
    case 'collect_drops':
      c.startTask('collect', async (signal) => { await c.miner.pickup(signal, 25); c.report('collected nearby drops') })
      return 'collecting'
    case 'give_item': {
      const p = b.findPlayer(args.player || me)
      const item = String(args.item || 'all').toLowerCase().replace('minecraft:', '').replace(/\s+/g, '_')
      if (!isOwner && p && p.username.toLowerCase() !== String(me).toLowerCase()) return 'you may only give items to the person who asked'
      c.startTask('give ' + (args.player || me), async (signal) => {
        if (p) { await b.goto(p.pos, 2, { signal, timeoutMs: 60000 }); b.lookAt(p.pos.offset(0, 1.6, 0)) }
        let ok = true
        if (item === 'all') { for (let i = 0; i < 36; i++) if (b.inventory[i]) { await b.dropItem(n => n === b.itemName(b.inventory[i]), 64); await b.waitTicks(3) } }
        else ok = await b.dropItem(n => n === item || n.includes(item), num(args.count, 64))
        c.report(ok ? `dropped ${item} for ${args.player || me}` : `I have no ${item}`)
      })
      return 'giving'
    }
    case 'drop_item': {
      const item = String(args.item || '').toLowerCase().replace(/\s+/g, '_')
      const ok = await b.dropItem(n => n === item || n.includes(item), num(args.count, 64))
      return ok ? 'dropped' : 'do not have ' + item
    }
    case 'equip': { const s = await b.equip(n => n.includes(String(args.item || '').toLowerCase().replace(/\s+/g, '_'))); return s >= 0 ? 'equipped' : 'not in inventory' }
    case 'eat': return (await b.eat()) ? 'ate something' : 'no food in inventory'
    case 'attack_mobs': c.fightNow = Date.now() + 15000; return 'fighting nearby hostiles for 15s'
    case 'build': {
      const w = Math.min(num(args.width, 7), isOwner ? 40 : 15); const l = Math.min(num(args.length, 7), isOwner ? 40 : 15); const h = Math.min(num(args.height, 4), isOwner ? 40 : 12)
      await c.execute({ type: 'build', structure: args.structure, width: w, length: l, height: h, material: args.material }, me)
      return 'build started'
    }
    case 'dance': {
      const secs = Math.max(2, Math.min(num(args.seconds, 8), 40)); const style = String(args.style || 'mix')
      c.startTask('dance', async (signal) => {
        const end = Date.now() + secs * 1000; let i = 0
        while (!signal.aborted && Date.now() < end) {
          i++
          if (style === 'crouch' || style === 'mix') { b.controls.sneak = !b.controls.sneak }
          if (style === 'spin' || style === 'mix') b.yaw = (b.yaw + 50) % 360
          if ((style === 'jump' || (style === 'mix' && i % 6 === 0)) && b.physics.onGround) { b.controls.jump = true; await b.waitTicks(2); b.controls.jump = false }
          await b.waitTicks(style === 'crouch' ? 4 : 5)
        }
        b.controls.sneak = false; b.controls.jump = false
        c.report('finished dancing')
      })
      return 'dancing for ' + secs + 's'
    }
    case 'look_at': { const p = b.findPlayer(args.player || me); if (!p) return 'player not nearby'; b.lookAt(p.pos.offset(0, 1.6, 0)); return 'looking at ' + p.username }
    case 'sleep': c.life.sleepNow(); return 'going to sleep in a bed if one is known'
    case 'sethome': await c.execute({ type: 'sethome' }, me); return 'home set'
    case 'go_home': await c.execute({ type: 'home' }, me); return 'going home'
    case 'rescue_player': {
      const pn = clean(args.player || me)
      if (!only(pn)) return 'denied: you can only rescue yourself'
      const p = b.findPlayer(pn)
      let cmd
      if (p) {
        const g = b.world.groundY(Math.floor(p.pos.x), Math.floor(p.pos.z), b.world.maxY - 1)
        cmd = g !== null ? `tp ${q(pn)} ${Math.floor(p.pos.x)} ${g + 2} ${Math.floor(p.pos.z)}` : `tp ${q(pn)} ${Math.floor(b.pos.x)} ${Math.floor(b.pos.y) + 1} ${Math.floor(b.pos.z)}`
      } else cmd = `tp ${q(pn)} ${q('Redmin')}`.replace('"Redmin"', q(b.cfg.username))
      const r = await b.command(cmd)
      await b.command(`effect ${q(pn)} resistance 15 4 true`)
      return r.success ? 'rescued: ' + r.text : 'failed: ' + r.text
    }
    case 'tp_player': {
      const pn = clean(args.player || me)
      if (!only(pn)) return 'denied: you can only teleport yourself'
      let cmd
      if (args.to_player) cmd = `tp ${q(pn)} ${q(args.to_player)}`
      else if (args.x !== undefined && args.z !== undefined) {
        if (!isOwner) return 'denied: only the owner can teleport to coordinates'
        cmd = `tp ${q(pn)} ${num(args.x, 0)} ${num(args.y, 100)} ${num(args.z, 0)}`
      } else cmd = `tp ${q(pn)} ${q(b.cfg.username)}`
      const r = await b.command(cmd)
      return r.success ? 'teleported' : 'failed: ' + r.text
    }
    case 'heal_player': {
      const pn = clean(args.player || me)
      if (!only(pn)) return 'denied'
      await b.command(`effect ${q(pn)} instant_health 1 3 true`)
      await b.command(`effect ${q(pn)} saturation 5 5 true`)
      const r = await b.command(`effect ${q(pn)} regeneration 20 2 true`)
      return r.success ? 'healed' : 'failed: ' + r.text
    }
    case 'get_item': {
      if (!isOwner) return 'denied: owner only'
      const r = await b.command(`give ${q(args.player || me)} ${clean(args.item).replace(/\s+/g, '_')} ${Math.min(num(args.count, 1), 2304)}`)
      return r.success ? 'given' : 'failed: ' + r.text
    }
    case 'command': {
      if (!isOwner) return 'denied: owner only'
      const cmd = String(args.command || '').replace(/^\//, '').slice(0, 200)
      if (!cmd || /[\n\r]/.test(cmd)) return 'bad command'
      const r = await b.command(cmd, 8000)
      return (r.success ? 'ok: ' : 'failed: ') + r.text
    }
    default: return 'unknown tool'
  }
}

module.exports = { defs, run }
