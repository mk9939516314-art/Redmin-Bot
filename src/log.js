const DEBUG = /^(1|true|yes)$/i.test(process.env.DEBUG_BOT || '')
const ts = () => new Date().toISOString().slice(11, 19)
const lines = []
function push (lvl, args) {
  const s = `[${ts()}] ${lvl} ` + args.map(a => typeof a === 'string' ? a : (a && a.toString && a.constructor?.name === 'Vec3') ? a.toString() : JSON.stringify(a, (k, v) => typeof v === 'bigint' ? v.toString() : v)).join(' ')
  lines.push(s); if (lines.length > 300) lines.shift()
  return s
}
module.exports = {
  info: (...a) => console.log(push('INFO ', a)),
  warn: (...a) => console.warn(push('WARN ', a)),
  error: (...a) => console.error(push('ERROR', a)),
  debug: (...a) => { const s = push('DEBUG', a); if (DEBUG) console.log(s) },
  recent: () => lines.slice(-120)
}
