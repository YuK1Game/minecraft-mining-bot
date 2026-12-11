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

function buildOptions (shared, { stage = null, feet = null, now = Date.now() } = {}) {
  const origin = shared?.playerHouse?.origin
  const away = stage !== 'early' && !!origin && !!feet && Math.hypot(feet.x - origin.x - 8, feet.z - origin.z - 8) > AWAY_M
  return away ? { urgentLeakOnly: true } : require('../nether/kit-commit').buildOptions(shared, now)
}

module.exports = { buildOptions, AWAY_M }
