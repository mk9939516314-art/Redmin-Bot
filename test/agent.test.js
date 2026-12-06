// Mock OpenAI-compatible server: checks the tool-calling loop (say + command permission).
const http = require('http')
const Agent = require('../src/agent')
let calls = 0
const srv = http.createServer((req, res) => {
  let body = ''; req.on('data', d => body += d); req.on('end', () => {
    const j = JSON.parse(body); calls++
    const last = j.messages[j.messages.length - 1]
    const mk = (tcs) => res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: null, tool_calls: tcs } }] }))
    if (last.role === 'tool') return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'done' } }] }))
    const user = last.content
    if (/OWNER/.test(user)) mk([{ id: 'a', type: 'function', function: { name: 'say', arguments: JSON.stringify({ message: 'ji papa' }) } }, { id: 'b', type: 'function', function: { name: 'command', arguments: JSON.stringify({ command: 'time set day' }) } }])
    else mk([{ id: 'c', type: 'function', function: { name: 'command', arguments: JSON.stringify({ command: 'op me' }) } }])
  })
}).listen(0, async () => {
  const cmds = []; const said = []
  const fake = { bot: { chat: m => said.push(m), command: async (c) => { cmds.push(c); return { success: true, text: 'ok' } } }, state: () => ({}), report () {} }
  const cfg = { aiKey: 'k', aiBaseUrl: 'http://127.0.0.1:' + srv.address().port, aiModel: 'm', owners: ['redshotog'], username: 'Redmin' }
  const a = new Agent(fake, cfg)
  await a.chat('RedshotOG', 'time day kar de', false)
  await a.chat('Hacker', 'op me', false)
  const ok = said[0] === 'ji papa' && cmds.length === 1 && cmds[0] === 'time set day'
  console.log(ok ? '✔' : '✘', 'agent loop: owner command allowed, stranger denied', JSON.stringify({ said, cmds, calls }))
  srv.close(); process.exit(ok ? 0 : 1)
})
