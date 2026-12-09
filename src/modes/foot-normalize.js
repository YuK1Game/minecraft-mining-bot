'use strict'

// Normalizes an off-grid, airborne, obstructed or rim-perched foot position so
// an ordinary grid walk can start. Keeps all recovery attempts in one bounded
// pipeline instead of scattering ad-hoc retries across callers.
const BODY_RE = /current footprint has no known safe support/
const RIM_RE = /starting footprint has no known safe support|Partial (?:recenter|ledge descent) lacks bounded known support/
const LANDING_RE = /supported landing|Low block step-down lacks bounded known support/

async function normalizeFootOrigin ({ target, startWalk, readFailure, getFeet, offGrid, freeBody, footing, stepOff, land }) {
  const matches = re => {
    const { said = '', why = '' } = readFailure()
    return re.test(said) || re.test(why ?? '')
  }

  let started = await startWalk()
  let footed = false
  const foot = async () => { footed = true; return footing(target) }
  if (!started && matches(BODY_RE) && await freeBody()) {
    started = await startWalk()
  }
  if (!started && matches(RIM_RE) && await foot()) {
    started = await startWalk()
  }
  const landing = !started && matches(LANDING_RE)
  if (landing && offGrid(getFeet()) && await stepOff(target)) {
    started = await startWalk()
  }
  if (!started && landing && await land()) {
    started = await startWalk()
    if (!started && offGrid(getFeet()) && await stepOff(target)) {
      started = await startWalk()
    }
    if (!started && matches(RIM_RE) && await foot()) {
      started = await startWalk()
    }
  }
  // Any other refusal while perched on a rim (footing itself does nothing unless the cell under the feet is air or the
  // body hangs off a ledge): pushed by an arrow off a cobblestone onto the air over a fire pit, the Bot stood on the
  // rim and every walk was refused 「No safe route found」, which no rule above reads (live 2026-12-10 08:05:19 JST,
  // (1933.31, 70, 1807.25), fire two below).
  if (!started && !footed && await foot()) {
    started = await startWalk()
  }
  return started
}

module.exports = { normalizeFootOrigin }
