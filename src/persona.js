// Persona: a moody, human-like inner life. Moods drift and react to events (damage, deaths, failures, finds, company);
// the mood - not a script - decides whether the bot grumbles, curses, jokes, celebrates, pranks a friend, or gets bored
// and goes off to do something. No AI tokens used; ordinary chat/commands still go through the agent.
const { Vec3 } = require('vec3')
const log = require('./log')
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const pick = (a) => a[Math.floor(Math.random() * a.length)]

const LINES = {
  hurt: ['aaah! kisne maara!', 'abe saale, dard ho raha hai', 'oye! dhyaan se!', 'ouch yaar', 'ye mob kutta hai kya'],
  rage: ['saala kamina mob!', 'bhosdike, ruk tujhe batata hu', 'gandu lag hai ya mob?', 'abe chutiye, idhar aa', 'aaj iski maa ka... chal chod, maar dalta hu'],
  die: ['ugh mar gaya... saala', 'phir se?! ye game mere saath hi kyu', 'respawn... chalo phir se, is baar nahi chhodunga', 'ye death unfair thi bhai'],
  fail: ['yaar ye kaam nahi ho raha', 'dimag kharab ho gaya, alag tareeka try karta hu', 'saala, atak gaya... ruk', 'arre yaar fir se fail'],
  win: ['YESSS mil gaya!', 'kya baat hai, maza aa gaya', 'ye hui na baat!', 'diamond!! ab to mai raja hu'],
  bored: ['bore ho raha hu yaar', 'kuch karte hain na', 'koi hai? akela lag raha hai', 'chal mining pe chalte hain', 'chal kuch naya dhundhta hu'],
  teasing: ['papa aapki building mein kitna kachra hai', 'ae hero, itna slow kyu chal raha hai?', 'mujhse race lagayega? haar jayega', 'arey bhai tera inventory dekh, sab junk hai', 'chal dekhta hu kaun pehle diamond layega'],
  sleepy: ['neend aa rahi hai yaar', 'raat ho gayi, ab kya karu', 'koi bed hai kya yaha?'],
  fear: ['bahut andhera hai yaar', 'mujhe ye jagah pasand nahi', 'kuch aawaz aayi... sunna'],
  happy: ['aaj mood badhiya hai', 'life is good bhai', 'chal kuch banate hain']
}

class Persona {
  constructor (c) {
    this.c = c
    const s = c.saved
    s.persona = s.persona || { traits: { temper: 0.3 + Math.random() * 0.5, humor: 0.4 + Math.random() * 0.5, mischief: 0.3 + Math.random() * 0.6, grit: 0.5 + Math.random() * 0.4 } }
    this.traits = s.persona.traits
    this.mood = { anger: 0, joy: 0.4, boredom: 0, fear: 0, sleepy: 0, mischief: 0.2 }
    this.lastSay = 0; this.lastHp = 20; this.lastEvent = Date.now(); this.lastPrank = 0
  }

  start () { if (!this.timer) this.timer = setInterval(() => this.tick().catch(e => log.debug('persona', e.message)), 4000) }

  bump (k, v) { this.mood[k] = Math.max(0, Math.min(1, this.mood[k] + v)) }

  say (kind, force = false) {
    const b = this.c.bot
    if (!force && Date.now() - this.lastSay < 45000) return false
    this.lastSay = Date.now()
    try { b.chat(pick(LINES[kind])) } catch (e) {}
    return true
  }

  // outside events
  onEvent (kind, detail) {
    this.lastEvent = Date.now()
    if (kind === 'death') { this.bump('anger', 0.5); this.bump('joy', -0.3); setTimeout(() => this.say('die', true), 2500) }
    if (kind === 'fail') { this.bump('anger', 0.12 + this.traits.temper * 0.1); this.bump('boredom', 0.1); if (Math.random() < 0.4) this.say('fail') }
    if (kind === 'win') { this.bump('joy', 0.5); this.bump('anger', -0.3); this.say('win', true) }
    if (kind === 'chat') { this.bump('joy', 0.1); this.bump('boredom', -0.4) }
  }

  async tick () {
    const c = this.c; const b = c.bot
    if (!b.spawned || b.dead) return
    const m = this.mood
    // damage -> pain / anger
    const hp = b.health ?? 20
    if (hp < this.lastHp - 0.5) { this.bump('anger', 0.12 * (1 + this.traits.temper)); this.bump('fear', hp < 8 ? 0.3 : 0.05); if (Math.random() < 0.35) this.say(this.mood.anger > 0.5 ? 'rage' : 'hurt') }
    this.lastHp = hp
    // drifting
    for (const k of ['anger', 'fear']) m[k] = Math.max(0, m[k] - 0.02)
    m.joy += (0.4 - m.joy) * 0.02
    m.boredom = Math.min(1, m.boredom + (c.task ? 0.002 : 0.02))
    m.sleepy = b.isNight() ? Math.min(0.8, m.sleepy + 0.02) : Math.max(0, m.sleepy - 0.05)
    m.mischief = Math.min(1, m.mischief + 0.004 * (0.5 + this.traits.mischief))
    if (c.task && /quest|develop|mine|diamond/.test(c.task.name)) m.boredom = Math.max(0, m.boredom - 0.01)
    if (Date.now() - this.lastSay < 45000) return
    const r = Math.random()
    // whims, weighted by mood
    if (m.anger > 0.6 && r < 0.3) return void this.say('rage')
    if (m.fear > 0.5 && r < 0.3) return void this.say('fear')
    if (!c.task && m.mischief > 0.55 && Math.random() < 0.5 * this.traits.mischief && Date.now() - this.lastPrank > 240000) {
      const target = this.prankTarget()
      if (target) return void this.prank(target)
    }
    if (m.boredom > 0.5 && r < 0.4) { this.say('bored'); this.bump('boredom', -0.2); c.wantAdventure = true; return }
    if (m.sleepy > 0.6 && r < 0.15) return void this.say('sleepy')
    if (m.joy > 0.6 && r < 0.2 && Math.random() < this.traits.humor) return void this.say('happy')
  }

  prankTarget () {
    const b = this.c.bot
    const list = [...b.players.values()].filter(p => p && p.pos && p.username && p.username !== b.username && p.pos.distanceTo(b.pos) < 30)
    return list[0] || null
  }

  // harmless annoyance: dance around a friend, jump, crouch-spam, tease. Never hurts or griefs.
  async prank (p) {
    const c = this.c; const b = c.bot
    this.lastPrank = Date.now(); this.lastSay = Date.now()
    this.mood.mischief = 0
    c.startTask('prank', async (signal) => {
      await b.goto(p.pos, 2, { signal, timeoutMs: 15000 }).catch(() => {})
      b.chat(pick(LINES.teasing))
      const end = Date.now() + 7000 + Math.random() * 6000
      while (Date.now() < end && !signal.aborted) {
        b.controls.sneak = !b.controls.sneak
        if (Math.random() < 0.3) { b.controls.jump = true; await sleep(250); b.controls.jump = false }
        const q = b.findPlayer(p.username); if (q) b.lookAt(q.pos.offset(0, 1.6, 0))
        await sleep(160)
      }
      b.controls.sneak = false
    })
  }
}

module.exports = Persona
