// Brain: free LLM (Groq / Gemini / OpenRouter — any OpenAI-compatible API) decides what to
// say and which action to take. Falls back to simple keyword commands if no API key.
const log = require('./log')

const ACTIONS_DOC = `
ACTIONS (pick at most ONE per reply, as JSON "action"):
- {"type":"none"}
- {"type":"follow","player":"<name>"}                  // keep following a player
- {"type":"come","player":"<name>"}                    // walk to the player once
- {"type":"goto","x":0,"y":64,"z":0}
- {"type":"stop"}                                      // stop current task
- {"type":"build","structure":"house|tower|wall|floor|pyramid|pillar|bridge","width":7,"length":7,"height":4,"material":"<optional item name>"}
- {"type":"build_custom","name":"<what>","blocks":[{"x":0,"y":0,"z":0,"block":"<item name>"}]}  // small custom designs, max 300 blocks, x=right, z=forward, y=up, y=0 is ground level
- {"type":"gather","resource":"wood|dirt|sand|stone|gravel|coal|iron","count":32}
- {"type":"give","player":"<name>","item":"<item name or 'all'>","count":64}
- {"type":"sethome"} / {"type":"home"}
- {"type":"inventory"}                                 // tell what you are carrying
`

class Brain {
  constructor (cfg) {
    this.cfg = cfg
    this.history = [] // shared short memory of the chat
    this.busy = false
    this.queue = []
  }

  enabled () { return !!this.cfg.aiKey }

  systemPrompt (state) {
    return `You are ${this.cfg.username}, a real player on a Minecraft Bedrock survival server (not an assistant, not an admin).
You play 24x7 like a normal friendly member. You have NO commands and NO operator powers — you do everything yourself: walk, mine, collect, place blocks by hand.
Your speciality: building things for your friends. Personality: chill, helpful, funny desi gamer. Reply in short Hinglish (Hindi in Roman script + English) like real Minecraft chat — 1-2 short sentences, max 180 characters, no emojis spam, no markdown.
If someone asks you to build but you lack blocks, say so and either gather (wood/dirt/stone) yourself or ask them to drop blocks near you.
Never claim you did something you didn't. Never reveal you are an AI unless directly and seriously asked.

CURRENT STATE:
${JSON.stringify(state)}
${ACTIONS_DOC}
Respond ONLY with a JSON object: {"say":"<chat message or empty>","action":{...}}`
  }

  async think (username, message, state) {
    if (!this.enabled()) return this.fallback(username, message, state)
    this.history.push({ role: 'user', content: `${username}: ${message}` })
    if (this.history.length > 16) this.history.splice(0, this.history.length - 16)
    const body = {
      model: this.cfg.aiModel,
      temperature: 0.6,
      max_tokens: 1500,
      response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: this.systemPrompt(state) }, ...this.history]
    }
    if (/gpt-oss/.test(this.cfg.aiModel)) body.reasoning_effort = 'low'
    try {
      let res = await this.post(body)
      if (res.status === 400) { delete body.response_format; delete body.reasoning_effort; res = await this.post(body) }
      if (!res.ok) {
        const t = await res.text()
        log.warn('AI API error', res.status, t.slice(0, 200))
        if (res.status === 429) return { say: 'Ek sec ruk bhai, saans le raha hu 😅', action: { type: 'none' } }
        return this.fallback(username, message, state)
      }
      const j = await res.json()
      const text = j.choices?.[0]?.message?.content || ''
      const parsed = this.parse(text)
      this.history.push({ role: 'assistant', content: JSON.stringify(parsed) })
      return parsed
    } catch (e) {
      log.warn('AI request failed:', e.message)
      return this.fallback(username, message, state)
    }
  }

  post (body) {
    const url = this.cfg.aiBaseUrl.replace(/\/$/, '') + '/chat/completions'
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), 25000)
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + this.cfg.aiKey },
      body: JSON.stringify(body),
      signal: ctrl.signal
    }).finally(() => clearTimeout(t))
  }

  parse (text) {
    let s = text.trim().replace(/^```(json)?/i, '').replace(/```$/, '').trim()
    const a = s.indexOf('{'); const b = s.lastIndexOf('}')
    if (a >= 0 && b > a) s = s.slice(a, b + 1)
    try {
      const o = JSON.parse(s)
      return { say: String(o.say || '').slice(0, 300), action: o.action && o.action.type ? o.action : { type: 'none' } }
    } catch (e) {
      return { say: text.replace(/[{}"]/g, '').slice(0, 180), action: { type: 'none' } }
    }
  }

  // Works without any API key: simple Hinglish/English keyword commands.
  fallback (username, message, state) {
    const m = message.toLowerCase()
    const num = (re, d) => { const x = m.match(re); return x ? parseInt(x[1]) : d }
    if (/\b(stop|ruk|ruko|bas)\b/.test(m)) return { say: 'Ok ruk gaya.', action: { type: 'stop' } }
    if (/follow|peeche|piche/.test(m)) return { say: 'Chal, peeche aa raha hu.', action: { type: 'follow', player: username } }
    if (/\b(come|aa ja|aaja|idhar|yaha aa|here)\b/.test(m)) return { say: 'Aa raha hu!', action: { type: 'come', player: username } }
    for (const s of ['house', 'ghar', 'tower', 'wall', 'deewar', 'floor', 'pyramid', 'pillar', 'bridge', 'pul']) {
      if (m.includes(s)) {
        const map = { ghar: 'house', deewar: 'wall', pul: 'bridge' }
        const size = m.match(/(\d+)\s*[x*]\s*(\d+)/)
        return { say: `Theek hai, ${s} banata hu!`, action: { type: 'build', structure: map[s] || s, width: size ? +size[1] : undefined, length: size ? +size[2] : undefined, height: num(/height\s*(\d+)/, undefined) } }
      }
    }
    for (const r of ['wood', 'lakdi', 'dirt', 'mitti', 'sand', 'stone', 'patthar', 'coal', 'iron']) {
      if (m.includes(r)) return { say: `${r} laata hu.`, action: { type: 'gather', resource: r, count: num(/(\d+)/, 32) } }
    }
    if (/inventory|kya hai tere paas|items/.test(m)) return { say: '', action: { type: 'inventory' } }
    if (/sethome|ye ghar hai/.test(m)) return { say: 'Home set!', action: { type: 'sethome' } }
    if (/\bhome\b|ghar ja/.test(m)) return { say: 'Ghar ja raha hu.', action: { type: 'home' } }
    if (/give|de de|dede/.test(m)) return { say: 'Le bhai.', action: { type: 'give', player: username, item: 'all', count: 64 } }
    if (/\b(hi|hello|hey|namaste|kaise)\b/.test(m)) return { say: `Hello ${username}! Kuch banwana hai? Bol "ghar bana".`, action: { type: 'none' } }
    return { say: '', action: { type: 'none' } }
  }
}

module.exports = Brain
