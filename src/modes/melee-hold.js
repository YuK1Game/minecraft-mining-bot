'use strict'

// Whether a walk away from an enemy stands down for the fight: the Bot is armed and a hostile it can fight stands
// within MELEE_HOLD_M. Killing fast is the survival rule (owner 2026-11-29); a witch's potions go through armour, so
// every second not swinging is lost. Live 2026-12-01 18:40 JST: the sword reached a witch at 18:40:11.7, the cover
// walk (「近づけない witch（3.7m）」) and the heal's retreat (「被弾したため、攻撃を中断して退避します」) took the input in
// turn, the second hit came 2.5 s after the first, and the Bot died as its fourth hit killed the witch. Five hits
// a second apart at most would have ended it at 11 health or more. Owner 19:09 JST: 「進めてください」.
// A creeper is not held for: it is backed away from (combat's own evade).
const { unarmed } = require('./player-flee')

const MELEE_HOLD_M = 6
// An approach the fight gave up as having no stance (APPROACH_NOT_READY) is not held for for UNREACHED_MS: a skeleton
// 4.3-5.7 m off and up to 4 below in a dug mountain tunnel was 「No known bounded melee stance」 five times, the cover
// stood down for the fight that could not reach it, and its arrows took the Bot from 18 to 0 (live 2026-12-11
// 20:20:44-20:21:39 JST, (15378, 146, 11425)). Kept in shared.combatUnreached by runtimeId (the fight's hook).
const UNREACHED_MS = 15000
function noteUnreached (shared, target, { holdMs = 0 } = {}, now = Date.now()) {
  if (!shared || target?.runtimeId == null) return
  const book = shared.combatUnreached && typeof shared.combatUnreached === 'object' ? shared.combatUnreached : (shared.combatUnreached = {})
  for (const [id, until] of Object.entries(book)) if (!(until > now)) delete book[id]
  book[String(target.runtimeId)] = now + Math.max(UNREACHED_MS, Number(holdMs) || 0)
}
const unreached = (shared, actor, now = Date.now()) => Number(shared?.combatUnreached?.[String(actor?.runtimeId)] ?? 0) > now

function meleeHold ({ inventory, hostiles, feet, shared = null, now = Date.now() }) {
  if (!inventory || unarmed(inventory) || !Array.isArray(hostiles) || !feet || ![feet.x, feet.y, feet.z].every(Number.isFinite)) return false
  return hostiles.some(actor => actor?.position && actor.alive !== false && actor.entityType !== 'minecraft:creeper' && !unreached(shared, actor, now) &&
    Math.hypot(actor.position.x - feet.x, actor.position.y - feet.y, actor.position.z - feet.z) <= MELEE_HOLD_M)
}

module.exports = { meleeHold, noteUnreached, unreached, MELEE_HOLD_M, UNREACHED_MS }
