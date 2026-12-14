'use strict'

// Blocks the expedition's gathering could not take.
//
// The gathering (`collect` in dragon-supply-gather.js) took the six nearest blocks of the material it had received
// and tried each one again on every tick: walk to it, dig to its side, ask the mining check. A block the mining
// check never takes (liquid on one of its sides), or one with no route to a side, stayed among the six for good, and
// the blocks further off were never tried.
// Real Realm 2026-11-20 17:23:58-17:33 JST (main dfdcac3): beside an underground lake at (9916, 58, 10162), with raw
// iron to smelt and no fuel, 49 coal ores in view. The six nearest lay against the water. For ten minutes the Bot
// stepped between their sides (four cells), 「掘る・積む道もありません（NO_BUILD_ROUTE・調べたマス 574／674／626／810）」
// and 「掘る・積む道で着きました（1 歩・掘った 0 個）」 about once a second, and mined nothing. The mine's heading was
// never tried from one cell four times, because every tick ended in another cell.
//
// Here: one try at a block that ends beside it, or no nearer to it than it began, rests that block for REST_MS; so do
// TRIES tries that only came nearer. A resting block is not a candidate and is not "in view" for the search for
// another place (inView in dragon-supply-gather.js). Nothing is concluded about the block itself: after REST_MS it is
// tried again.
//
// A block that comes back from its rest and fails again rests twice as long each time, up to MAX_REST_MS; the count is
// kept for KEEP_MS after its last try. Twelve trees by the house that never gave a log (「射程内の採掘面への視線が遮られて
// いるか、未取得です」, acacia beside water, the crowns on the hill) took their five-minute rests in turn, so one of them
// was always "in view" and the search for wood elsewhere never started (live 2026-12-08 15:57-16:15 JST, log 0/10
// for 18 minutes, each of them refused again after its rest).
//
// From 2026-12-11 the rests are the one rule of goal/target-memory.js: five minutes, thirty, then out until the blocks
// round it change (two hours at most). Here only the tries of the present attempt are counted.
const { targetMemory, RESTS } = require('./goal/target-memory')
const REST_MS = RESTS[0], MAX_REST_MS = RESTS[RESTS.length - 1], TRIES = 3, LIMIT = 256, NEAR_M = 3.2, CLOSER_M = 1

// The home's one fishing spot and its water are never held out for good (goal/target-memory.js `stuck`).
const ONLY_ONE = /:(?:fishing-spot|water-fill)$/
function cellRest (shared, dimension = 'overworld', { now = Date.now, getBlock = null } = {}) {
  const held = shared.dragonCellTries ??= {}
  const memory = targetMemory(shared, 'cellFailures', { getBlock, now, stuck: !ONLY_ONE.test(String(dimension)) })
  const t = now()
  for (const key of Object.keys(held)) if (t - held[key].at >= REST_MS) delete held[key]
  const keyOf = cell => `${dimension}:${cell.x},${cell.y},${cell.z}`
  const resting = cell => memory.out(keyOf(cell))
  // One try that did not take the block. before, after: how far the feet were from it. Returns true when it rests now.
  function miss (cell, before, after) {
    const key = keyOf(cell)
    if (memory.out(key)) return true
    const seen = held[key] ??= { at: now(), tries: 0 }
    seen.tries++; seen.at = now()
    if (!(after > NEAR_M && after <= before - CLOSER_M) || seen.tries >= TRIES) {
      delete held[key]
      memory.fail(key, cell)
      return true
    }
    const keys = Object.keys(held)
    if (keys.length > LIMIT) delete held[keys.find(other => other !== key)]
    return false
  }
  // A provisional miss(cell, 0, 0) for a trip that can be refused at the bank.
  function reserveMiss (cell) {
    const key = keyOf(cell)
    if (memory.out(key)) return null
    const partial = held[key]
    delete held[key]
    const release = memory.reserve(key, cell)
    return () => {
      if (shared.dragonCellTries !== held || held[key] || !release()) return
      if (partial && now() - partial.at < REST_MS && Object.keys(held).length < LIMIT) held[key] = partial
    }
  }
  const reconsider = cell => { delete held[keyOf(cell)]; memory.clear(keyOf(cell)) }
  return { resting, miss, reserveMiss, reconsider }
}

module.exports = { cellRest, REST_MS, MAX_REST_MS, TRIES }
