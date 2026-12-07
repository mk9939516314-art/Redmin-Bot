// Tools the AI agent can call. Permissions are enforced HERE in code (never by trusting the model):
// the OWNER (RedshotOG) may do anything, everyone else only gets helpful, harmless things.
const { Vec3 } = require('vec3')
const Miner = require('./miner')
const Skills = require('./skills')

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
      const p = b.findPlayer(args.player || me)
      if (!p) return 'player not visible nearby (ask for coordinates, or use tp_player)'
      c.startTask('come ' + p.username, async (signal) => {
        const ok = await b.goto(p.pos, 2, { signal, timeoutMs: 120000 })
        c.report(ok ? `reached ${p.username}` : `could not find a path to ${p.username}`)
      })
      return 'walking to ' + p.username
    }
    case 'follow': {
      const pn = args.player || me
      c.startTask('follow ' + pn, async (signal) => {
        while (!signal.aborted) {
          const p = b.findPlayer(pn)
          if (!p) { await b.waitTicks(20); continue }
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
        const ok = await b.goto(t, 1.5, { signal, timeoutMs: 180000 })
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
