// Redmin core: a real Bedrock player client. No commands, no OP — it moves, mines and
// places blocks through normal player packets, exactly like a phone/PC player.
const EventEmitter = require('events')
const { Vec3 } = require('vec3')
require('./raknet-shim')
const bedrock = require('bedrock-protocol')
const World = require('./world')
const Physics = require('./physics')
const Pathfinder = require('./pathfinder')
const log = require('./log')
const PLAYER_BUILT = /(planks|_slab|_stairs|fence|_door|trapdoor|glass|pane|wool|carpet|concrete|terracotta|brick|chest|barrel|bed$|furnace|smoker|crafting_table|table|bookshelf|lantern|torch|sign|banner|painting|frame|lectern|bell|anvil|hopper|dropper|dispenser|piston|lever|button|pressure_plate|rail|ladder|scaffolding|sea_lantern|glowstone|quartz_block|purpur|prismarine|polished|smooth_|cut_|chiseled|stripped_|copper_block|iron_block|gold_block|diamond_block|emerald_block|netherite_block|obsidian)/
const Containers = require('./containers')

const EYE = 1.62
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
// face index: 0 down,1 up,2 north(-z),3 south(+z),4 west(-x),5 east(+x)
const FACES = [
  { v: new Vec3(0, -1, 0), f: 0 }, { v: new Vec3(0, 1, 0), f: 1 },
  { v: new Vec3(0, 0, -1), f: 2 }, { v: new Vec3(0, 0, 1), f: 3 },
  { v: new Vec3(-1, 0, 0), f: 4 }, { v: new Vec3(1, 0, 0), f: 5 }
]
const AIR_ITEM = { network_id: 0 }

class Bot extends EventEmitter {
  constructor (cfg) {
    super()
    this.cfg = cfg
    this.version = cfg.version
    this.registry = require('prismarine-registry')('bedrock_' + cfg.version)
    this.world = new World(this.registry)
    this.physics = new Physics(this.world)
    this.pathfinder = new Pathfinder(this.world)
    this.reset()
  }

  reset () {
    this.pos = null // feet
    this.yaw = 0; this.pitch = 0
    this.runtimeId = 0n
    this.tickCount = 0n
    this.spawned = false
    this.dead = false
    this.health = 20
    this.players = new Map() // runtimeId(string) -> {username, pos}
    this.playerList = new Map() // uuid -> username
    this.locator = new Map() // waypoint uuid -> {pos}
    this.items = new Map() // dropped item entities
    this.inventory = new Array(36).fill(null)
    this.selectedSlot = 0
    this.armor = [null, null, null, null]
    this.cont = new Containers(this)
    this.controls = { forward: false, jump: false, sprint: false }
    this.pendingBlockActions = []
    this.requestId = -1
    this.gamemode = 'survival'
    this.dimension = 0
    this.hashes = false
    this.lastCorrection = 0
    this.posKnown = false
    this.subReady = new Set()
    this.foods = 20
    this.mobs = new Map()
    this.cmdWaiters = []
  }

  // ───────────────────────── connection ─────────────────────────
  async connect () {
    const c = this.cfg
    // RakNet needs a numeric IP, so resolve the hostname first
    let host = c.host
    try { host = (await require('dns').promises.lookup(c.host, { family: 4 })).address } catch (e) { log.warn('DNS lookup failed for', c.host, e.message) }
    log.info(`Connecting to ${c.host} (${host}):${c.port} as ${c.username} (v${c.version})`)
    this.client = bedrock.createClient({
      host,
      port: c.port,
      username: c.username,
      offline: c.offline,
      version: c.version,
      profilesFolder: c.authFolder,
      raknetBackend: c.raknetBackend,
      skipPing: true,
      viewDistance: 6,
      conLog: (...a) => log.debug(...a),
      onMsaCode: (data) => {
        log.warn('════════════════════════════════════════════════════')
        log.warn(` BOT LOGIN: open ${data.verification_uri} and enter code: ${data.user_code}`)
        log.warn(' (Bot ke Microsoft/Xbox account se login karo — sirf pehli baar)')
        log.warn('════════════════════════════════════════════════════')
        this.emit('msa_code', data)
      }
    })
    const cl = this.client
    cl.on('start_game', p => { this.onStartGame(p); try { cl.write('request_chunk_radius', { chunk_radius: 8, max_radius: 8 }) } catch (e) { log.warn('chunk radius req failed: ' + e.message) } })
    this._sent = []; this._recv = []
    const q0 = cl.queue.bind(cl); const w0 = cl.write.bind(cl)
    cl.queue = (n, p) => { this._sent.push(n); if (this._sent.length > 14) this._sent.shift(); return q0(n, p) }
    cl.write = (n, p) => { this._sent.push('w:' + n); if (this._sent.length > 14) this._sent.shift(); return w0(n, p) }
    cl.on('packet', pk => { this._recv.push(pk && pk.data && pk.data.name); if (this._recv.length > 10) this._recv.shift() })
    this.cont.attach(cl)
    // locator bar: server tells us where every player is, however far away
    cl.on('locator_bar', p => {
      for (const w of p.waypoints || []) {
        const key = String(w.group_handle)
        if (w.action === 'remove') { this.locator.delete(key); continue }
        const wp = w.waypoint || {}
        const wpos = wp.world_position && wp.world_position.position
        const prev = this.locator.get(key) || {}
        this.locator.set(key, { uuid: key, pos: wpos ? new Vec3(wpos.x, wpos.y, wpos.z) : prev.pos, dim: wp.world_position ? wp.world_position.dimension_id : prev.dim, actor: wp.actor_unique_id ?? prev.actor, at: Date.now() })
      }
      if (!this._locLog) { this._locLog = 1; log.info('[locator] first packet: ' + JSON.stringify(p, (k, v) => typeof v === 'bigint' ? String(v) : v).slice(0, 500)) }
    })
    cl.on('inventory_content', p => { if (p.window_id === 'armor') (p.input || []).forEach((it, i) => { if (i < 4) this.armor[i] = it && it.network_id ? it : null }) })
    cl.on('item_registry', p => this.onItemRegistry(p))
    cl.on('spawn', () => this.onSpawn())
    cl.on('level_chunk', p => this.onLevelChunk(p).catch(e => log.debug('chunk err', e.message)))
    cl.on('subchunk', p => this.onSubChunk(p).catch(e => log.debug('subchunk err', e.message)))
    cl.on('update_block', p => { if (p.layer === 0) this.world.setBlockByRuntimeId(new Vec3(p.position.x, p.position.y, p.position.z), p.block_runtime_id) })
    cl.on('move_player', p => this.onMovePlayer(p))
    cl.on('correct_player_move_prediction', p => {
      if (p.prediction_type !== 'player') return
      this.pos = new Vec3(p.position.x, p.position.y - EYE, p.position.z)
      this.posKnown = true
      this.physics.vel.set(p.delta.x, p.delta.y, p.delta.z)
      this.lastCorrection = Date.now()
    })
    cl.on('add_player', p => {
      this.players.set(String(p.runtime_id), { username: String(p.username).replace(/§./g, ''), pos: new Vec3(p.position.x, p.position.y - EYE, p.position.z), runtimeId: p.runtime_id, uniqueId: String(p.unique_id) })
    })
    cl.on('add_entity', p => {
      this.mobs.set(String(p.runtime_id), { type: String(p.entity_type).replace('minecraft:', ''), pos: new Vec3(p.position.x, p.position.y, p.position.z), runtimeId: p.runtime_id, uniqueId: String(p.unique_id) })
    })
    cl.on('move_entity', p => {
      const e = this.mobs.get(String(p.runtime_entity_id)) || this.players.get(String(p.runtime_entity_id)) || this.itemByRuntime(p.runtime_entity_id)
      if (e) e.pos = new Vec3(p.position.x, p.position.y - (e.username ? EYE : 0), p.position.z)
    })
    cl.on('network_chunk_publisher_update', p => {
      this.serverPos = p.coordinates
      if (Date.now() - (this._pubLog || 0) > 3000) { this._pubLog = Date.now(); const c = p.coordinates; log.info(`[sync] server thinks we are at (${c.x}, ${c.y}, ${c.z}); we think ${this.pos && this.pos.floored()} (${this.pos ? Math.round(Math.hypot(c.x - this.pos.x, c.z - this.pos.z)) : '?'} blocks apart)`) }
    })
    cl.on('set_time', p => { this.dayTime = Number(p.time) })
    cl.on('set_health', p => { this.health = p.health })
    cl.on('update_attributes', p => {
      if (BigInt(p.runtime_entity_id) !== BigInt(this.runtimeId)) return
      for (const a of p.attributes || []) {
        if (a.name === 'minecraft:health') this.health = a.current
        else if (a.name === 'minecraft:player.hunger') this.foods = a.current
      }
    })
    cl.on('command_output', p => {
      const lines = (p.output || []).map(o => (o.message_id || '') + ' ' + (o.parameters || []).join(' ')).join(' | ')
      const w = this.cmdWaiters.shift()
      if (w) w({ success: (p.success_count || 0) > 0, text: lines })
    })
    cl.on('move_entity_delta', p => {
      const pl = this.players.get(String(p.runtime_entity_id))
      const mob = pl ? null : this.mobs.get(String(p.runtime_entity_id))
      const itm = (pl || mob) ? null : this.itemByRuntime(p.runtime_entity_id)
      if (!pl && !mob && !itm) return
      const t = pl || mob || itm
      if (p.x !== undefined) t.pos.x = p.x
      if (p.y !== undefined) t.pos.y = p.y - (pl ? EYE : 0)
      if (itm) itm.pos.y = p.y !== undefined ? p.y : itm.pos.y
      if (p.z !== undefined) t.pos.z = p.z
    })
    cl.on('remove_entity', p => {
      const uid = String(p.entity_id_self)
      for (const m of [this.players, this.mobs]) for (const [k, v] of m) if (v.uniqueId === uid) m.delete(k)
      this.items.delete(uid)
    })
    cl.on('take_item_entity', p => log.info('[item] take_item_entity runtime=' + p.runtime_entity_id + ' target=' + p.target + ' me=' + this.runtimeId))
    cl.on('packet', pk => {
      this.lastPacketAt = Date.now()
      const n = pk && pk.data && pk.data.name
      if (n && /inv|slot|container|hotbar|stack|creative|mob_equip|player_armor/.test(n)) {
        this._pn = this._pn || {}; this._pn[n] = (this._pn[n] || 0) + 1
        if (this._pn[n] <= 0) log.info('[pkt] ' + n + ' ' + JSON.stringify(pk.data.params, (k, v) => typeof v === 'bigint' ? String(v) : v).slice(0, 300))
      }
    })
    cl.on('add_item_entity', p => {
      log.info('[item] dropped item entity appeared at ' + new Vec3(p.position.x, p.position.y, p.position.z).floored())
      const id = String(p.runtime_entity_id)
      const it = this.registry.items[p.item.network_id]
      this.items.set(String(p.entity_id_self), { id, name: it ? it.name : '?', runtimeId: String(p.runtime_entity_id), pos: new Vec3(p.position.x, p.position.y, p.position.z) })
    })
    cl.on('player_list', p => {
      const r = p.records || {}
      const list = Array.isArray(r.records) ? r.records : (Array.isArray(r) ? r : [])
      if (r.type === 'add') for (const e of list) { if (e && e.uuid) this.playerList.set(e.uuid, e.username) }
      else for (const e of list) { if (e && e.uuid) this.playerList.delete(e.uuid) }
    })
    cl.on('text', p => this.onText(p))
    const winId = (w) => (w === 0 || w === '0' ? 'inventory' : w === 122 || w === '122' ? 'hotbar' : w)
    cl.on('inventory_content', p => {
      const w = winId(p.window_id)
      this._wins = this._wins || new Set(); if (!this._wins.has(String(p.window_id))) { this._wins.add(String(p.window_id)); log.debug('inventory_content window', p.window_id, (p.input || []).length) }
      if (w !== 'inventory' && w !== 'hotbar') return
      ;(p.input || []).forEach((it, i) => { if (i < 36) this.inventory[i] = it && it.network_id ? it : null })
      log.info(`[inv] content window=${p.window_id} nonEmpty=${(p.input || []).filter(i => i && i.network_id).length}`)
      this.emit('inventory')
    })
    cl.on('inventory_slot', p => {
      const w = winId(p.window_id)
      this._slotLogs = (this._slotLogs || 0) + 1
      if (this._slotLogs <= 12) log.info(`[inv] slot packet window=${p.window_id} slot=${p.slot} item=${this.itemName(p.item) || 'empty'} x${p.item && p.item.count}`)
      if ((w !== 'inventory' && w !== 'hotbar') || p.slot < 0 || p.slot >= 36) return
      this.inventory[p.slot] = p.item && p.item.network_id ? p.item : null
      this.emit('inventory')
    })
    cl.on('inventory_transaction', p => {
      const t = p.transaction
      if (!t || t.transaction_type !== 'normal') return
      for (const a of t.actions || []) {
        if (a.source_type !== 'container') continue
        const w = winId(a.window_id)
        if ((w !== 'inventory' && w !== 'hotbar') || a.slot < 0 || a.slot >= 36) continue
        this.inventory[a.slot] = a.new_item && a.new_item.network_id && a.new_item.count > 0 ? a.new_item : null
        log.info(`[inv] txn slot=${a.slot} item=${this.itemName(a.new_item) || 'empty'} x${a.new_item && a.new_item.count}`)
      }
      this.emit('inventory')
    })
    cl.on('item_stack_response', p => {
      for (const r of p.responses) {
        if (r.status !== 'ok') { log.debug('item_stack_request rejected', r.request_id); continue }
        for (const c of r.containers || []) {
          for (const s of c.slots) {
            const idx = s.slot
            const ct = c.slot_type.container_id
            if ((ct === 'hotbar' || ct === 'inventory' || ct === 'hotbar_and_inventory') && this.inventory[idx]) {
              if (s.count === 0) this.inventory[idx] = null
              else { this.inventory[idx].count = s.count; if (s.item_stack_id !== undefined) this.inventory[idx].stack_id = s.item_stack_id }
            }
          }
        }
      }
    })
    cl.on('mob_equipment', p => {
      if (BigInt(p.runtime_entity_id) === BigInt(this.runtimeId)) this.selectedSlot = p.selected_slot
    })
    cl.on('set_health', p => {
      this.health = p.health
      if (p.health <= 0) this.onDeath()
    })
    cl.on('respawn', p => this.onRespawn(p))
    cl.on('set_player_game_type', p => { this.gamemode = p.gamemode })
    cl.on('change_dimension', p => {
      this.dimension = p.dimension
      this.world.setDimension(p.dimension)
      this.pos = new Vec3(p.position.x, p.position.y - EYE, p.position.z)
      setTimeout(() => this.queueAction('dimension_change_ack'), 500)
    })
    cl.on('network_chunk_publisher_update', p => {
      this.world.unloadFar(p.coordinates.x >> 4, p.coordinates.z >> 4, (p.radius >> 4) + 3)
    })
    cl.on('kick', p => { log.warn('Kicked:', JSON.stringify(p.message || p)); })
    cl.on('disconnect', p => { log.warn('Disconnected:', p.message || JSON.stringify(p)) })
    cl.on('disconnect', p => log.warn('[kicked] ' + JSON.stringify(p, (k, v) => typeof v === 'bigint' ? String(v) : v).slice(0, 400)))
    cl.on('error', e => log.warn('[client error] ' + (e && e.stack || e)))
    cl.on('close', (reason) => this.onClose(reason))
    cl.on('error', e => { log.error('Client error:', e.message || e); this.onClose('error') })
  }

  rejoin () {
    log.info('rejoin requested')
    try { this.client.close() } catch (e) {}
    setTimeout(() => this.onClose('rejoin'), 500)
  }

  onClose (reason) {
    if (this.closed) return
    this.closed = true
    clearInterval(this.tickTimer)
    this.spawned = false
    log.warn('[close-debug] last sent: ' + (this._sent || []).join(',') + ' | last recv: ' + (this._recv || []).join(','))
    log.warn('Connection closed', reason || '', new Error('trace').stack.split('\n').slice(4, 12).join(' | '))
    this.emit('end', reason)
  }

  quit () {
    try { this.client?.disconnect('bye') } catch (e) {}
    this.onClose('quit')
  }

  // ───────────────────────── world/game events ─────────────────────────
  onStartGame (p) {
    this.runtimeId = p.runtime_entity_id
    this.pos = new Vec3(p.player_position.x, p.player_position.y - EYE, p.player_position.z)
    this.posKnown = p.player_position.y < 1000
    this.pitch = p.rotation?.x || 0
    this.yaw = p.rotation?.z || 0
    this.dimension = p.dimension === 'overworld' ? 0 : p.dimension === 'nether' ? 1 : p.dimension === 'the_end' ? 2 : Number(p.dimension) || 0
    this.world.setDimension(this.dimension)
    this.gamemode = p.player_gamemode
    this.hashes = !!p.block_network_ids_are_hashes
    this.tickCount = BigInt(p.current_tick || 0)
    this._startGameAt = Date.now()
    // keep current item palette until item_registry arrives (newer versions send items separately)
    const items = (p.itemstates && p.itemstates.length) ? p.itemstates : this.registry.itemsArray.map(i => ({ name: 'minecraft:' + i.name, runtime_id: i.id }))
    this.registry.handleStartGame({ itemstates: items, block_network_ids_are_hashes: this.hashes })
    this.world.resetRuntimeCache()
    log.info(`start_game: pos ${this.pos.floored()} dim ${this.dimension} mode ${this.gamemode}`)
  }

  onItemRegistry (p) {
    this.registry.handleStartGame({ itemstates: p.itemstates, block_network_ids_are_hashes: this.hashes })
    this.world.resetRuntimeCache()
    log.debug('item registry loaded:', p.itemstates.length)
  }

  onSpawn () {
    this.spawned = true
    this.closed = false
    // keep our tick counter in step with the server clock
    if (this._startGameAt) this.tickCount += BigInt(Math.max(0, Math.round((Date.now() - this._startGameAt) / 50)))
    // Modern BDS keeps the player FROZEN (can't move, can't be hit) until the client says the loading screen ended
    try { this.client.queue('serverbound_loading_screen', { type: 2, loading_screen_id: undefined }) } catch (e) { log.warn('loading screen packet: ' + e.message) }
    log.info('✅ Spawned in the world!')
    clearInterval(this.tickTimer)
    clearInterval(this.statusTimer)
    this.statusTimer = setInterval(() => log.info(`[status] pos=${this.pos && this.pos.floored()} known=${this.posKnown} chunks=${this.world.columns.size} ground=${this.physics.onGround} hp=${this.health} corr=${Date.now() - this.lastCorrection < 5000} sub=${JSON.stringify(this.subStats || {})} lvl=${JSON.stringify(this.lvlStats || {})} col=${this.world.groundY(Math.floor(this.pos.x), Math.floor(this.pos.z), 320)}`), 10000)
    this.lastPacketAt = Date.now()
    this.tickTimer = setInterval(() => { try { this.tick() } catch (e) { log.error('tick', e.stack) } }, 50)
    this.emit('spawn')
  }

  async onLevelChunk (p) {
    const col = this.world.newColumn(p.x, p.z)
    const count = p.sub_chunk_count
    this.lvlStats = this.lvlStats || {}; this.lvlStats['c' + count] = (this.lvlStats['c' + count] || 0) + 1
    this.lvlStats.maxPay = Math.max(this.lvlStats.maxPay || 0, p.payload ? p.payload.length : 0)
    if (!this._probed && count === 0 && this.dimension === 0 && Math.abs(p.x - (Math.floor(this.pos.x) >> 4)) <= 0 && Math.abs(p.z - (Math.floor(this.pos.z) >> 4)) <= 0) {
      this._probed = true
      const reqs = []; for (let i = -4; i < 20; i++) reqs.push({ x: 0, y: i, z: 0 })
      log.info('[probe] requesting subchunks for spawn column, payload=' + (p.payload ? p.payload.length : 0))
      this.client.queue('subchunk_request', { dimension: this.dimension, origin: { x: p.x, y: 0, z: p.z }, requests: reqs })
    }
    if (count === -1 || count === -2 || count === 0 || count > 1000) {
      try { await col.networkDecodeNoCache(p.payload, count) } catch (e) {}
      const total = count === -2 ? p.highest_subchunk_count : (this.world.maxY - this.world.minY) >> 4
      const minCY = this.world.minY >> 4
      const requests = []
      for (let i = 0; i < total; i++) requests.push({ x: 0, y: minCY + i, z: 0 })
      if (requests.length) {
        this.client.queue('subchunk_request', { dimension: this.dimension, origin: { x: p.x, y: 0, z: p.z }, requests })
      }
    } else {
      await col.networkDecodeNoCache(p.payload, count)
    }
  }

  async onSubChunk (p) {
    for (const e of p.entries) {
      const cx = p.origin.x + e.dx; const cy = p.origin.y + e.dy; const cz = p.origin.z + e.dz
      const col = this.world.getColumn(cx, cz)
      if (!col) continue
      this.subReady.add(cx + ',' + cz)
      this.subStats = this.subStats || {}
      this.subStats[e.result] = (this.subStats[e.result] || 0) + 1
      if (e.result === 'success' && e.payload) {
        try { await col.networkDecodeSubChunkNoCache(cy, e.payload); this.subStats.decoded = (this.subStats.decoded || 0) + 1 } catch (err) { this.subStats.err = (this.subStats.err || 0) + 1; this.subStats.lastErr = err.message.slice(0, 80) }
      }
    }
  }

  onMovePlayer (p) {
    if (BigInt(p.runtime_id) === BigInt(this.runtimeId)) {
      this.pos = new Vec3(p.position.x, p.position.y - EYE, p.position.z)
      this.posKnown = true
      this.physics.vel.set(0, 0, 0)
      if (p.mode === 'teleport' || p.mode === 'reset') this.queueAction('handled_teleport')
      return
    }
    const pl = this.players.get(String(p.runtime_id))
    if (pl) pl.pos = new Vec3(p.position.x, p.position.y - EYE, p.position.z)
  }

  onText (p) {
    if (p.type === 'chat' || p.type === 'whisper') {
      const name = String(p.source_name || '').replace(/§./g, '').trim()
      if (!name || name.toLowerCase() === String(this.cfg.username).toLowerCase()) return
      this.emit('chat', { username: name, message: String(p.message || '').replace(/§./g, ''), whisper: p.type === 'whisper' })
    } else if (p.type === 'translation' && /death|chat.type/.test(p.message || '')) {
      this.emit('system', { message: p.message, params: p.parameters })
    }
  }

  onDeath () {
    if (this.dead) return
    this.dead = true
    if (this.pos) this.deathPos = this.pos.clone()
    this.stopMoving()
    log.warn('💀 Bot died. Respawning...')
    this.emit('death')
    setTimeout(() => {
      this.client.queue('respawn', { position: { x: 0, y: 0, z: 0 }, state: 2, runtime_entity_id: this.runtimeId })
      this.client.queue('player_action', { runtime_entity_id: this.runtimeId, action: 'respawn', position: { x: 0, y: 0, z: 0 }, result_position: { x: 0, y: 0, z: 0 }, face: -1 })
    }, 2000)
  }

  onRespawn (p) {
    if (p.state === 0 && this.dead) {
      this.client.queue('respawn', { position: { x: 0, y: 0, z: 0 }, state: 2, runtime_entity_id: this.runtimeId })
    }
    if (p.state === 1) {
      this.pos = new Vec3(p.position.x, p.position.y - EYE, p.position.z)
      this.physics.vel.set(0, 0, 0)
      if (this.dead) { this.dead = false; this.health = 20; log.info('Respawned at', this.pos.floored()); this.emit('respawn') }
    }
  }

  // ───────────────────────── tick / movement ─────────────────────────
  queueAction (action, position = { x: 0, y: 0, z: 0 }, face = 0) {
    this.pendingBlockActions.push({ action, position, face })
  }

  tick () {
    if (!this.spawned || !this.pos || this.closed) return
    this.tickCount++
    const before = this.pos.clone()
    const loaded = this.world.isLoaded(this.pos)
    if (!this.posKnown && this.pos.y < 1000) { this.posKnown = true; log.info('Position resolved: ' + this.pos.floored()) }
    if (!this.posKnown) {
      // server gave the "unresolved spawn" height (~32767): find the surface ourselves like the real client does
      if (loaded && (this.tickCount % 20n === 0n)) {
        const g = this.world.groundY(Math.floor(this.pos.x), Math.floor(this.pos.z), this.world.maxY - 1)
        if (g !== null) { this.pos = new Vec3(this.pos.x, g + 1, this.pos.z); this.posKnown = true; log.info('Found ground at y=' + (g + 1)) }
      }
      return
    }
    const ready = this.subReady.has((Math.floor(this.pos.x) >> 4) + ',' + (Math.floor(this.pos.z) >> 4))
    if (!ready) { this.sendInput(before); return }
    // embedded in solid blocks (e.g. fell before terrain arrived)? pop up to free space
    {
      const fx = Math.floor(this.pos.x); const fz = Math.floor(this.pos.z)
      let y = Math.floor(this.pos.y + 0.01)
      const solidAt = (yy) => { const b = this.world.getBlock({ x: fx, y: yy, z: fz }); return b && b.solid }
      if (solidAt(y) || solidAt(y + 1)) {
        let ny = y; while (ny < this.world.maxY - 2 && (solidAt(ny) || solidAt(ny + 1))) ny++
        log.info('Unstuck: was inside blocks at y=' + y + ', moving to y=' + ny)
        this.pos = new Vec3(this.pos.x, ny, this.pos.z); this.physics.vel.set(0, 0, 0)
      }
    }
    if (this.physics.inWater && !this.controls.sneak) this.controls.jump = true // float / swim up
    if (!this.dead && loaded) {
      this.pos = this.physics.step(this.pos, { ...this.controls, yaw: this.yaw })
    }
    this.emit('physicsTick')
    this.sendInput(before)
  }

  sendInput (before) {
    const delta = this.pos.minus(before)
    const input = []
    if (this.controls.forward) input.push('up')
    if (this.controls.back) input.push('down')
    if (this.controls.left) input.push('left')
    if (this.controls.right) input.push('right')
    if (this.controls.jump) input.push('jumping', 'jump_down', 'want_up', 'jump_current_raw')
    if (this.controls.jump && !this._wasJump) input.push('start_jumping', 'jump_pressed_raw')
    if (!this.controls.jump && this._wasJump) input.push('jump_released_raw')
    if (this.controls.sprint && this.controls.forward) input.push('sprinting', 'sprint_down')
    if (this.physics.horizontalCollision) input.push('horizontal_collision')
    if (this.controls.sneak) input.push('sneaking', 'sneak_down', 'want_down')
    if (this.controls.sneak && !this._wasSneak) input.push('start_sneaking')
    if (!this.controls.sneak && this._wasSneak) input.push('stop_sneaking')
    this._wasSneak = !!this.controls.sneak
    this._wasJump = this.controls.jump
    const blockActions = this.pendingBlockActions.splice(0)
    if (blockActions.length) input.push('block_action')
    const mv = { x: (this.controls.left ? 1 : 0) - (this.controls.right ? 1 : 0), z: (this.controls.forward ? 1 : 0) - (this.controls.back ? 1 : 0) }
    const yr = this.yaw * Math.PI / 180; const pr = this.pitch * Math.PI / 180
    const packet = {
      pitch: this.pitch,
      yaw: this.yaw,
      position: { x: this.pos.x, y: this.pos.y + EYE, z: this.pos.z },
      move_vector: mv,
      head_yaw: this.yaw,
      input_data: input,
      input_mode: 'mouse',
      play_mode: 'normal',
      interaction_model: 'crosshair',
      interact_rotation: { x: this.pitch, z: this.yaw },
      tick: this.tickCount,
      delta: { x: delta.x, y: delta.y, z: delta.z },
      transaction: undefined,
      item_stack_request: undefined,
      block_action: blockActions.length ? blockActions : undefined,
      vehicle_rotation: undefined,
      predicted_vehicle: undefined,
      analogue_move_vector: mv,
      camera_orientation: { x: -Math.sin(yr) * Math.cos(pr), y: -Math.sin(pr), z: Math.cos(yr) * Math.cos(pr) },
      raw_move_vector: mv
    }
    this.client.write('player_auth_input', packet)
  }

  lookAt (target) {
    const eye = this.pos.offset(0, EYE, 0)
    const dx = target.x - eye.x; const dy = target.y - eye.y; const dz = target.z - eye.z
    this.yaw = -Math.atan2(dx, dz) * 180 / Math.PI
    this.pitch = -Math.atan2(dy, Math.sqrt(dx * dx + dz * dz)) * 180 / Math.PI
  }

  stopMoving () {
    this.controls.forward = false; this.controls.jump = false; this.controls.sprint = false
  }

  waitTicks (n) {
    return new Promise(resolve => {
      let c = 0
      const fn = () => { if (++c >= n) { this.removeListener('physicsTick', fn); resolve() } }
      this.on('physicsTick', fn)
    })
  }

  // Walk to a block position using A*. Returns true if reached within range.
  async goto (target, range = 1.5, opts = {}) {
    const signal = opts.signal || { aborted: false }
    const timeout = Date.now() + (opts.timeoutMs || 90000)
    let attempts = 0
    while (!signal.aborted && Date.now() < timeout && attempts < 6) {
      if (!this.pos) return false
      if (this.pos.distanceTo(target) <= range + 0.3) { this.stopMoving(); await this.land(); return true }
      attempts++
      const res = this.pathfinder.find(this.pos, target, Math.max(range - 0.5, 0.5))
      if (!res.path || res.path.length < 2) {
        // fallback: walk straight towards it
        await this.walkStraight(target, range, signal, 60)
        continue
      }
      const ok = await this.followPath(res.path, signal)
      if (ok && res.complete) { this.stopMoving(); await this.land(); return this.pos.distanceTo(target) <= range + 1.2 }
    }
    this.stopMoving()
    return !!(this.pos && this.pos.distanceTo(target) <= range + 1.2)
  }

  async land () {
    for (let i = 0; i < 20 && !this.physics.onGround && !this.physics.inWater; i++) await this.waitTicks(1)
  }

  async followPath (path, signal) {
    let stuck = 0; let lastPos = this.pos.clone()
    for (let i = 1; i < path.length; i++) {
      const node = path[i]
      const center = new Vec3(node.x + 0.5, node.y, node.z + 0.5)
      let ticks = 0
      while (!signal.aborted) {
        const flat = new Vec3(center.x - this.pos.x, 0, center.z - this.pos.z)
        const dist = flat.norm()
        if (dist < 0.3 && Math.abs(this.pos.y - node.y) < 1.1) break
        this.yaw = -Math.atan2(flat.x, flat.z) * 180 / Math.PI
        this.pitch = 0
        this.controls.forward = dist > 0.15
        this.controls.sprint = path.length - i > 4 && !this.physics.inWater
        this.controls.jump = (node.y > Math.floor(this.pos.y + 0.01) && dist < 1.6) || this.physics.inWater || (this.physics.horizontalCollision && this.physics.onGround)
        await this.waitTicks(1)
        ticks++
        if (ticks % 20 === 0) {
          if (this.pos.distanceTo(lastPos) < 0.3) stuck++
          else stuck = 0
          lastPos = this.pos.clone()
          if (stuck >= 2) { this.stopMoving(); return false }
        }
        if (ticks > 200) { this.stopMoving(); return false }
        if (Date.now() - this.lastCorrection < 60 && ticks > 5) { /* server corrected us */ }
      }
    }
    this.stopMoving()
    return true
  }

  async walkStraight (target, range, signal, maxTicks) {
    for (let t = 0; t < maxTicks && !signal.aborted; t++) {
      const flat = new Vec3(target.x - this.pos.x, 0, target.z - this.pos.z)
      if (flat.norm() <= range) break
      this.yaw = -Math.atan2(flat.x, flat.z) * 180 / Math.PI
      this.controls.forward = true
      this.controls.jump = this.physics.horizontalCollision || this.physics.inWater
      await this.waitTicks(1)
    }
    this.stopMoving()
  }

  // ───────────────────────── players ─────────────────────────
  itemByRuntime (rt) { for (const it of this.items.values()) if (it.runtimeId === String(rt)) return it; return null }

  // position of an online player even when far away (rendered entity first, then locator bar)
  locate (name) {
    const vis = this.findPlayer(name)
    if (vis) return { pos: vis.pos, visible: true, username: vis.username }
    const real = this.resolveName(name) || name
    if (!real) return null
    for (const [uuid, un] of this.playerList) {
      if (String(un).toLowerCase() !== String(real).toLowerCase()) continue
      const w = this.locator.get(String(uuid))
      if (w && w.pos) return { pos: w.pos, visible: false, username: un, ageMs: Date.now() - w.at }
    }
    // some servers use another id as the waypoint handle: if exactly one waypoint is not us, take it
    const others = [...this.locator.values()].filter(w => w.pos)
    if (others.length === 1 && this.onlinePlayers().length === 2) return { pos: others[0].pos, visible: false, username: real }
    return null
  }

  findPlayer (name) {
    name = this.resolveName(name) || name
    if (!name) return null
    const n = name.toLowerCase()
    for (const p of this.players.values()) if (p.username.toLowerCase() === n) return p
    for (const p of this.players.values()) if (p.username.toLowerCase().includes(n)) return p
    return null
  }

  nearestPlayer (maxDist = 16) {
    let best = null; let bd = maxDist
    for (const p of this.players.values()) {
      const d = p.pos.distanceTo(this.pos)
      if (d < bd) { bd = d; best = p }
    }
    return best
  }

  onlinePlayers () {
    const names = new Set(this.playerList.values())
    for (const p of this.players.values()) names.add(p.username)
    return [...names].filter(n => n && n !== this.cfg.username)
  }

  isNight () { const t = (this.dayTime || 0) % 24000; return t >= 12600 && t < 23400 }

  // "redshot" -> "RedshotOG": exact, prefix, substring, then small typo distance
  resolveName (input) {
    const q = String(input || '').replace(/§./g, '').trim().toLowerCase()
    if (!q) return null
    const names = this.onlinePlayers()
    for (const f of [n => n.toLowerCase() === q, n => n.toLowerCase().startsWith(q), n => n.toLowerCase().includes(q), n => q.includes(n.toLowerCase())]) {
      const m = names.find(f); if (m) return m
    }
    const lev = (a, b) => { const d = Array.from({ length: a.length + 1 }, (_, i) => [i]); for (let j = 1; j <= b.length; j++) d[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[a.length][b.length] }
    const best = names.map(n => [n, lev(q, n.toLowerCase().slice(0, q.length + 1))]).sort((a, b) => a[1] - b[1])[0]
    return best && best[1] <= 2 ? best[0] : null
  }

  // right-click a block (open chest, sleep in bed, press button...)
  async useBlock (pos) {
    pos = new Vec3(pos.x, pos.y, pos.z).floored()
    this.lookAt(new Vec3(pos.x + 0.5, pos.y + 0.5, pos.z + 0.5))
    await this.waitTicks(2)
    const slot = this.selectedSlot
    this.client.queue('inventory_transaction', {
      transaction: {
        legacy: { legacy_request_id: 0 }, transaction_type: 'item_use', actions: [],
        transaction_data: {
          action_type: 'click_block', trigger_type: 'player_input', block_position: { x: pos.x, y: pos.y, z: pos.z }, face: 1,
          hotbar_slot: slot, hand: 'main_hand', held_item: this.toItemV4(this.inventory[slot]),
          player_pos: { x: this.pos.x, y: this.pos.y + EYE, z: this.pos.z }, click_pos: { x: 0.5, y: 0.5, z: 0.5 },
          block_runtime_id: this.world.getBlockStateId ? this.world.getBlockStateId(pos) : 0, client_prediction: 'success', client_cooldown_state: 'off'
        }
      }
    })
  }

  // ───────────────────────── chat ─────────────────────────
  chat (message) {
    if (!this.client || !this.spawned) return
    const parts = String(message).replace(/\s+/g, ' ').match(/.{1,240}(\s|$)/g) || [String(message)]
    parts.slice(0, 4).forEach((m, i) => setTimeout(() => {
      this.client.queue('text', {
        needs_translation: false, category: 'authored', type: 'chat', source_name: this.cfg.username,
        message: m.trim(), xuid: '', platform_chat_id: '', has_filtered_message: false
      })
    }, i * 700))
  }

  // ───────────────────────── inventory ─────────────────────────
  itemName (item) {
    if (!item) return null
    const it = this.registry.items[item.network_id]
    return it ? it.name : null
  }

  countItem (match) {
    const test = typeof match === 'function' ? match : n => n === match
    let c = 0
    for (const it of this.inventory) if (it && test(this.itemName(it))) c += it.count
    return c
  }

  inventorySummary () {
    const m = {}
    for (const it of this.inventory) {
      const n = this.itemName(it)
      if (n) m[n] = (m[n] || 0) + it.count
    }
    return m
  }

  findSlot (match) {
    const test = typeof match === 'function' ? match : n => n === match
    for (let i = 0; i < 9; i++) if (this.inventory[i] && test(this.itemName(this.inventory[i]))) return i
    for (let i = 9; i < 36; i++) if (this.inventory[i] && test(this.itemName(this.inventory[i]))) return i
    return -1
  }

  selectHotbar (slot) {
    this.selectedSlot = slot
    const item = this.inventory[slot] || AIR_ITEM
    this.client.queue('mob_equipment', {
      runtime_entity_id: this.runtimeId, item: this.toItemV4(item), slot, selected_slot: slot, window_id: 'inventory'
    })
  }

  toItemV4 (it) {
    if (!it || !it.network_id) return { network_id: 0 }
    return it
  }

  // Equip an item by name (moves it into the hotbar if needed). Returns slot or -1.
  async equip (match) {
    let slot = this.findSlot(match)
    if (slot < 0) return -1
    if (slot >= 9) {
      const hb = this.freeHotbarSlot()
      const a = this.inventory[slot]; const b = this.inventory[hb]
      const reqId = this.requestId -= 2
      this.client.queue('item_stack_request', {
        requests: [{
          request_id: reqId,
          actions: [{
            type_id: 'swap',
            legacy_type_id: 2,
            source: { slot_type: { container_id: 'inventory' }, slot, stack_id: a?.stack_id ?? 0 },
            destination: { slot_type: { container_id: 'hotbar' }, slot: hb, stack_id: b?.stack_id ?? 0 }
          }],
          custom_names: [],
          cause: -1
        }]
      })
      this.inventory[hb] = a; this.inventory[slot] = b
      slot = hb
      await sleep(150)
    }
    if (this.selectedSlot !== slot) { this.selectHotbar(slot); await sleep(100) }
    return slot
  }

  freeHotbarSlot () {
    for (let i = 0; i < 9; i++) if (!this.inventory[i]) return i
    return (this.selectedSlot + 1) % 9 // replace one
  }

  // ───────────────────────── blocks ─────────────────────────
  blockAt (pos) { return this.world.getBlock(pos) }

  canReach (pos, dist = 4.5) {
    return this.pos.offset(0, EYE, 0).distanceTo(new Vec3(pos.x + 0.5, pos.y + 0.5, pos.z + 0.5)) <= dist
  }

  // Place block `itemName` at `pos` (must be air/replaceable with a solid neighbour).
  async placeBlock (pos, itemName) {
    pos = new Vec3(pos.x, pos.y, pos.z).floored()
    const here = this.world.getBlock(pos)
    if (here && !here.replaceable) return here.name === itemName ? 'already' : 'occupied'
    // don't place inside ourselves
    const feet = this.pos.floored()
    if (pos.x === feet.x && pos.z === feet.z && (pos.y === feet.y || pos.y === feet.y + 1)) return 'self'
    let ref = null
    for (const { v, f } of FACES) {
      const n = pos.plus(v)
      const b = this.world.getBlock(n)
      if (b && b.solid) { ref = { pos: n, face: [1, 0, 3, 2, 5, 4][f] }; break }
    }
    if (!ref) return 'no_support'
    const slot = await this.equip(itemName)
    if (slot < 0) return 'no_item'
    const item = this.inventory[slot]
    const clickPos = { x: 0.5, y: 0.5, z: 0.5 }
    if (ref.face === 1) clickPos.y = 1; if (ref.face === 0) clickPos.y = 0
    this.lookAt(new Vec3(ref.pos.x + 0.5, ref.pos.y + clickPos.y, ref.pos.z + 0.5))
    await this.waitTicks(1)
    this.client.queue('inventory_transaction', {
      transaction: {
        legacy: { legacy_request_id: 0 },
        transaction_type: 'item_use',
        actions: [],
        transaction_data: {
          action_type: 'click_block',
          trigger_type: 'player_input',
          block_position: { x: ref.pos.x, y: ref.pos.y, z: ref.pos.z },
          face: ref.face,
          hotbar_slot: slot,
          hand: 'main_hand',
          held_item: this.toItemV4(item),
          player_pos: { x: this.pos.x, y: this.pos.y + EYE, z: this.pos.z },
          click_pos: clickPos,
          block_runtime_id: this.world.runtimeIdOf(ref.pos),
          client_prediction: 'success',
          client_cooldown_state: 'off'
        }
      }
    })
    this.client.queue('animate', { action_id: 'swing_arm', runtime_entity_id: this.runtimeId, data: 0, has_swing_source: false, hand: 'main_hand' })
    // wait for server confirmation via update_block
    for (let i = 0; i < 12; i++) {
      await this.waitTicks(1)
      const b = this.world.getBlock(pos)
      if (b && !b.replaceable) { (this.placedByUs = this.placedByUs || new Set()).add(pos.toString()); return 'ok' }
    }
    return 'unconfirmed'
  }

  breakTime (blockName) {
    const blk = this.registry.blocksByName[blockName]
    const hardness = blk?.hardness ?? 1
    if (hardness < 0) return Infinity
    if (hardness === 0) return 2
    const held = this.itemName(this.inventory[this.selectedSlot]) || ''
    const tier = held.includes('netherite') ? 9 : held.includes('diamond') ? 8 : held.includes('iron') ? 6 : held.includes('stone') ? 4 : held.includes('golden') ? 12 : held.includes('wooden') ? 2 : 1
    const right = this.isRightTool(blockName, held)
    const canHarvest = !blk?.harvestTools || right
    let speed = right ? tier : 1
    let secs = hardness * (canHarvest ? 1.5 : 5) / speed
    return Math.ceil(secs * 20 * 1.15) + 2 // ticks, with margin
  }

  isRightTool (blockName, held) {
    if (/log|wood|planks|fence|door|chest|crafting|bookshelf|ladder|stem|hyphae/.test(blockName)) return held.includes('_axe')
    if (/stone|ore|cobble|brick|deepslate|andesite|diorite|granite|tuff|basalt|blackstone|netherrack|obsidian|concrete|terracotta|sandstone|furnace|iron_block/.test(blockName)) return held.includes('_pickaxe')
    if (/dirt|grass|sand|gravel|clay|soul|snow|mud|farmland|podzol|mycelium/.test(blockName)) return held.includes('_shovel')
    return false
  }

  bestToolFor (blockName) {
    const kind = this.isRightTool(blockName, '_axe') ? '_axe' : this.isRightTool(blockName, '_pickaxe') ? '_pickaxe' : this.isRightTool(blockName, '_shovel') ? '_shovel' : null
    if (!kind) return null
    for (const mat of ['netherite', 'diamond', 'iron', 'stone', 'golden', 'wooden']) {
      if (this.findSlot(mat + kind) >= 0) return mat + kind
    }
    return null
  }

  async digBlock (pos, force = false) {
    pos = new Vec3(pos.x, pos.y, pos.z).floored()
    const b = this.world.getBlock(pos)
    if (!b || b.replaceable || b.name === 'bedrock' || b.liquid) return 'not_diggable'
    // never wreck player-built things (houses, doors, chests...) unless explicitly forced or placed by us
    if (!force && PLAYER_BUILT.test(b.name) && !(this.placedByUs && this.placedByUs.has(pos.toString()))) return 'protected'
    const tool = this.bestToolFor(b.name)
    if (tool) await this.equip(tool)
    const face = this.faceTowardsMe(pos)
    this.lookAt(pos.offset(0.5, 0.5, 0.5))
    await this.waitTicks(1)
    const p = { x: pos.x, y: pos.y, z: pos.z }
    const ticks = this.gamemode === 'creative' ? 1 : this.breakTime(b.name)
    if (!isFinite(ticks)) return 'unbreakable'
    this.queueAction('start_break', p, face)
    for (let t = 0; t < ticks; t++) {
      await this.waitTicks(1)
      if (t % 5 === 0) this.client.queue('animate', { action_id: 'swing_arm', runtime_entity_id: this.runtimeId, data: 0, has_swing_source: false, hand: 'main_hand' })
      this.queueAction('continue_break', p, face)
      const now = this.world.getBlock(pos)
      if (now && now.replaceable) return 'ok'
    }
    this.queueAction('predict_break', p, face)
    this.queueAction('stop_break', p, face)
    for (let i = 0; i < 15; i++) {
      await this.waitTicks(1)
      const now = this.world.getBlock(pos)
      if (now && now.replaceable) return 'ok'
    }
    return 'unconfirmed'
  }

  faceTowardsMe (pos) {
    const eye = this.pos.offset(0, EYE, 0)
    const d = eye.minus(pos.offset(0.5, 0.5, 0.5))
    const ax = Math.abs(d.x); const ay = Math.abs(d.y); const az = Math.abs(d.z)
    if (ay >= ax && ay >= az) return d.y > 0 ? 1 : 0
    if (ax >= az) return d.x > 0 ? 5 : 4
    return d.z > 0 ? 3 : 2
  }

  // Drop item stack(s) to a player (normal "Q" drop)
  async dropItem (match, count = 64) {
    const slot = this.findSlot(match)
    if (slot < 0) return false
    const it = this.inventory[slot]
    const n = Math.min(count, it.count)
    const reqId = this.requestId -= 2
    this.client.queue('item_stack_request', {
      requests: [{
        request_id: reqId,
        actions: [{ type_id: 'drop', legacy_type_id: 3, count: n, source: { slot_type: { container_id: slot < 9 ? 'hotbar' : 'inventory' }, slot, stack_id: it.stack_id ?? 0 }, randomly: false }],
        custom_names: [],
        cause: -1
      }]
    })
    it.count -= n
    if (it.count <= 0) this.inventory[slot] = null
    return true
  }

  // ───────────────────────── commands / combat / food ─────────────────────────
  // Run a slash command as this player (needs OP). Resolves { success, text }.
  command (cmd, timeoutMs = 5000) {
    return new Promise(resolve => {
      const w = (r) => { clearTimeout(t); resolve(r) }
      const t = setTimeout(() => { const i = this.cmdWaiters.indexOf(w); if (i >= 0) this.cmdWaiters.splice(i, 1); resolve({ success: false, text: 'no response (maybe not OP)' }) }, timeoutMs)
      this.cmdWaiters.push(w)
      const id = require('crypto').randomUUID()
      this.client.queue('command_request', { command: cmd.startsWith('/') ? cmd : '/' + cmd, origin: { type: 'player', uuid: id, request_id: id, player_entity_id: 0n }, internal: false, version: 'latest' })
    })
  }

  hostileMobs (maxDist = 8) {
    const HOSTILE = /^(zombie|zombie_villager|husk|drowned|skeleton|stray|bogged|creeper|spider|cave_spider|witch|pillager|vindicator|evoker|ravager|phantom|slime|magma_cube|silverfish|blaze|ghast|hoglin|zoglin|piglin_brute|wither_skeleton|warden|breeze|vex|guardian|elder_guardian|endermite|shulker)$/
    return [...this.mobs.values()].filter(m => HOSTILE.test(m.type) && m.pos.distanceTo(this.pos) <= maxDist).sort((a, b) => a.pos.distanceTo(this.pos) - b.pos.distanceTo(this.pos))
  }

  // Hit an entity (mob or player object with runtimeId/pos)
  async attack (ent) {
    const target = ent.pos.offset(0, ent.username ? 1.0 : 0.8, 0)
    this.lookAt(target)
    const weapon = ['netherite_sword', 'diamond_sword', 'iron_sword', 'stone_sword', 'golden_sword', 'wooden_sword', 'netherite_axe', 'diamond_axe', 'iron_axe', 'stone_axe'].find(n => this.findSlot(n) >= 0)
    if (weapon) await this.equip(weapon)
    const slot = this.selectedSlot
    this.client.queue('animate', { action_id: 'swing_arm', runtime_entity_id: this.runtimeId, data: 0, has_swing_source: false, hand: 'main_hand' })
    this.client.queue('inventory_transaction', {
      transaction: {
        legacy: { legacy_request_id: 0 },
        transaction_type: 'item_use_on_entity',
        actions: [],
        transaction_data: {
          entity_runtime_id: ent.runtimeId,
          action_type: 'attack',
          hotbar_slot: slot,
          hand: 'main_hand',
          held_item: this.toItemV4(this.inventory[slot]),
          player_pos: { x: this.pos.x, y: this.pos.y + EYE, z: this.pos.z },
          click_pos: { x: 0, y: 0, z: 0 }
        }
      }
    })
  }

  // Eat the best food item we carry (hold right-click for ~1.7s). Returns true if something was eaten.
  // ───── generic interactions ─────
  async interactEntity (ent, itemName) {
    if (itemName) await this.equip(itemName)
    this.lookAt(ent.pos.offset(0, ent.username ? 1.0 : 0.6, 0))
    await this.waitTicks(2)
    const slot = this.selectedSlot
    this.client.queue('inventory_transaction', {
      transaction: {
        legacy: { legacy_request_id: 0 }, transaction_type: 'item_use_on_entity', actions: [],
        transaction_data: { entity_runtime_id: ent.runtimeId, action_type: 'interact', hotbar_slot: slot, hand: 'main_hand', held_item: this.toItemV4(this.inventory[slot]), player_pos: { x: this.pos.x, y: this.pos.y + EYE, z: this.pos.z }, click_pos: { x: 0, y: 0, z: 0 } }
      }
    })
    this.client.queue('animate', { action_id: 'swing_arm', runtime_entity_id: this.runtimeId, data: 0, has_swing_source: false, hand: 'main_hand' })
    await this.waitTicks(4)
  }

  // use held item in the air (eat, throw pearl/egg/snowball, fireworks, bow draw when holdMs>0)
  async useItem (itemName, holdMs = 0) {
    if (itemName) { const sl = await this.equip(itemName); if (sl < 0) return false }
    const slot = this.selectedSlot
    const base = { hotbar_slot: slot, hand: 'main_hand', held_item: this.toItemV4(this.inventory[slot]), player_pos: { x: this.pos.x, y: this.pos.y + EYE, z: this.pos.z } }
    this.client.queue('inventory_transaction', { transaction: { legacy: { legacy_request_id: 0 }, transaction_type: 'item_use', actions: [], transaction_data: { action_type: 'click_air', trigger_type: 'player_input', block_position: { x: 0, y: 0, z: 0 }, face: 255, ...base, click_pos: { x: 0, y: 0, z: 0 }, block_runtime_id: 0, client_prediction: 'success', client_cooldown_state: 'off' } } })
    if (holdMs > 0) {
      await new Promise(r => setTimeout(r, holdMs))
      this.client.queue('inventory_transaction', { transaction: { legacy: { legacy_request_id: 0 }, transaction_type: 'item_release', actions: [], transaction_data: { action_type: 'release', hotbar_slot: slot, held_item: this.toItemV4(this.inventory[slot]), head_position: { x: this.pos.x, y: this.pos.y + EYE, z: this.pos.z } } } })
    }
    return true
  }

  // right-click a block with a specific item (bucket, hoe, seeds, flint&steel, bone meal, boat, spawn egg...)
  async useItemOn (pos, itemName) {
    if (itemName) { const sl = await this.equip(itemName); if (sl < 0) return false }
    await this.useBlock(pos)
    return true
  }

  async eat () {
    const FOOD = ['golden_apple', 'cooked_beef', 'cooked_porkchop', 'cooked_mutton', 'cooked_chicken', 'cooked_salmon', 'cooked_cod', 'bread', 'baked_potato', 'apple', 'carrot', 'melon_slice', 'sweet_berries', 'cookie', 'beef', 'porkchop', 'mutton', 'chicken', 'potato', 'beetroot']
    const name = FOOD.find(n => this.findSlot(n) >= 0)
    if (!name) return false
    const slot = await this.equip(name)
    if (slot < 0) return false
    const before = this.countItem(name)
    for (let i = 0; i < 6 && this.countItem(name) >= before; i++) {
      this.client.queue('inventory_transaction', {
        transaction: {
          legacy: { legacy_request_id: 0 }, transaction_type: 'item_use', actions: [],
          transaction_data: {
            action_type: 'click_air', trigger_type: 'player_input', block_position: { x: 0, y: 0, z: 0 }, face: 255,
            hotbar_slot: slot, hand: 'main_hand', held_item: this.toItemV4(this.inventory[slot]),
            player_pos: { x: this.pos.x, y: this.pos.y + EYE, z: this.pos.z }, click_pos: { x: 0, y: 0, z: 0 },
            block_runtime_id: 0, client_prediction: 'success', client_cooldown_state: 'off'
          }
        }
      })
      await this.waitTicks(10)
    }
    await this.waitTicks(20)
    return true
  }
}

Bot.EYE = EYE
module.exports = Bot
