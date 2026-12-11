'use strict'

// What the base's build may do from where the expedition stands (dragon-runtime.js hands this to runWaterguard).
//
// The build's forced work (a repair of the house's wall, a chest pair left half made) walks the Bot back to the house
// from wherever it is: 「施工の続きへ戻っています」. Past the early stage the house is built and the Bot's walks away are
// for the dragon's kit; a repair called it back from the mine 120 m off with raw iron to smelt for the End kit's
// pickaxe, and held the expedition twelve minutes (live 2026-12-11 21:31-21:43 JST). The same had happened on the walk
// to the nether gate (2026-12-09 20:11, nether/kit-commit.js). Away from home past the early stage only a flooding leak
// where the Bot stands is asked for, which is nothing away from home; the repair waits for the next time at home.
const AWAY_M = 48
// A death at the base rests the build there for DEATH_REST_MS: live 2026-12-11 21:51-21:57 JST the build's stand in the
// house's dug ground (15339, 69, 11521) drew the Bot into it twice with creepers and a bogged about, and it died there;
// the same stand would have drawn it back after the respawn. Past it the build goes on (the fight and the threat wait
// answer what is still there).
const DEATH_REST_MS = 10 * 60000

function diedAtBase (death, origin, now) {
  const at = death?.position
  return !!at && !!origin && death.dimension === 'overworld' && now - death.at < DEATH_REST_MS &&
    Math.hypot(at.x - origin.x - 8, at.z - origin.z - 8) <= AWAY_M
}

// `death`: the expedition's record.lastDeath ({ at, dimension, position }).
function buildOptions (shared, { stage = null, feet = null, death = null, now = Date.now() } = {}) {
  const origin = shared?.playerHouse?.origin
  const away = stage !== 'early' && !!origin && !!feet && Math.hypot(feet.x - origin.x - 8, feet.z - origin.z - 8) > AWAY_M
  if (away || stage !== 'early' && diedAtBase(death, origin, now)) return { urgentLeakOnly: true }
  return require('../nether/kit-commit').buildOptions(shared, now)
}

module.exports = { buildOptions, AWAY_M, DEATH_REST_MS }
