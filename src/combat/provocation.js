'use strict'

// Who hit the Bot: the one reading of "this mob attacked us", for the fight's choice of target
// (combat-coordinator.js) and for the attack-access evaluation (combat-exposure.js).
//
// Before 2026-11-19 each of the two read the evidence for itself. The evaluation counted a neutral mob that was
// within PROVOKED_DISTANCE of a health drop as the attacker; the coordinator's candidate scan still asked for a
// received `hostile === true` first, so a neutral mob never reached that evaluation (live 2026-11-19 11:36 and
// 23:34:43-23:34:47 JST: an enderman 1.8-2.6 m away hit three times for 7 each, no fight started, two deaths;
// reproduced on the real coordinator: 0 claims).
//
// - A mob the server lists as hostile: it hit us when the Bot lost health within PROVOKED_WINDOW_MS and it is
//   within PROVOKED_DISTANCE. (The rule both readers had.)
// - A neutral mob (enderman, wolf, iron golem, piglin ...) is never fought for standing near. It is the attacker
//   when, at the health drop, it is within PROVOKED_DISTANCE and either the server sent its attack start
//   (`arm_swing`) around that moment, or it is the nearest mob there and no hostile mob stands within that
//   distance to explain the hit. It stays the attacker for ANGER_MS after its last such hit, so that a fight in
//   progress does not end between two of its swings or when a zombie walks up; nothing else keeps it.
// - The health drop is the received one (shared.recentDamageNoPrimary); the mobs are the received actors.
//   Damage that no mob did (a fall, fire) beside a neutral mob with no hostile near is read as that mob's hit:
//   the server does not say who did the damage.
const { PROVOKED_WINDOW_MS, PROVOKED_DISTANCE } = require('./combat-profiles')

const ANGER_MS = 10000
const SWING_MS = 1500
const STRUCK_MS = 25000
// A crossbow piglin shoots from afar: a hit with arrows about and no mob in reach is put on the nearest piglin within
// SHOOTER_M. One in the Bot's hole was never blamed (it was 6-9 m off, past PROVOKED_DISTANCE), the arrows within
// 48 m grew from 1 to 10, no fight began, and health ran 19.5 to 0 in 45 s (live 2026-12-10 11:36:32-11:37:17 JST,
// nether (1880, 111, 1808)).
const SHOOTER = /^minecraft:piglin$/
const SHOOTER_M = 24
const ARROW = /^minecraft:(?:arrow|crossbow_arrow)$/
const STRUCK_ANGERS = /^minecraft:(?:enderman|zombie_pigman|zombified_piglin|piglin|wolf|bee|polar_bear|iron_golem)$/
// Zombified piglins stand in herds and strike only once one of them was struck. A ghast's fireball read as the nearest
// one's hit had the Bot strike first and bring the herd on itself: twelve to fifteen about, dead 3.7 s and 6 s after that
// blow (live 2027-01-02 06:49:18-06:49:21 and 10:46:05-10:46:11 JST; both first drops were the fireball's 3.36, a ghast
// 14.5 and 18 m off). With a ghast or a blaze within FIREBALL_M one is the attacker only by its received swing, or
// while the herd is angry (one struck by the Bot in the last STRUCK_MS).
const HERD = /^minecraft:(?:zombie_pigman|zombified_piglin)$/
const FIREBALL = /^minecraft:(?:ghast|blaze)$/
const FIREBALL_M = 64
const SWINGS = new Set(['arm_swing', 4])
const finite = p => p && [p.x, p.y, p.z].every(Number.isFinite)

function createProvocation ({ recentDamageAt = null, actors = () => [], now = Date.now } = {}) {
  let read = null // the health drop already looked at
  const attackers = new Map() // uniqueId -> until (ms)
  let herdUntil = -Infinity
  const key = actor => actor?.uniqueId == null ? null : String(actor.uniqueId)
  function range (state, actor) {
    if (!finite(state?.position) || !finite(actor?.position)) return Infinity
    return Math.hypot(actor.position.x - state.position.x, actor.position.y - (state.position.y - 1.62), actor.position.z - state.position.z)
  }
  function struckAt () {
    const at = Number(typeof recentDamageAt === 'function' ? recentDamageAt() : NaN), age = now() - at
    return Number.isFinite(at) && age >= 0 && age <= PROVOKED_WINDOW_MS ? at : null
  }
  const swung = (actor, at) => SWINGS.has(actor.lastEvent?.event) && Math.abs(Number(actor.lastEvent.time) - at) <= SWING_MS
  // Reads a new health drop once: which neutral mob did it, by what was received at that moment.
  function note (state) {
    const at = struckAt()
    for (const [id, until] of attackers) if (until < now()) attackers.delete(id)
    if (at === null || at === read) return
    read = at
    let near
    try { near = actors().filter(actor => actor?.kind === 'mob' && actor.alive === true && actor.positionKnown !== false && key(actor) !== null && range(state, actor) <= PROVOKED_DISTANCE) } catch { return }
    const neutral = near.filter(actor => actor.hostile !== true)
    const known = neutral.filter(actor => attackers.has(key(actor)) || swung(actor, at))
    const fireball = () => { try { return actors().some(actor => FIREBALL.test(actor?.entityType ?? '') && actor.alive !== false && range(state, actor) <= FIREBALL_M) } catch { return false } }
    const guessed = neutral.some(actor => HERD.test(actor.entityType ?? '')) && herdUntil < now() && fireball()
      ? neutral.filter(actor => !HERD.test(actor.entityType ?? '')) : neutral
    let blamed = known.length ? known : near.some(actor => actor.hostile === true) ? [] : guessed.sort((a, b) => range(state, a) - range(state, b)).slice(0, 1)
    if (!blamed.length && !near.length) {
      let all
      try { all = actors() } catch { all = [] }
      const arrows = all.some(actor => ARROW.test(actor?.entityType ?? '') && range(state, actor) <= SHOOTER_M)
      const shooters = arrows ? all.filter(actor => actor?.kind === 'mob' && actor.alive === true && actor.hostile !== true && SHOOTER.test(actor.entityType ?? '') && key(actor) !== null && range(state, actor) <= SHOOTER_M) : []
      blamed = shooters.sort((a, b) => range(state, a) - range(state, b)).slice(0, 1)
    }
    for (const actor of blamed) attackers.set(key(actor), at + ANGER_MS)
  }
  // True while this mob counts as the one that hit the Bot.
  function by (state, actor) {
    if (!actor || range(state, actor) > (SHOOTER.test(actor.entityType ?? '') ? SHOOTER_M : PROVOKED_DISTANCE)) return false
    if (actor.hostile === true) return struckAt() !== null
    note(state)
    return (attackers.get(key(actor)) ?? -Infinity) >= now()
  }
  // A neutral mob the Bot's own sword struck is angry at the Bot for a while, whether it hit back yet or not. An
  // enderman struck at the pearl hunt's hole jumped away and came back by its jump, angry; the fight had ended
  // TARGET_UNKNOWN, and the one come back was no fight until its blow landed (live 2026-12-10 10:43:31 JST, a 4.0
  // blow at 1.3 m). The game keeps an enderman angry 25 s after a hit (hurt_by_target).
  function struck (actor) {
    if (!STRUCK_ANGERS.test(actor?.entityType ?? '') || actor.hostile === true || key(actor) === null) return
    if (HERD.test(actor.entityType)) herdUntil = now() + STRUCK_MS
    attackers.set(key(actor), Math.max(attackers.get(key(actor)) ?? -Infinity, now() + STRUCK_MS))
  }
  return { by, struck, snapshot: () => ({ read, attackers: [...attackers.entries()] }) }
}

// A mob the fight may take: one the server lists as hostile, or the neutral mob that hit the Bot (`by` is the `by` above).
// The candidate scan (combat-coordinator.js eligible) and the root's lease (user-control-runtime.js acquireUserControl)
// both ask this. Until 2026-11-21 the root asked for `hostile === true` by itself: the scan chose the enderman that
// was hitting the Bot and the root refused each claim (live 03:48:39-03:48:51 JST: 75 claims in 11 s, each ended
// ACQUIRE_DENIED after 3 ms, no swing, death).
const fought = (actor, state, by) => actor?.kind === 'mob' && (actor.hostile === true || typeof by === 'function' && by(state, actor) === true)

module.exports = { createProvocation, fought, ANGER_MS, SWING_MS }
