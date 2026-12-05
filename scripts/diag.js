// Full diagnostic: Java (TCP) ping + Bedrock (UDP) ping on common ports
const dns = require('dns').promises
const net = require('net')
const host = process.env.MC_HOST || 'paid34.skilloraclouds.com'
const port = parseInt(process.env.MC_PORT || '25589')
const t = (p, ms, m) => Promise.race([p, new Promise((_, r) => setTimeout(() => r(new Error(m || 'timeout')), ms))])
;(async () => {
  const ip = (await dns.lookup(host, { family: 4 })).address
  console.log('HOST', host, ip)
  // TCP open?
  for (const p of [port, 25565]) {
    await t(new Promise((res, rej) => { const s = net.connect(p, ip, () => { s.destroy(); res() }); s.on('error', rej) }), 6000)
      .then(() => console.log(`TCP ${p}: OPEN`)).catch(e => console.log(`TCP ${p}: closed (${e.message})`))
  }
  // Java status ping
  try {
    const mc = require('minecraft-protocol')
    for (const p of [port, 25565]) {
      await t(mc.ping({ host: ip, port: p }), 8000).then(r => console.log(`JAVA PING ${p}:`, JSON.stringify({ version: r.version, players: r.players && { online: r.players.online, max: r.players.max }, motd: r.description })))
        .catch(e => console.log(`JAVA PING ${p}: fail (${e.message})`))
    }
  } catch (e) { console.log('minecraft-protocol missing', e.message) }
  // Bedrock ping
  for (const p of [port, 19132, 19133, port + 1]) {
    try {
      const { RakClient } = require('bedrock-protocol/src/rak')('jsp-raknet')
      const c = new RakClient({ host: ip, port: p })
      const r = await t(c.ping(), 6000)
      console.log(`BEDROCK PING ${p}: ${String(r)}`)
    } catch (e) { console.log(`BEDROCK PING ${p}: fail (${e.message})`) }
  }
  process.exit(0)
})()
