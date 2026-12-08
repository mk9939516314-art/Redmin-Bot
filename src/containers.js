// Containers, crafting, smelting, armor: item_stack_request based (ported/adapted from a working reference).
const log = require('./log')
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const AIR = { network_id: 0 }

const TAGS = {
  'minecraft:logs': n => /(_log|_wood|_stem|_hyphae)$/.test(n) && !n.startsWith('stripped_'),
  'minecraft:logs_that_burn': n => /(_log|_wood)$/.test(n) && !n.startsWith('stripped_'),
  'minecraft:planks': n => n.endsWith('_planks'),
  'minecraft:stone_tool_materials': n => ['cobblestone', 'cobbled_deepslate', 'blackstone'].includes(n),
  'minecraft:stone_crafting_materials': n => ['cobblestone', 'cobbled_deepslate', 'blackstone'].includes(n),
  'minecraft:coals': n => n === 'coal' || n === 'charcoal',
  'minecraft:wool': n => n.endsWith('_wool'),
  'minecraft:wooden_slabs': n => /_slab$/.test(n) && /(oak|spruce|birch|jungle|acacia|mangrove|cherry|bamboo|crimson|warped|pale_oak)/.test(n),
  'minecraft:wooden_buttons': n => n.endsWith('_button') && !/stone/.test(n),
  'minecraft:fishes': n => ['cod', 'salmon', 'tropical_fish', 'pufferfish'].includes(n)
}
const ARMOR_SLOTS = { helmet: 0, chestplate: 1, leggings: 2, boots: 3 }
const ARMOR_TIERS = ['netherite', 'diamond', 'iron', 'chainmail', 'golden', 'leather']
const WEAPONS = ['netherite_sword', 'diamond_sword', 'iron_sword', 'stone_sword', 'golden_sword', 'wooden_sword', 'netherite_axe', 'diamond_axe', 'iron_axe', 'stone_axe', 'wooden_axe']
const FUELS = ['coal', 'charcoal', 'oak_planks', 'spruce_planks', 'birch_planks', 'jungle_planks', 'acacia_planks', 'dark_oak_planks', 'oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log', 'stick']
const SMELT = { raw_iron: 'iron_ingot', raw_gold: 'gold_ingot', raw_copper: 'copper_ingot', iron_ore: 'iron_ingot', gold_ore: 'gold_ingot', copper_ore: 'copper_ingot', sand: 'glass', cobblestone: 'stone', clay_ball: 'brick', beef: 'cooked_beef', porkchop: 'cooked_porkchop', chicken: 'cooked_chicken', mutton: 'cooked_mutton', rabbit: 'cooked_rabbit', cod: 'cooked_cod', salmon: 'cooked_salmon', potato: 'baked_potato', kelp: 'dried_kelp', oak_log: 'charcoal', birch_log: 'charcoal', spruce_log: 'charcoal', netherrack: 'netherbrick', cactus: 'green_dye', stone: 'smooth_stone', clay: 'terracotta', deepslate_iron_ore: 'iron_ingot', deepslate_gold_ore: 'gold_ingot', deepslate_copper_ore: 'copper_ingot', ancient_debris: 'netherite_scrap', quartz_ore: 'quartz' }

class Containers {
  constructor (bot) {
    this.bot = bot
    this.recipes = new Map()
    this.open = null
    this.waiters = []
    this.pending = new Map()
    this.reqId = -1
  }

  attach (cl) {
    cl.on('crafting_data', p => this.onCraftingData(p))
    cl.on('container_open', p => { this.open = { windowId: p.window_id, windowType: p.window_type, coords: p.coordinates, slots: [] }; this.waiters.splice(0).forEach(f => f(this.open)) })
    cl.on('container_close', p => { if (this.open && p.window_id === this.open.windowId) this.open = null })
    cl.on('inventory_content', p => {
      if (this.open && p.window_id === this.open.windowId) this.open.slots = (p.input || []).map(i => (i && i.network_id ? i : null))
    })
    cl.on('inventory_slot', p => {
      if (this.open && p.window_id === this.open.windowId) this.open.slots[p.slot] = p.item && p.item.network_id ? p.item : null
    })
    cl.on('item_stack_response', p => {
      for (const r of p.responses || []) {
        const w = this.pending.get(r.request_id)
        if (w) { this.pending.delete(r.request_id); w(r) }
        if (r.status !== 'ok') continue
        for (const c of r.containers || []) {
          const ct = c.slot_type && c.slot_type.container_id
          for (const s of c.slots || []) this.applySlot(ct, s)
        }
      }
    })
  }

  applySlot (ct, s) {
    const b = this.bot
    const set = (arr, idx) => {
      if (s.count === 0) arr[idx] = null
      else if (arr[idx]) { arr[idx].count = s.count; if (s.item_stack_id !== undefined) arr[idx].stack_id = s.item_stack_id }
    }
    if (ct === 'hotbar' || ct === 'inventory' || ct === 'hotbar_and_inventory') set(b.inventory, s.slot)
    else if (this.open && !/crafting|creative|cursor|offhand|armor/.test(ct || '')) set(this.open.slots, s.slot)
  }

  onCraftingData (p) {
    this.recipes.clear()
    const reg = (r, shaped) => {
      const out = r.output && r.output[0]
      if (!out || !out.network_id) return
      const it = this.bot.registry.items[out.network_id]
      if (!it) return
      const name = it.name.replace(/^minecraft:/, '')
      const rec = { shaped, networkId: r.network_id, width: r.width || 1, height: r.height || 1, block: r.block || 'crafting_table', input: (r.input || []).filter(i => i && i.type === 'valid'), rawInput: r.input || [], output: out, outputName: name, outputCount: out.count || 1 }
      if (!this.recipes.has(name)) this.recipes.set(name, [])
      this.recipes.get(name).push(rec)
    }
    for (const r of p.shaped_recipes || []) reg(r, true)
    for (const r of p.shapeless_recipes || []) reg(r, false)
    log.info(`[craft] ${this.recipes.size} craftable item types loaded`)
  }

  nm (item) { return this.bot.itemName(item) }
  ingOk (name, ing) {
    if (!name || !ing || ing.type !== 'valid') return false
    if (ing.descriptor_type === 'name') return name === String(ing.name || '').replace(/^minecraft:/, '').replace(/:\d+$/, '')
    if (ing.descriptor_type === 'item_tag') { const f = TAGS[ing.tag]; return f ? f(name) : name.includes(String(ing.tag || '').replace(/^minecraft:/, '')) }
    return false
  }

  counts () {
    const t = {}
    for (const it of this.bot.inventory.slice(0, 36)) { const n = this.nm(it); if (n) t[n] = (t[n] || 0) + (it.count || 1) }
    return t
  }

  canCraft (rec, times = 1) {
    const t = this.counts()
    for (let k = 0; k < times; k++) for (const ing of rec.input) {
      const need = ing.count || 1
      const c = Object.keys(t).find(n => t[n] >= need && this.ingOk(n, ing))
      if (!c) return false
      t[c] -= need
    }
    return true
  }

  req (actions, timeout = 1500, id = null) {
    const reqId = id ?? (this.reqId -= 2)
    return new Promise(res => {
      const timer = setTimeout(() => { this.pending.delete(reqId); res({ request_id: reqId, status: 'timeout' }) }, timeout)
      this.pending.set(reqId, r => { clearTimeout(timer); res(r) })
      this.bot.client.queue('item_stack_request', { requests: [{ request_id: reqId, actions, custom_names: [], cause: -1 }] })
    })
  }

  waitOpen (ms = 2500) {
    if (this.open) return Promise.resolve(this.open)
    return new Promise(res => {
      const t = setTimeout(() => { const i = this.waiters.indexOf(f); if (i >= 0) this.waiters.splice(i, 1); res(null) }, ms)
      const f = c => { clearTimeout(t); res(c) }
      this.waiters.push(f)
    })
  }

  async openInventory () {
    if (this.open) return this.open
    this.bot.client.queue('interact', { action_id: 'open_inventory', target_entity_id: this.bot.runtimeId, has_position: false })
    return this.waitOpen(1500)
  }

  async openBlock (pos, signal) {
    await this.close()
    if (!this.bot.canReach(pos, 4.5)) await this.bot.goto(pos, 3, { signal, timeoutMs: 20000 })
    await this.bot.useBlock(pos)
    const c = await this.waitOpen(3000)
    if (c) await sleep(250)
    else log.info(`[open] failed ${JSON.stringify(pos)} block=${(this.bot.world.getBlock(pos) || {}).name} rid=${this.bot.world.runtimeIdOf(pos)} recv=${(this.bot._recv || []).join(',')}`)
    return c
  }

  async close () {
    if (!this.open) return
    this.bot.client.queue('container_close', { window_id: this.open.windowId, window_type: this.open.windowType, server: false })
    this.open = null
    await sleep(120)
  }

  // ───── generic moves between player inventory and the open container ─────
  src (slot) { return { slot_type: { container_id: slot < 9 ? 'hotbar' : 'inventory' }, slot, stack_id: (this.bot.inventory[slot] && this.bot.inventory[slot].stack_id) || 0 } }

  async put (match, count = 64, destType = 'container', destSlot = null) {
    if (!this.open) return 0
    const test = typeof match === 'function' ? match : (n => n === match || match === 'all')
    let moved = 0
    for (let s = 0; s < 36 && moved < count; s++) {
      const it = this.bot.inventory[s]
      if (!it || !test(this.nm(it))) continue
      const n = Math.min(it.count || 1, count - moved)
      let d = destSlot
      if (d === null) {
        d = -1
        for (let i = 0; i < this.open.slots.length; i++) if (!this.open.slots[i]) { d = i; break }
        // merge with same item stack if possible
        for (let i = 0; i < this.open.slots.length; i++) { const o = this.open.slots[i]; if (o && o.network_id === it.network_id && (o.count || 1) < 64) { d = i; break } }
        if (d < 0) break
      }
      const dst = this.open.slots[d]
      const r = await this.req([{ type_id: 'place', legacy_type_id: 1, count: n, source: this.src(s), destination: { slot_type: { container_id: destType }, slot: d, stack_id: (dst && dst.stack_id) || 0 } }], 1500)
      if (r.status !== 'ok') { log.info('[container] put rejected ' + r.status); break }
      moved += n
      if (!this.open.slots[d]) this.open.slots[d] = { ...it, count: n }
    }
    return moved
  }

  freeInvSlot () { for (let i = 9; i < 36; i++) if (!this.bot.inventory[i]) return i; for (let i = 0; i < 9; i++) if (!this.bot.inventory[i]) return i; return -1 }

  async take (slot, count = 64, srcType = 'container') {
    if (!this.open) return 0
    const it = this.open.slots[slot]
    if (!it) return 0
    const n = Math.min(count, it.count || 1)
    let d = -1
    for (let i = 0; i < 36; i++) { const o = this.bot.inventory[i]; if (o && o.network_id === it.network_id && (o.count || 1) + n <= 64) { d = i; break } }
    if (d < 0) d = this.freeInvSlot()
    if (d < 0) return 0
    const dst = this.bot.inventory[d]
    const r = await this.req([{ type_id: 'place', legacy_type_id: 1, count: n, source: { slot_type: { container_id: srcType }, slot, stack_id: it.stack_id || 0 }, destination: { slot_type: { container_id: d < 9 ? 'hotbar' : 'inventory' }, slot: d, stack_id: (dst && dst.stack_id) || 0 } }], 1500)
    if (r.status !== 'ok') { log.info('[container] take rejected ' + r.status); return 0 }
    if (!dst) this.bot.inventory[d] = { ...it, count: n }
    else dst.count = (dst.count || 1) + n
    if ((it.count || 1) <= n) this.open.slots[slot] = null; else it.count -= n
    this.bot.emit('inventory')
    return n
  }

  view () {
    if (!this.open) return null
    const out = []
    this.open.slots.forEach((it, i) => { if (it) out.push(`${i}:${this.nm(it)}x${it.count}`) })
    return { type: this.open.windowType, items: out }
  }

  // ───── crafting ─────
  recipeFor (name) { return this.recipes.get(String(name).replace(/^minecraft:/, '')) || [] }
  needsTable (name) { const l = this.recipeFor(name); return l.length > 0 && !l.some(r => r.width <= 2 && r.height <= 2) }

  async craft (name, times = 1) {
    const clean = String(name).replace(/^minecraft:/, '')
    const list = this.recipeFor(clean)
    if (!list.length) return { ok: false, reason: 'unknown_recipe' }
    const needs3 = !list.some(r => r.width <= 2 && r.height <= 2)
    let openedHere = false
    if (!this.open && !needs3) { await this.openInventory(); openedHere = true }
    let crafted = 0; let reason = 'missing_ingredients'
    const b = this.bot
    try {
      for (let t = 0; t < times; t++) {
        const bench = !!this.open && this.open.windowType !== 'inventory'
        const rec = list.find(r => (bench || (r.width <= 2 && r.height <= 2)) && this.canCraft(r))
        if (!rec) break
        const outCount = rec.outputCount
        let dest = -1
        for (let i = 0; i < 36; i++) { const it = b.inventory[i]; if (it && this.nm(it) === clean && (it.count || 1) + outCount <= 64) { dest = i; break } }
        if (dest < 0) dest = this.freeInvSlot()
        if (dest < 0) { reason = 'inventory_full'; break }
        const base = bench ? 32 : 28; const cols = bench ? 3 : 2
        const placements = []
        if (rec.shaped && rec.rawInput.length === rec.width * rec.height) {
          rec.rawInput.forEach((ing, idx) => { if (!ing || ing.type !== 'valid' || ing.descriptor_type === 'empty') return; placements.push({ ing, g: base + Math.floor(idx / rec.width) * cols + (idx % rec.width) }) })
        } else rec.input.forEach((ing, k) => placements.push({ ing, g: base + k }))
        const sids = []; let err = null
        for (const { ing, g } of placements) {
          const need = ing.count || 1
          let cs = -1
          for (let s = 0; s < 36; s++) { const it = b.inventory[s]; if (it && (it.count || 1) >= need && this.ingOk(this.nm(it), ing)) { cs = s; break } }
          if (cs < 0) { err = 'missing_ingredients'; break }
          const srcItem = b.inventory[cs]; const sc = cs < 9 ? 'hotbar' : 'inventory'
          const mkReq = (sid0) => [{ type_id: 'place', legacy_type_id: 1, count: need, source: sid0 ? { ...this.src(cs), stack_id: 0 } : this.src(cs), destination: { slot_type: { container_id: 'crafting_input' }, slot: g, stack_id: 0 } }]
          let mv = await this.req(mkReq(false), 1500)
          if (mv.status !== 'ok') { log.info(`[craft] place rejected (${JSON.stringify(mv.status)}) stack_id=${srcItem.stack_id} hasId=${srcItem.has_stack_id}; retry with 0`); mv = await this.req(mkReq(true), 1500) }
          if (mv.status !== 'ok') { err = 'server_rejected:' + mv.status; break }
          const si = mv.containers && mv.containers.find(c => c.slot_type.container_id === sc)
          const sinfo = si && si.slots.find(x => x.slot === cs)
          if (sinfo) { if (sinfo.count === 0) b.inventory[cs] = null; else if (b.inventory[cs]) { b.inventory[cs].count = sinfo.count; if (sinfo.item_stack_id !== undefined) b.inventory[cs].stack_id = sinfo.item_stack_id } } else { srcItem.count -= need; if (srcItem.count <= 0) b.inventory[cs] = null }
          const gi = mv.containers && mv.containers.find(c => c.slot_type.container_id === 'crafting_input')
          const gs = gi && gi.slots.find(x => x.slot === g)
          sids.push({ g, sid: (gs && gs.item_stack_id) ?? srcItem.stack_id ?? 0, count: need })
        }
        if (err) { reason = err; break }
        const reqId = (this.reqId -= 2)
        const dc = dest < 9 ? 'hotbar' : 'inventory'; const ex = b.inventory[dest]
        const resp = await this.req([
          { type_id: 'craft_recipe', legacy_type_id: 12, recipe_network_id: rec.networkId, times_crafted: 1 },
          ...sids.map(({ g, sid, count }) => ({ type_id: 'consume', legacy_type_id: 5, count, source: { slot_type: { container_id: 'crafting_input' }, slot: g, stack_id: sid } })),
          { type_id: 'place', legacy_type_id: 1, count: outCount, source: { slot_type: { container_id: 'creative_output' }, slot: 50, stack_id: reqId }, destination: { slot_type: { container_id: dc }, slot: dest, stack_id: (ex && ex.stack_id) || 0 } }
        ], 2000, reqId)
        if (resp.status !== 'ok') { reason = 'server_rejected:' + resp.status; break }
        const oc = resp.containers && resp.containers.find(c => c.slot_type.container_id === dc)
        const oi = oc && oc.slots.find(x => x.slot === dest)
        if (ex) { ex.count = (oi && oi.count) ?? ((ex.count || 0) + outCount); if (oi && oi.item_stack_id !== undefined) ex.stack_id = oi.item_stack_id } else b.inventory[dest] = { network_id: rec.output.network_id, count: (oi && oi.count) ?? outCount, metadata: rec.output.metadata ?? 0, has_stack_id: true, stack_id: (oi && oi.item_stack_id) ?? Math.abs(resp.request_id), block_runtime_id: rec.output.block_runtime_id ?? 0, extra: { has_nbt: 0, can_place_on: [], can_destroy: [] } }
        crafted += outCount
        b.emit('inventory')
      }
    } finally { if (openedHere) await this.close() }
    return crafted > 0 ? { ok: true, crafted, item: clean } : { ok: false, reason }
  }

  // ───── smelting in an opened furnace/blast_furnace/smoker ─────
  async smeltOpen (inputName, count, signal) {
    if (!this.open) return { ok: false, reason: 'not_open' }
    const isTypeOk = /furnace|smoker/.test(String(this.open.windowType))
    if (!isTypeOk) return { ok: false, reason: 'not_a_furnace:' + this.open.windowType }
    const b = this.bot
    let fuel = FUELS.find(f => b.findSlot(n => n === f) >= 0)
    if (!fuel) return { ok: false, reason: 'no_fuel' }
    const inSlot = b.findSlot(n => n === inputName)
    if (inSlot < 0) return { ok: false, reason: 'no_input' }
    const n = Math.min(count, b.inventory[inSlot].count || 1)
    const fuelNeeded = Math.max(1, Math.ceil(n / (fuel === 'coal' || fuel === 'charcoal' ? 8 : fuel.endsWith('_log') ? 1.5 : 1.5)))
    const moved1 = await this.put(inputName, n, 'furnace_ingredient', 0)
    const moved2 = await this.put(fuel, fuelNeeded, 'furnace_fuel', 1)
    if (!moved1 || !moved2) return { ok: false, reason: 'could_not_load:' + moved1 + '/' + moved2 }
    const t0 = Date.now(); let got = 0
    while (!(signal && signal.aborted) && Date.now() - t0 < n * 11000 + 6000 && got < n) {
      await sleep(2500)
      const out = this.open && this.open.slots[2]
      if (out) got += await this.take(2, out.count || 1, 'furnace_output')
    }
    return { ok: got > 0, got }
  }

  // ───── equipment ─────
  async equipBestArmor () {
    const b = this.bot; let n = 0
    b.armor = b.armor || [null, null, null, null]
    for (const [piece, idx] of Object.entries(ARMOR_SLOTS)) {
      const curName = this.nm(b.armor[idx]) || ''
      const curTier = ARMOR_TIERS.findIndex(t => curName.startsWith(t + '_'))
      const lim = curTier >= 0 ? curTier : ARMOR_TIERS.length
      for (let t = 0; t < lim; t++) {
        const target = `${ARMOR_TIERS[t]}_${piece}`
        const s = b.findSlot(x => x === target)
        if (s < 0) continue
        const item = b.inventory[s]; const cur = b.armor[idx]
        const action = { type_id: cur ? 'swap' : 'place', legacy_type_id: cur ? 2 : 1, ...(cur ? {} : { count: 1 }), source: this.src(s), destination: { slot_type: { container_id: 'armor' }, slot: idx, stack_id: (cur && cur.stack_id) || 0 } }
        const r = await this.req([action], 800)
        if (r.status === 'ok') { b.armor[idx] = item; b.inventory[s] = cur || null; n++ }
        break
      }
    }
    return n
  }

  async equipBestWeapon () {
    for (const w of WEAPONS) { if (this.bot.findSlot(x => x === w) >= 0) return this.bot.equip(w) }
    return -1
  }
}

Containers.SMELT = SMELT
Containers.FUELS = FUELS
module.exports = Containers
