// Diagnose: kya server UDP pe reply kar raha hai? (dono RakNet backends se ping)
require('../src/raknet-shim')
const dns = require('dns').promises
const host = process.env.MC_HOST || 'paid34.skilloraclouds.com'
const port = parseInt(process.env.MC_PORT || '25589')
;(async () => {
  let ip = host
  try { ip = (await dns.lookup(host, { family: 4 })).address } catch (e) { console.log('DNS FAIL:', e.code, '- internet/DNS check karo'); process.exit(1) }
  console.log('Host', host, '->', ip, 'port', port)
  const backends = require('../src/raknet-select').nativeNodeOk() ? ['raknet-node', 'jsp-raknet'] : ['jsp-raknet']
  console.log('Platform', process.platform, process.arch, '-> backends', backends.join(', '))
  for (const backend of backends) {
    try {
      const { RakClient } = require('bedrock-protocol/src/rak')(backend)
      const c = new RakClient({ host: ip, port })
      const res = await Promise.race([c.ping(), new Promise((_, r) => setTimeout(() => r(new Error('no reply in 8s')), 8000))])
      console.log(`[${backend}] PONG:`, String(res))
    } catch (e) { console.log(`[${backend}] FAIL:`, e.message) }
  }
  process.exit(0)
})()
