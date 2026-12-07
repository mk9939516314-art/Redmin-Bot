// Pro-style combat: threat prioritisation, per-mob tactics, sprint + crit hits, strafing, kiting creepers,
// bow at range, shield/sneak block, healing, retreat. Works on the physics inputs like a human player.
const { Vec3 } = require('vec3')
const More = require('./more')
const has = (b, n) => b.countItem(x => x === n)

const NEVER = /^(warden|elder_guardian|wither|ender_dragon|ravager)$/ // flee, don't brawl
const RANGED = /^(skeleton|stray|bogged|pillager|blaze|ghast|witch)$/
const PROVOKE = /^(enderman|zombified_piglin|piglin|iron_golem|wolf|bee|llama|polar_bear)$/

function threat (b, m) {
  const d = m.pos.distanceTo(b.pos)
  let sc = 40 - d
  if (m.type === 'creeper') sc += d < 6 ? 30 : 5
  if (RANGED.test(m.type)) sc += 12
  if (m.type === 'phantom') sc -= 10
  return sc
}

function face (b, p) { b.lookAt(p) }
function lead (m) { return m.vel ? m.pos.plus(m.vel.scaled(3)) : m.pos }

async function engage (c, signal, opts = {}) {
  const b = c.bot
  const end = Date.now() + (opts.seconds || 25) * 1000
  let hits = 0; let lastSwing = 0; let retreatUntil = 0; let kills = 0
  const targetOf = () => {
    if (opts.player) return opts.player()
    let list = b.hostileMobs(opts.range || 22).filter(m => !NEVER.test(m.type) && !/^enderman$/.test(m.type))
    if (opts.type) list = More.nearestMob(b, opts.type, opts.range || 30)
    list.sort((x, y) => threat(b, y) - threat(b, x))
    return list[0]
  }
  await b.cont.equipBestArmor().catch(() => {})
  await b.cont.equipBestWeapon().catch(() => {})
  const stopAll = () => { b.controls.forward = b.controls.back = b.controls.left = b.controls.right = b.controls.sprint = b.controls.jump = b.controls.sneak = false }
  let strafeDir = 1; let strafeUntil = 0
  try {
    while (!signal.aborted && Date.now() < end) {
      const fleeable = b.hostileMobs(16).filter(m => NEVER.test(m.type))[0]
      const t = targetOf()
      if (fleeable && !opts.type) { // run away from things we cannot beat
        face(b, b.pos.plus(b.pos.minus(fleeable.pos)))
        b.controls.forward = true; b.controls.sprint = true
        await b.waitTicks(10); continue
      }
      if (!t) break
      const d = t.pos.distanceTo(b.pos)
      const isPlayer = !!t.username
      const dy = t.pos.y - b.pos.y
      // healing / retreat
      if (b.health <= 8) {
        if (!(await b.eat())) { /* nothing to eat */ }
        if (b.health <= 6 && Date.now() > retreatUntil) {
          retreatUntil = Date.now() + 2500
          face(b, b.pos.plus(b.pos.minus(t.pos)))
          b.controls.forward = true; b.controls.sprint = true; b.controls.back = false
          await b.waitTicks(30)
          stopAll()
          continue
        }
      }
      // bow at range
      if (d > 8 && RANGED.test(t.type || '') === false && has(b, 'bow') && (has(b, 'arrow') || has(b, 'spectral_arrow')) && !isPlayer) {
        stopAll(); face(b, lead(t).offset(0, 1 + d * 0.05, 0)); await b.useItem('bow', 1000); await b.waitTicks(8); continue
      }
      // creeper: hit-and-back-off, never trade blows at point blank
      if (t.type === 'creeper') {
        if (d < 3.1 && Date.now() - lastSwing > 600) { await b.cont.equipBestWeapon().catch(() => {}); await b.attack(t); lastSwing = Date.now(); hits++ }
        if (d < 4.5) { face(b, t.pos); b.controls.forward = false; b.controls.back = true; b.controls.sprint = false; await b.waitTicks(6); b.controls.back = false; continue }
        face(b, t.pos); b.controls.forward = d > 5.5; b.controls.sprint = true; await b.waitTicks(3); continue
      }
      // approach
      if (d > 3.1) {
        face(b, t.pos.offset(0, isPlayer ? 0 : 0.2, 0))
        b.controls.forward = true; b.controls.sprint = true; b.controls.left = b.controls.right = false
        if (b.physics.horizontalCollision || dy > 0.9) b.controls.jump = true; else b.controls.jump = false
        await b.waitTicks(2)
        if (d > 14 && !isPlayer) { stopAll(); await b.goto(t.pos, 2.5, { signal, timeoutMs: 4000 }) }
        continue
      }
      // in melee range: strafe + crit + sprint-hit
      b.controls.forward = d > 2.2; b.controls.sprint = true
      if (Date.now() > strafeUntil) { strafeDir = -strafeDir; strafeUntil = Date.now() + 700 + Math.random() * 900 }
      b.controls.left = strafeDir > 0; b.controls.right = strafeDir < 0
      face(b, t.pos.offset(0, isPlayer ? 1.0 : 0.7, 0))
      if (RANGED.test(t.type || '') && d < 3.1) b.controls.sprint = true
      const ready = Date.now() - lastSwing > (has(b, 'netherite_axe') || /_axe$/.test(b.itemName(b.inventory[b.selectedSlot]) || '') ? 950 : 560)
      if (ready) {
        // critical hit: attack while falling
        if (b.physics.onGround && !b.controls.sneak) { b.controls.jump = true; await b.waitTicks(4); b.controls.jump = false }
        await b.attack(t); lastSwing = Date.now(); hits++
        if (isPlayer && has(b, 'shield') && Math.random() < 0.3) { b.controls.sneak = true; await b.waitTicks(6); b.controls.sneak = false }
      } else await b.waitTicks(1)
      // target died?
      if (!isPlayer && !b.mobs.has(String(t.runtimeId))) kills++
    }
  } finally { stopAll() }
  await c.miner.pickup(signal, 8).catch(() => {})
  return { ok: true, hits, kills }
}

module.exports = { engage }
