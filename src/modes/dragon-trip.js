'use strict'

// One long trip of the expedition, owned by the step that asked for it.
//
// A long trip runs by itself once started (leg after leg, src/travel/long-travel.js).
// The expedition used to start one and return, and its next two-second step ran
// between two legs: hunting, cooking or a dug walk began while the trip was still
// walking, and each refused the other (live 2026-11-18 20:30-20:35 JST: with
// raw meat in hand the food step and a trip to a search point took turns for five
// minutes, 「CHUNK_TRAVEL_BUSY」 and 「前の操作が完了するまで待ってください。」,
// 60-70 m from the base; 18:19-18:31 JST the same between the mine walk and a trip).
//
// Here the step keeps the trip until it ends:
// - a trip nobody is watching (left by an interrupted step) is cancelled first;
// - the step waits for its own trip (operation id), so nothing else of the
//   expedition starts meanwhile;
// - it cancels the trip when the step is cancelled, when what the trip was looking
//   for has come into view (`until`), or when the trip has not come STALL_M closer
//   for STALL_MS (never while the night pit holds it);
// - a trip that is no longer its own is left alone.
//
// What the trip tells its goal (goal/goal-ledger.js; `goal` and `destination` are optional):
// - closer to this destination than ever is a mark, the arrival one confirmed step. A walk to and fro sets neither;
// - a trip that stalled or ended short is one failure of this way from this place. After three the trip is not
//   started from here again (`ended: 'spent'`): the step decides without it until the Bot stands somewhere else.
//   A trip that is refused at once (another operation is ending) is asked again two seconds later: one failure
//   per PACE_MS at most, so three refusals in six seconds do not spend the way.
// - while the trip holds for the night (its phase 'night': in its own pit, or where no pit could be made) the step waits on
//   purpose for the morning: `goal.wait('DAWN')`, the expedition's night wait (goal/goal-ledger.js WAITS). Unnamed, the
//   night in the trip's pit counted as a stall of the goal, and the goal's decisions let go of what the step held: every
//   mine site of the new world was retired at nightfall with MINE_ENTRANCE_STALLED, each on the way to it or from it far
//   from the bed, the stall lines naming the day's step and 「同じ1歩が 524 秒」 (live 2026-12-24 17:20, 18:15, 21:38 JST,
//   12-25 01:13 and 01:52 JST).
const STALL_MS = 240000, STALL_M = 8, POLL_MS = 500, PACE_MS = 60000
const cell = (at, size) => at && Number.isFinite(at.x) && Number.isFinite(at.z) ? `${Math.floor(at.x / size)},${Math.floor(at.z / size)}` : null

async function expeditionTrip ({ start, status, cancel, cancelled = () => false, until = null, resting = () => false, log = () => {},
  now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), stallMs = STALL_MS, pollMs = POLL_MS, goal = null, destination = null, getFeet = () => null } = {}) {
  const stop = async () => { try { await cancel() } catch { /* The trip ends by itself; the next step reads its state. */ } }
  const place = cell(destination, 16)
  const failure = () => ({ stage: 'trip', target: place, code: 'TRIP_FAILED', state: { from: cell(getFeet(), 16) } })
  if (goal && place && goal.spent(failure())) return { ...(status() ?? {}), ended: 'spent' }
  if (status()?.busy === true) await stop()
  const begun = await start()
  const id = begun?.operationId ?? status()?.operationId ?? null
  const mine = () => { const trip = status(); return trip?.busy === true && (trip.operationId ?? null) === id }
  let best = Infinity, bestAt = now(), why = null, dark = false
  const night = on => { if (on === dark) return; dark = on; try { goal?.wait?.(on ? 'DAWN' : null) } catch { /* The goal reads the next look. */ } }
  while (mine()) {
    night(status()?.phase === 'night')
    if (cancelled()) { why = 'cancelled'; break }
    let found = false
    try { found = typeof until === 'function' && until() === true } catch { /* Not in view. */ }
    if (found) { why = 'found'; break }
    const left = status()?.remaining
    const feet = getFeet()
    const progressLeft = Number.isFinite(left) && Number.isFinite(destination?.y) && Number.isFinite(feet?.y)
      ? Math.hypot(left, feet.y - destination.y)
      : left
    if (place && Number.isFinite(progressLeft)) goal?.mark('trip:' + place, progressLeft)
    if (resting() || (Number.isFinite(progressLeft) && progressLeft < best - STALL_M)) { if (Number.isFinite(progressLeft)) best = Math.min(best, progressLeft); bestAt = now() }
    if (now() - bestAt >= stallMs) { why = 'stalled'; break }
    await sleep(pollMs)
  }
  night(false)
  if (why && mine()) {
    const left = status()?.remaining
    if (why === 'stalled') log(`遠征: 長距離移動が ${Math.round(stallMs / 60000)} 分進まないため、取り消して次の判断へ進みます（残り ${Number.isFinite(left) ? Math.round(left) : '?'}m）`)
    if (why === 'found') log(`遠征: 探していたものが見つかったため、長距離移動を取り消します（残り ${Number.isFinite(left) ? Math.round(left) : '?'}m）`)
    await stop()
  }
  const final = status() ?? {}
  // Ended at dusk for the house bed (long-travel-runtime.js `travelNightYield`): no failure of this way from here.
  if (!why && final.reason === 'LONG_TRAVEL_NIGHT_HOME') why = 'night'
  if (goal && place && why !== 'cancelled' && why !== 'found' && why !== 'night') {
    if (final.phase === 'arrived') goal.step('arrived:' + place)
    else {
      const noted = goal.fail(failure(), { paceMs: PACE_MS })
      if (noted.exhausted) log(`遠征: ${Math.floor(destination.x)}, ${Math.floor(destination.z)} への長距離移動は、この場所から ${noted.count} 回とも着かなかったため、場所が変わるまで始めません（${final.reason ?? why ?? '理由不明'}）`)
    }
  }
  return { ...final, ended: why ?? 'finished' }
}

module.exports = { expeditionTrip, STALL_MS, STALL_M }
