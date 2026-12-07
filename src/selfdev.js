// Self-development: Redmin can write NEW skills (JavaScript) when it lacks a capability, save them, and reuse them.
// Skills run in a locked-down vm: no require/process/fs/network; only the `api` below (all inner-realm wrappers).
const vm = require('vm')
const fs = require('fs')
const path = require('path')
const log = require('./log')

const BAD = /\b(require|process|global|globalThis|import|eval|Function|constructor|__proto__|prototype|child_process|fs|fetch|XMLHttpRequest|WebSocket|Buffer|Reflect|Proxy|setInterval|setTimeout|Worker)\b/
const INFINITE = /while\s*\(\s*(true|1)\s*\)|for\s*\(\s*;\s*;\s*\)/

const BOOT = `(function (__call) {
  const call = (n, a) => new Promise(res => __call(n, JSON.stringify(a === undefined ? {} : a), res)).then(s => { try { return JSON.parse(s) } catch (e) { return s } })
  globalThis.api = Object.freeze({
    tool: (name, args) => call('tool', { name, args: args || {} }),
    sleep: (ms) => call('sleep', { ms: Math.min(Number(ms) || 0, 30000) }),
    info: () => call('info'),
    say: (text) => call('say', { text: String(text) }),
    blockAt: (x, y, z) => call('blockAt', { x, y, z }),
    findBlocks: (name, radius) => call('findBlocks', { name, radius }),
    entities: () => call('entities'),
    pos: () => call('pos'),
    log: (t) => call('log', { t: String(t) })
  })
})`

class SelfDev {
  constructor (controller) {
    this.c = controller
    this.dir = path.join(controller.cfg.dataFolder || '.', 'skills')
    this.skills = new Map()
    try { fs.mkdirSync(this.dir, { recursive: true }); for (const f of fs.readdirSync(this.dir)) if (f.endsWith('.json')) { const s = JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf8')); this.skills.set(s.name, s) } } catch (e) {}
  }

  list () { return [...this.skills.values()].map(s => `${s.name}: ${s.description}`) }

  learn (name, description, code) {
    name = String(name || '').toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 40)
    if (!name || !code) return { ok: false, reason: 'need name and code' }
    if (BAD.test(code)) return { ok: false, reason: 'code uses a forbidden word (' + BAD.exec(code)[0] + ')' }
    if (INFINITE.test(code)) return { ok: false, reason: 'unbounded loop; use a counter and await api.sleep' }
    if (code.length > 6000) return { ok: false, reason: 'too long' }
    try { new vm.Script('(async (api, args) => {' + code + '\n})') } catch (e) { return { ok: false, reason: 'syntax error: ' + e.message } }
    const s = { name, description: String(description || '').slice(0, 160), code, at: Date.now() }
    this.skills.set(name, s)
    try { fs.writeFileSync(path.join(this.dir, name + '.json'), JSON.stringify(s, null, 2)) } catch (e) {}
    return { ok: true, name }
  }

  forget (name) { this.skills.delete(name); try { fs.unlinkSync(path.join(this.dir, name + '.json')) } catch (e) {} }

  async run (name, args, ctx) {
    const s = this.skills.get(name)
    if (!s) return { ok: false, reason: 'unknown skill ' + name }
    const c = this.c
    const Tools = require('./tools')
    const run = { aborted: false }
    c.skillRun = run
    let calls = 0
    const deadline = Date.now() + 5 * 60000
    const host = async (n, json, done) => {
      let out
      try {
        if (run.aborted || Date.now() > deadline || ++calls > 3000) throw new Error('skill stopped')
        const a = JSON.parse(json)
        const b = c.bot
        if (n === 'tool') {
          if (a.name === 'learn_skill' || a.name === 'run_skill') throw new Error('not allowed inside skills')
          out = await Tools.run(c, a.name, a.args || {}, ctx)
          await new Promise(r => setTimeout(r, 200))
          while (c.task && !run.aborted && Date.now() < deadline) await new Promise(r => setTimeout(r, 400))
        } else if (n === 'sleep') { await new Promise(r => setTimeout(r, a.ms)); out = 'ok' }
        else if (n === 'info') out = c.state()
        else if (n === 'say') { b.chat(String(a.text).slice(0, 200)); out = 'ok' }
        else if (n === 'blockAt') { const x = b.world.getBlock({ x: Math.floor(a.x), y: Math.floor(a.y), z: Math.floor(a.z) }); out = x ? x.name : 'unloaded' }
        else if (n === 'findBlocks') { const re = new RegExp('^' + String(a.name).replace(/[^a-z_*]/gi, '').replace(/\*/g, '.*') + '$'); out = b.world.findBlocks(b.pos, nm => re.test(nm), Math.min(a.radius || 16, 48), 20).map(p => `${p.x},${p.y},${p.z}`) }
        else if (n === 'entities') out = [...b.mobs.values()].filter(m => m.pos.distanceTo(b.pos) < 48).slice(0, 40).map(m => ({ type: m.type, x: Math.floor(m.pos.x), y: Math.floor(m.pos.y), z: Math.floor(m.pos.z) }))
        else if (n === 'pos') out = { x: b.pos.x, y: b.pos.y, z: b.pos.z }
        else if (n === 'log') { log.info('[skill ' + name + '] ' + a.t); out = 'ok' }
      } catch (e) { out = 'ERROR: ' + e.message }
      try { done(JSON.stringify(out === undefined ? null : out)) } catch (e) {}
    }
    const sandbox = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } })
    try {
      vm.runInContext(BOOT, sandbox, { timeout: 500 })(host)
      const fn = vm.runInContext('(async (api, args) => {' + s.code + '\n})', sandbox, { timeout: 500 })
      const api = vm.runInContext('globalThis.api', sandbox)
      let tm
      const result = await Promise.race([fn(api, args || {}), new Promise((_, rej) => { tm = setTimeout(() => rej(new Error('skill timeout')), 5 * 60000) })]).finally(() => clearTimeout(tm))
      return { ok: true, result: typeof result === 'object' ? JSON.stringify(result) : String(result) }
    } catch (e) { return { ok: false, reason: e.message } } finally { run.aborted = true; if (c.skillRun === run) c.skillRun = null }
  }
}

module.exports = SelfDev
