'use strict'

// Whether the Waterguard's build gives way to work the mine has left open.
//
// The build does not start from inside the mine, nor over a placement the mine has not yet seen confirmed. An
// unfinished corridor or an opened vein is closed by its mining owner first, too, while that owner is at work. Under
// the base's own objectives it is not: the expedition closes the mine's order, leaves by the shaft and hands the turn
// to the build (dragon-early.js), and nobody goes back for the corridor. The build then gave way to it on every look,
// and the Bot stood at the mine's entrance under the build's name (live 2026-12-01 15:37-15:47 JST, full iron armour
// on, objective early.base_finish, 「request: null, segment: true」; the same standstill as 2026-11-30 09:46 with an
// order open and 10:46 from inside the mine, each mended where it showed). Out of the mine under those objectives
// the corridor waits: its task stays saved and the mine finishes it when it next works there.
const BASE = new Set(['base', 'base_finish'])

function mineHolds ({ inMine, branch, objective }) {
  if (inMine || branch?.pendingAction) return true
  if (BASE.has(objective)) return false
  return !!(branch?.segmentTask || branch?.vein)
}

module.exports = { mineHolds }
