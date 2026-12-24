'use strict'

// What a stalled goal lets go of when it is decided again (dragon-progress.js onReset).
//
// The decision dropped only what the step held in memory for this run, and the targets a step keeps in the saved
// record were chosen again at once: the same lava basin, the same mine step. Three stalls of one day each went on
// until the user saw them, 43 decisions and more each (live 2026-12-05: a pour beside lava 21:35-22:00 that ended in
// a death, a stand of an unreachable basin 21:05-21:12, a mine corridor target 22:17-22:37).
//
// Each target a step keeps in the record is let go here, and one that can be chosen again is kept away for
// AVOID_MS, so the next decision takes another target or another way.
const AVOID_MS = 20 * 60000
// A mine action unconfirmed this long is not waited for again (minePending).
const PENDING_STALE_MS = 10 * 60000
// The shaft's own work looked at this recently: the stall is the entrance's (mineShaftEntry).
const SHAFT_STAGE_MS = 5 * 60000

// Each release reads the expedition record and returns a short name of what it dropped, or null.
const RELEASES = [
  // A lava basin chosen for obsidian whose water is not poured yet: left and not chosen again for a while.
  function lavaPond (record, at) {
    const mine = record?.early?.mine
    const pond = mine?.pond
    if (!pond || pond.placed || !pond.lava) return null
    mine.badLava = [...(mine.badLava ?? []).filter(p => p.until > at), { x: pond.lava.x, y: pond.lava.y, z: pond.lava.z, until: at + AVOID_MS }].slice(-16)
    delete mine.pond
    return `lava ${pond.lava.x},${pond.lava.y},${pond.lava.z}`
  },
  // A basin remembered for its height: taken up again only when found again.
  function lavaHint (record) {
    const mine = record?.early?.mine
    if (!mine?.lavaHint) return null
    delete mine.lavaHint
    return 'lavaHint'
  },
  // A pocket of a vein not closed: the next answer that closes nothing leaves it open (mine-veins.js restoreVein).
  function minePocket (record) {
    const vein = record?.early?.mine?.branch?.vein
    if (!vein) return null
    vein.unreached = Math.max(vein.unreached ?? 0, 2)
    delete vein.missAt
    return 'vein'
  },
  // The step of the mine that the walk did not reach: the next look counts it as missed until it is skipped
  // (mine-controller.js stepLayer, APPROACH_MISSES).
  function mineApproach (record) {
    const branch = record?.early?.mine?.branch
    const miss = branch?.approachMiss
    if (!miss?.stepId) return null
    miss.count = Math.max(miss.count ?? 0, miss.limit ?? 3)
    return `mine ${miss.stepId}`
  },
  // The section of the mine begun and not finished (floor, light, seal): its finish waited at the stand for 21 minutes
  // with no walk refused, so nothing counted it (live 2026-12-06 06:13-06:35 JST, upper:branch-26-left:3; the same
  // shape 04:46). The first release closes it as a hazard (the opened cells are filled, then the step is skipped);
  // a second, while that close still stands, skips it as it is (mine-controller.js stepLayer).
  function mineSegment (record) {
    const task = record?.early?.mine?.branch?.segmentTask
    if (!task?.stepId) return null
    if (task.closingHazard) { task.abandon = true; return `mine finish ${task.stepId} skipped` }
    task.closingHazard = true
    task.hazardCode = 'MINE_FINISH_STALLED'
    return `mine finish ${task.stepId}`
  },
  // A site candidate stuck in terrain observation (MINE_TERRAIN_REQUESTED / repeated replans): defer it now and
  // advance the search so it reaches the remaining candidates and visitDeferred instead of looping in place.
  function mineSiteSearch (record) {
    const mine = record?.early?.mine
    const search = mine?.search
    const wait = search?.wait
    if (!wait || !Number.isInteger(wait.index)) return null
    search.deferred ??= {}
    search.deferred[wait.index] = { ...wait, stalled: true, revisits: 2, deferCode: 'MINE_OBSERVATION_STALLED' }
    delete search.wait
    let next = wait.index + 1
    const count = mine.sites?.length ? 33 : 9
    while (next < count && (search.deferred?.[next] || search.rejected?.[next])) next++
    search.index = next
    return `mine search #${wait.index + 1}`
  },
  // A lower-layer extension search stuck in observation: defer it first so the next tick visits the unknown cells;
  // if it stays stuck after being deferred, let the mine go for this session so another site can be used.
  function mineExtensionSearch (record) {
    const search = record?.early?.mine?.branch?.extensionSearch
    if (!search) return null
    if (!search.deferred) {
      search.deferred = true
      search.stalled = true
      delete search.terrainReceiptId
      return 'mine extension search'
    }
    if (!search.giveUp) {
      search.giveUp = true
      delete search.terrainReceiptId
      return 'mine extension search give up'
    }
    return null
  },
  // An unstarted mine shaft stuck at its entrance (unable to clear or reach the hillside entry):
  // give it one more look on the first stall, then retire the site so the controller moves on
  // to the next candidate instead of stalling indefinitely (live 2026-12-06 14:59 JST).
  // A shaft dug down by a block or more (`dugDepth`, mine-shaft.js) is begun: the shaft of 308,46 dug from Y115 to Y98 was
  // retired as an entrance never begun (live 2026-12-25 01:13 JST).
  // Only a stall at the shaft's own work charges the entrance: the walk to it, the entrance or the shaft looked at within
  // SHAFT_STAGE_MS (`shared.mineShaftStage`, mining/mine-progress.js noteShaftStage). A stall spent on the materials, a
  // supply trip or the food says nothing of the entrance; until 2026-12-25 such stalls retired six sites of the new world,
  // four of them never reached (live 2026-12-24 17:20 to 12-25 02:48 JST). A caller that passes no `shared` is charged
  // as before.
  function mineShaftEntry (record, at, { shared } = {}) {
    const branch = record?.early?.mine?.branch
    const topY = branch?.plan?.shaft?.topY
    if (!branch || branch.retiring || branch.pendingAction || branch.segmentTask || branch.vein || !Number.isInteger(topY)) return null
    const shaft = branch.shaft ?? { depth: topY, landings: {} }
    const dug = Number.isSafeInteger(shaft.dugDepth) && shaft.dugDepth < topY
    const unstarted = !dug && (!shaft.entry || (shaft.depth ?? topY) === topY && !Object.keys(shaft.landings ?? {}).length)
    if (!unstarted) return null
    if (shared) {
      const stage = shared.mineShaftStage
      if (!stage || stage.plan !== branch.plan.id || !(at - stage.at <= SHAFT_STAGE_MS)) return null
    }
    branch.shaft = shaft
    shaft.entryStalled = (shaft.entryStalled ?? 0) + 1
    if (shaft.entryStalled >= 2 || (shaft.entryFailures ?? 0) >= 1) {
      branch.retiring = 'MINE_ENTRANCE_STALLED'
      return 'mine shaft entry retire'
    }
    return 'mine shaft entry retry'
  },
  // A mine action (dig or place) asked long ago and never confirmed. Its cell is checked only by the next mine step
  // (mine-actions.js begin/reconcilePlacement), but the planning of the next layer and the observation both wait for
  // it to go first (mine-sites.js ensureMineLayer MINE_EXTENSION_PENDING_WORK, mine-observation.js), so nothing walks
  // back to it. A floor fill asked at 17:34, just before a death in the mine, held the Bot at the mine entrance from
  // 18:18 on (live 2026-12-08, place:15310,-16,11431 cobbled_deepslate, scope of the previous life). The record goes;
  // the step that asked it sees the cell as received when it passes there again (a hole is found and filled again).
  function minePending (record, at) {
    const branch = record?.early?.mine?.branch
    const pending = branch?.pendingAction
    if (!pending || !(at - (Number.isFinite(pending.at) ? pending.at : 0) > PENDING_STALE_MS)) return null
    delete branch.pendingAction
    return `mine pending ${pending.key ?? pending.kind}`
  },
  // A death's walk back to the reserve chest (dragon-recovery.js), once the drops were looked at: the house's chest
  // answered 「予備のラージチェストの54枠を受信できません（CONTAINER_LIFE_UNCONFIRMED）」 for fifteen minutes, the recovery
  // stood at it through three decisions and kept the night from the bed (live 2026-12-24 18:24-18:40 JST). It is let go
  // as a finished recovery leaves the record: what the reserve holds stays there, and the supplies take it from the
  // chests when the goal asks for it (stock-count.js). The drops' own pickup ends by itself within five minutes.
  function recoveryTrip (record) {
    const recovery = record?.recovery
    if (!recovery || record.lootRecovery || !recovery.lootChecked) return null
    record.recovery = null
    if (record.stage === 'early' && record.early) {
      record.early.reserveReady = false
      record.early.outfitted = false
      delete record.early.gather
    }
    return recovery.gather ? `recovery gather ${recovery.gather.name}` : 'recovery'
  }
]

// shared: what the work of this process noted for the releases (`mineShaftStage`).
function releaseStalledTargets (record, { now = Date.now, shared } = {}) {
  const at = now()
  const dropped = []
  for (const release of RELEASES) {
    try { const name = release(record, at, { shared }); if (name) dropped.push(name) } catch { /* one target's record is left as it was */ }
  }
  return dropped
}

// The record a release changes is the copy the last step was handed (dragon-state.js `record`), and the next step is
// handed a new copy of the saved one: what was let go came back at once. The finish of upper:branch-26-left:3 was let
// go at decisions 75 and 76 and was chosen again each time (live 2026-12-06 06:42-06:51 JST). So the changed copy is
// saved here, unless a step still runs: that step saves the same copy when it returns.
function releaseAndSave (record, { save, running = () => false, now = Date.now, shared } = {}) {
  const dropped = releaseStalledTargets(record, { now, shared })
  if (dropped.length && record && typeof save === 'function' && !running()) {
    try { Promise.resolve(save(record)).catch(() => {}) } catch { /* the next release tries again */ }
  }
  return dropped
}

module.exports = { releaseStalledTargets, releaseAndSave, AVOID_MS, PENDING_STALE_MS, SHAFT_STAGE_MS }
