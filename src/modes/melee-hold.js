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

function meleeHold ({ inventory, hostiles, feet }) {
  if (!inventory || unarmed(inventory) || !Array.isArray(hostiles) || !feet || ![feet.x, feet.y, feet.z].every(Number.isFinite)) return false
  return hostiles.some(actor => actor?.position && actor.alive !== false && actor.entityType !== 'minecraft:creeper' &&
    Math.hypot(actor.position.x - feet.x, actor.position.y - feet.y, actor.position.z - feet.z) <= MELEE_HOLD_M)
}

module.exports = { meleeHold, MELEE_HOLD_M }
