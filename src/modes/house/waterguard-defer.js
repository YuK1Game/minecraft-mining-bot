'use strict'

// State-driven handoff when `early.base_finish` stalls without progress:
// - Never yields while an upgrade has opened partitions (`started && !completed`).
// - When the closed starter or promoted base is operational and mining/kit work
//   still remains before Nether prep, defers forced base expansion until the Bot
//   completes a real mine trip and returns to the base.
const DEFER_ON_STALL = false
const HELD_MS = 10 * 60 * 1000
function upgradeOpen (wg) {
  return wg?.starter?.upgrade?.started === true && wg.starter.upgrade?.completed !== true
}

function canDeferWaterguard (wg) {
  if (!wg || wg.done === true || wg.operational !== true) return false
  if (upgradeOpen(wg)) return false
  if (wg.migration?.started && !wg.migration?.done) return false
  return true
}

function deferWaterguardOnStall (record, shared = {}) {
  const wg = record?.early?.waterguard ?? shared?.playerWaterguard
  if (!wg) return { deferred: false, clearedFailures: false }
  const hadFailures = !!(wg.failures && Object.keys(wg.failures).length > 0)
  // A cell set aside for its 10 minutes (a curb out of reach, waterguard-runtime.js CURB_RETRY_MS) keeps its count: wiping
  // it on each stall put the same three y81 curbs back first, and the walk to them failed again (live 2026-12-03
  // 01:44-01:48 JST, ground:15324,81,11505 / 15335,81,11522 / 15341,81,11522 PLACEMENT_UNREACHED x3 each, placements
  // stayed 906).
  const now = Date.now()
  wg.failures = Object.fromEntries(Object.entries(wg.failures ?? {}).filter(([id, f]) => id.startsWith('ground:') && (f?.tries ?? 0) >= 3 && now - (f?.at ?? 0) < HELD_MS))
  // The build is not handed to the next goal any more (user 2026-12-03 01:20 JST: the base before the diamond mine; a
  // stall is mended): its failures are cleared so every step is tried afresh, and a deferral left from before is lifted.
  delete wg.deferredUntilReturn
  delete wg.deferredSawMine
  if (wg.visit) wg.visit.exhausted = false
  if (shared) shared.playerWaterguard = wg
  if (DEFER_ON_STALL !== true || !canDeferWaterguard(wg)) {
    return { deferred: false, clearedFailures: hadFailures }
  }
  wg.deferredUntilReturn = true
  delete wg.deferredSawMine
  if (wg.visit) wg.visit.exhausted = true
  if (shared) shared.playerWaterguard = wg
  return { deferred: true, clearedFailures: hadFailures }
}

function syncWaterguardDefer (wg, { inMine = false, nearHome = false, allPreNetherWorkDone = false } = {}) {
  if (!wg?.deferredUntilReturn) return false
  if (upgradeOpen(wg) || allPreNetherWorkDone) {
    delete wg.deferredUntilReturn
    delete wg.deferredSawMine
    return true
  }
  if (inMine) {
    wg.deferredSawMine = true
    return false
  }
  if (nearHome && wg.deferredSawMine === true) {
    delete wg.deferredUntilReturn
    delete wg.deferredSawMine
    return true
  }
  return false
}

module.exports = { upgradeOpen, canDeferWaterguard, deferWaterguardOnStall, syncWaterguardDefer }
