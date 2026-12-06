// Entry point: config, 24x7 reconnect loop, and a tiny web server (needed by free hosts
// + uptime pingers, and shows live status/logs in the browser).
const fs = require('fs')
const path = require('path')
const http = require('http')
loadEnv(path.join(__dirname, '..', '.env'))
const Bot = require('./bot')
const Controller = require('./controller')
const log = require('./log')

const env = process.env
let fileKey = ''
try { fileKey = require('fs').readFileSync(require('path').join(__dirname, 'ai.key'), 'utf8').trim() } catch (e) {}
if (!env.AI_API_KEY && fileKey) env.AI_API_KEY = fileKey
const cfg = {
  host: env.MC_HOST || 'paid34.skilloraclouds.com',
  port: parseInt(env.MC_PORT || '25589'),
  username: env.BOT_NAME || 'Redmin',
  version: env.MC_VERSION || '1.26.60',
  offline: !/^(0|false|no)$/i.test(env.OFFLINE_MODE || 'true'),
  raknetBackend: env.RAKNET_BACKEND || ((env.TRANSPORT || 'nethernet').toLowerCase() === 'nethernet' ? 'tcpframe' : pickRaknet()),
  authFolder: path.resolve(env.AUTH_FOLDER || path.join(__dirname, '..', 'auth')),
  dataFolder: path.resolve(env.DATA_FOLDER || path.join(__dirname, '..', 'data')),
  aiKey: env.AI_API_KEY || '',
  aiBaseUrl: env.AI_BASE_URL || (/^(AQ\.|AIza)/.test(env.AI_API_KEY || '') ? 'https://generativelanguage.googleapis.com/v1beta/openai' : 'https://api.groq.com/openai/v1'),
  aiModel: env.AI_MODEL || (/^(AQ\.|AIza)/.test(env.AI_API_KEY || '') ? 'gemini-3.5-flash-lite' : 'openai/gpt-oss-120b'),
  base: (env.BASE_COORDS || '18,64,-94').split(',').map(Number),
  exploreMinutes: parseFloat(env.EXPLORE_MINUTES || '5'),
  owners: (env.OWNERS || 'RedshotOG').toLowerCase().split(',').map(s => s.trim()).filter(Boolean),
  protect: !/^(0|false|no)$/i.test(env.PROTECT || 'true'),
  invisible: /^(1|true|yes)$/i.test(env.INVISIBLE || 'false'),
  cheatTools: !/^(0|false|no)$/i.test(env.CHEAT_TOOLS || 'true'),
  autonomy: !/^(0|false|no)$/i.test(env.AUTONOMY || 'true'),
  autonomyMinutes: parseFloat(env.AUTONOMY_MINUTES || '4'),
  chatMode: env.CHAT_MODE || 'smart', // smart | mention | all
  nicknames: (env.BOT_NICKNAMES || 'redmin').toLowerCase().split(',').map(s => s.trim()),
  ignore: (env.IGNORE_PLAYERS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean),
  autoGather: !/^(0|false|no)$/i.test(env.AUTO_GATHER || 'true'),
  stockTarget: parseInt(env.STOCK_TARGET || '128'),
  greet: '',
  greetPlayers: false
}

// Restore Xbox login cache from env (for hosts that wipe the disk on restart)
if (env.AUTH_CACHE_B64) {
  try {
    const files = JSON.parse(Buffer.from(env.AUTH_CACHE_B64, 'base64').toString('utf8'))
    fs.mkdirSync(cfg.authFolder, { recursive: true })
    for (const [name, content] of Object.entries(files)) {
      const p = path.join(cfg.authFolder, path.basename(name))
      if (!fs.existsSync(p)) fs.writeFileSync(p, content)
    }
    log.info('Restored login cache from AUTH_CACHE_B64')
  } catch (e) { log.warn('AUTH_CACHE_B64 invalid:', e.message) }
}

// ── NetherNet bridge (Bedrock 26.60+ servers only speak NetherNet) ──
const TRANSPORT = (env.TRANSPORT || 'nethernet').toLowerCase()
let bridgeProc = null
const target = { host: cfg.host, port: cfg.port }
if (TRANSPORT === 'nethernet') {
  const { spawn } = require('child_process')
  const bin = bridgeBinary()
  if (!bin) {
    log.error('Bridge binary nahi mila (bin/ folder). run.sh use karo, wo khud download karta hai.')
  } else {
    const local = env.BRIDGE_LOCAL || '127.0.0.1:19140'
    const startBridge = () => {
      bridgeProc = spawn(bin, ['-remote', `http://${cfg.host}:${cfg.port}`, '-local', local], { stdio: ['ignore', 'pipe', 'pipe'] })
      const pipe = (d) => String(d).split('\n').filter(Boolean).forEach(l => log.info(l.replace(/^\d\d:\d\d:\d\d /, '')))
      bridgeProc.stdout.on('data', pipe); bridgeProc.stderr.on('data', pipe)
      bridgeProc.on('exit', (c) => { log.warn('bridge exited', c, '- restarting in 5s'); setTimeout(startBridge, 5000) })
    }
    startBridge()
    cfg.host = local.split(':')[0]; cfg.port = parseInt(local.split(':')[1])
    log.info(`NetherNet mode: bot -> bridge ${local} -> ${target.host}:${target.port}`)
  }
}
process.on('exit', () => { try { bridgeProc?.kill() } catch (e) {} })

function bridgeBinary () {
  const fs2 = require('fs')
  const plat = process.platform === 'android' ? 'android' : process.platform === 'win32' ? 'win' : 'linux'
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  const name = `redmin-bridge-${plat}-${arch}${plat === 'win' ? '.exe' : ''}`
  const candidates = [env.BRIDGE_BIN, path.join(__dirname, '..', 'bin', name)].filter(Boolean)
  if (plat === 'android') candidates.push(path.join(__dirname, '..', 'bin', 'redmin-bridge-linux-arm64'))
  for (const c of candidates) if (fs2.existsSync(c)) { try { fs2.chmodSync(c, 0o755) } catch (e) {} return c }
  return null
}

let bot = null; let controller = null
let reconnectDelay = 5000
let lastMsaCode = null
const startedAt = Date.now()
let connects = 0

function start () {
  connects++
  bot = new Bot(cfg)
  controller = new Controller(bot, cfg)
  bot.on('msa_code', (d) => { lastMsaCode = d })
  bot.on('spawn', () => { reconnectDelay = 5000; lastMsaCode = null })
  bot.once('end', (reason) => {
    controller.shutdown()
    const wait = reconnectDelay
    reconnectDelay = Math.min(reconnectDelay * 2, 120000)
    log.warn(`Reconnecting in ${wait / 1000}s...`)
    setTimeout(start, wait)
  })
  bot.connect().catch(e => { log.error('connect failed', e.message); bot.onClose('connect_failed') })
}

// Web server: health check + status page
const server = http.createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200); return res.end('ok') }
  const s = controller ? controller.state() : {}
  const esc = (x) => String(x).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
  res.end(`<!doctype html><meta name=viewport content="width=device-width"><meta http-equiv=refresh content=10>
<title>${esc(cfg.username)}</title><body style="font-family:monospace;background:#111;color:#eee;padding:12px">
<h2>🤖 ${esc(cfg.username)} — ${bot?.spawned ? '🟢 ONLINE' : '🔴 offline/connecting'}</h2>
${lastMsaCode ? `<h3 style="color:#ff0">LOGIN NEEDED: open <a style="color:#0ff" href="${esc(lastMsaCode.verification_uri)}">${esc(lastMsaCode.verification_uri)}</a> and enter code <b>${esc(lastMsaCode.user_code)}</b></h3>` : ''}
<p>Server: ${esc(cfg.host)}:${cfg.port} · uptime ${Math.round((Date.now() - startedAt) / 60000)} min · connects ${connects} · AI: ${cfg.aiKey ? esc(cfg.aiModel) : 'OFF (keyword mode)'}</p>
<pre>${esc(JSON.stringify(s, null, 2))}</pre><h3>Logs</h3><pre style="white-space:pre-wrap">${esc(log.recent().reverse().join('\n'))}</pre>`)
})
server.listen(parseInt(env.PORT || '3000'), () => log.info('Status page on port', env.PORT || 3000))

process.on('uncaughtException', e => log.error('uncaught', e.stack || e))
process.on('unhandledRejection', e => log.error('unhandled', e?.stack || e))

setTimeout(start, TRANSPORT === 'nethernet' ? 3000 : 0)

// Auto-update: if the code on GitHub changes, exit so run.sh pulls it and restarts
if (!/^(0|false|no)$/i.test(env.AUTO_UPDATE || 'true')) {
  const { execSync } = require('child_process')
  const root = path.join(__dirname, '..')
  const git = (c) => execSync('git ' + c, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  setInterval(() => {
    try {
      git('fetch -q origin')
      const local = git('rev-parse HEAD'); const remote = git('rev-parse @{u}')
      if (local !== remote) { log.warn('New update on GitHub - restarting to apply it'); bot?.quit(); setTimeout(() => process.exit(0), 1500) }
    } catch (e) { /* not a git checkout or offline */ }
  }, 5 * 60 * 1000)
}

// Optional time limit (used by the GitHub test workflow)
if (env.RUN_MINUTES) setTimeout(() => { log.info('RUN_MINUTES reached, exiting'); bot?.quit(); setTimeout(() => process.exit(0), 1000) }, parseFloat(env.RUN_MINUTES) * 60000)

function pickRaknet () { return require('./raknet-select').pick() }

function loadEnv (file) {
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '')
    }
  } catch (e) {}
}
