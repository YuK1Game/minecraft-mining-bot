'use strict'

// State-driven handoff when `early.base_finish` stalls without progress:
// - Never yields while an upgrade has opened partitions (`started && !completed`).
// - When the closed starter or promoted base is operational and mining/kit work
//   still remains before Nether prep, defers forced base expansion until the Bot
//   completes a real mine trip and returns to the base.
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
  wg.failures = {}
  if (!canDeferWaterguard(wg)) {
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
