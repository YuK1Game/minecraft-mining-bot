'use strict'

// The long trip's own way on when no walk leads on.
//
// A long trip plans walks only (one block up or down, open surface). Where no
// walk leads on it failed the same pass from the same feet, and every caller
// grew its own answer for its own place: a dug way out of the house, off the
// door step, home from the overhang, up from a cave before an expedition trip
// (2026-11-18/19, the user: 「Aを修正したらBでルート探索失敗…不毛な修正繰り返して
// いたりしないですか？」). The answer belongs to the trip itself:
// - a pass in which neither the relay point nor a chunk leg moved the Bot
//   asks here once before it counts as failed;
// - in water (the body's own column or one it reaches into): the water exit
//   (`dry`) first, and nothing else from there;
// - under received natural ground: the shared way up (`climb`) first;
// - otherwise: a received cell to stand on, AHEAD_MIN..AHEAD_MAX cells toward
//   the destination (straight on first, then to either side), is reached by
//   the route that walks, digs, stacks and bridges (`build`, received terrain
//   only, bounded search). Up to TRIES cells are tried.
// - Moved counts by the feet only (MOVED_M or more). A cell the detour could
//   not leave is not tried again for REST_MS.
const AHEAD_MIN = 6, AHEAD_MAX = 12, UP = 12, DOWN = 10, TRIES = 3, MOVED_M = 3, REST_MS = 60000
// Out of the same water again and again: the walk on leads back into it. Live 2026-12-09 08:39-08:51 JST, a pond in a
// hollow walled 3-4 high to the north and west (15359, 62, 11616): 「水から上がりました」 39 times, each pass counted as
// moved, the walk went back into the water, and the dig-and-stack way never ran until the trip gave up the place. From
// the DRY_AGAIN-th exit of the same water within DRY_MS the detour goes on, from the dry cell, to the dig-and-stack way.
const DRY_AGAIN = 2, DRY_MS = 5 * 60000, DRY_NEAR = 2
// No climb when the destination lies lower: under a hill the cover is the hill itself, not a cave roof. Live 2026-12-09
// 18:31-18:37 JST, the trip to the nether gate (15462, 72, 11654) from beside the house (15357, 77, 11522): the walk came
// back to one column 4 times, the climb stacked 49 cells straight up through the hill to y 129, and from the hilltop the
// trip walked to and fro for 6 minutes without the distance falling (the same trip at 17:22 went along the low ground
// in 10 minutes). The same rule as the expedition's own rise (modes/dragon-rise.js ABOVE_M): with the destination's
// height known and the feet CLIMB_ABOVE_M or more above it, the dig-and-stack way toward the destination runs instead.
const CLIMB_ABOVE_M = 4
const ANGLES = [0, 30, -30, 60, -60, 90, -90]
const PASSABLE = /^minecraft:(?:air|cave_air|void_air|short_grass|tall_grass|fern|large_fern|leaf_litter|dandelion|poppy|snow)$/

const solid = block => block?.known === true && block.boundingBox === 'block' && !/water|lava|leaves|_door$|chest|_bed$/.test(block.name ?? '')
const open = block => block?.known === true && (block.boundingBox === 'empty' && !/water|lava|fire|cobweb|powder_snow|portal/.test(block.name ?? '') || PASSABLE.test(block.name ?? ''))

// Standing on a thin floating ledge: at most ALOFT_SOLID solid cells under the feet, then ALOFT_GAP open cells.
// No walk or standpoint leads off its cliffs, and the stand cells toward the destination are on the ledge itself: the
// detour walked to and fro on a floating island 27 over the ground (live 2026-12-07 12:14-12:25 JST, (15334, 137,
// 11379), 「掘る・積む道で進みます（13 歩・掘る 0 個・自分の柱を下りる 0 段」 every 20 s). The way down is asked
// first: a received stand ALOFT_GAP or more lower with ground beside it (down the own pillar, or off a low edge).
const ALOFT_GAP = 8, ALOFT_SOLID = 4, ALOFT_PAD = 24, ALOFT_DEPTH = 48
function aloft (getBlock, feet) {
  const x = Math.floor(feet.x), z = Math.floor(feet.z)
  let y = Math.floor(feet.y + 0.001) - 1, under = 0
  while (under < ALOFT_SOLID && solid(getBlock(x, y, z))) { y--; under++ }
  if (!under) return false
  for (let k = 0; k < ALOFT_GAP; k++) if (!open(getBlock(x, y - k, z))) return false
  return true
}
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const grounded = (getBlock, c) => SIDES.some(([dx, dz]) => [-1, 0, 1].some(dy =>
  solid(getBlock(c.x + dx, c.y + dy - 1, c.z + dz)) && open(getBlock(c.x + dx, c.y + dy, c.z + dz)) && open(getBlock(c.x + dx, c.y + dy + 1, c.z + dz))))

// Received cells to stand on toward the destination, best first.
function standpoints (getBlock, feet, destination) {
  const heading = Math.atan2(destination.z - feet.z, destination.x - feet.x)
  const left = Math.hypot(destination.x - feet.x, destination.z - feet.z)
  const fy = Math.floor(feet.y + 0.001), seen = new Set(), found = []
  const wantY = Number.isFinite(destination?.y) ? destination.y : null
  for (const angle of ANGLES) for (const far of [AHEAD_MAX, 9, AHEAD_MIN]) {
    if (far > left + 2) continue
    const a = heading + angle * Math.PI / 180
    const x = Math.floor(feet.x + Math.cos(a) * far), z = Math.floor(feet.z + Math.sin(a) * far)
    if (seen.has(`${x},${z}`)) continue
    seen.add(`${x},${z}`)
    for (let y = fy + UP; y >= fy - DOWN; y--) {
      if (!solid(getBlock(x, y - 1, z)) || !open(getBlock(x, y, z)) || !open(getBlock(x, y + 1, z))) continue
      const dy = y - fy
      const towardY = wantY !== null && ((wantY > fy + 2 && dy > 0 && y <= wantY + 2) || (wantY < fy - 2 && dy < 0 && y >= wantY - 2))
      const heightCost = towardY ? Math.abs(dy) * 0.25 : Math.abs(dy)
      found.push({ x, y, z, dy, score: Math.abs(angle) / 15 + heightCost - far / 4 })
      break
    }
  }
  // A destination well below takes no stand above the feet while one level or lower is there: from a mountain's
  // overhang the Bot went down to y 152-157 (aloft) and the stand ahead brought it back up to y 161-163, ten times in
  // nine minutes with the mine 55 m below (live 2026-12-11 20:09-20:18 JST, (15355, 11404)).
  const down = wantY !== null && wantY < fy - 2 ? found.filter(spot => spot.dy <= 0) : found
  return (down.length ? down : found).sort((a, b) => a.score - b.score).map(({ dy, ...spot }) => spot)
}

function createTravelDetour ({ getFeet, getBlock, covered = () => false, climb = null, wet = () => false, dryConfirmed = () => wet() === false, dry = null, onWet = () => {}, build, log = () => {}, now = Date.now, restMs = REST_MS } = {}) {
  let rested = null, dried = []
  const cellOf = feet => `${Math.floor(feet.x)},${Math.floor(feet.y + 0.001)},${Math.floor(feet.z)}`
  const movedFrom = start => { const feet = getFeet(); return !!feet && Math.hypot(feet.x - start.x, feet.y - start.y, feet.z - start.z) >= MOVED_M }
  return async function detour (destination, { aborted = () => false } = {}) {
    let start = getFeet()
    if (!start || !destination || ![destination.x, destination.z].every(Number.isFinite)) return { ok: false, code: 'DETOUR_NO_POSITION' }
    const here = cellOf(start)
    if (rested?.at === here && now() < rested.until) return { ok: false, code: 'DETOUR_RESTING' }
    const fail = code => { rested = { at: cellOf(getFeet() ?? start), until: now() + restMs }; return { ok: false, code } }
    // A body in water (or reaching into it from the edge) leaves the water first: nothing is dug or stacked from there.
    if (typeof dry === 'function' && wet() === true) {
      log('長距離移動: 歩く道がなく水に入っているため、先に水から上がります')
      // The trip's own walk led into water: later plans keep out of water for a while (travel-relay-planner.js).
      try { onWet() } catch {}
      let out = null
      try { out = await dry(aborted) } catch (error) { out = { ok: false, reason: String(error?.message ?? error).slice(0, 80) } }
      if (aborted()) return { ok: false, code: 'DETOUR_CANCELLED' }
      if (!dryConfirmed()) {
        if (movedFrom(start)) return { ok: false, code: 'DETOUR_WET_PROGRESS' }
        return fail(`DETOUR_WET:${String(out?.reason ?? '').slice(0, 40)}`)
      }
      const t = now(), near = c => Math.abs(c.x - start.x) <= DRY_NEAR && Math.abs(c.z - start.z) <= DRY_NEAR
      dried = dried.filter(c => t - c.at < DRY_MS)
      const again = dried.filter(near).length + 1
      dried.push({ x: start.x, z: start.z, at: t })
      if (again < DRY_AGAIN) return { ok: true, code: 'DETOUR_DRIED' }
      log(`長距離移動: 同じ水から ${again} 回上がりました。歩く道はまた水へ戻るため、ここから掘る・積む道で進みます`)
      start = getFeet() ?? start
    }
    const below = Number.isFinite(destination.y) && start.y >= destination.y + CLIMB_ABOVE_M
    if (typeof climb === 'function' && covered() === true && below) log(`長距離移動: 地下（y=${Math.floor(start.y)}）ですが、目的地（y=${Math.floor(destination.y)}）の方が低いため、上へは出ずに掘る・積む道で進みます`)
    // A way back to the bottom of our open shaft is not a way out.
    // Look above head height: a tunnel can already connect at feet level.
    const fx = Math.floor(start.x), fy = Math.floor(start.y + 0.001), fz = Math.floor(start.z)
    const under = covered() === true
    const opening = under && !below && typeof climb === 'function'
      ? require('../modes/player-sky-walk').skyWay({ block: getBlock, feet: start }).path?.at(-1)
      : { x: fx, y: fy, z: fz }
    const pit = !below && opening && SIDES.every(([dx, dz]) => [3, 4].every(dy =>
      solid(getBlock(opening.x + dx, opening.y + dy, opening.z + dz))))
    if (typeof climb === 'function' && under && !below && !pit) {
      log(`長距離移動: 歩く道がなく地下（y=${Math.floor(start.y)}）にいるため、地上へ出ます`)
      try { await climb(aborted) } catch (error) { log(`長距離移動: 地上へ出られませんでした（${String(error?.message ?? error).slice(0, 100)}）`) }
      if (covered() !== true || movedFrom(start)) return { ok: true, code: 'DETOUR_CLIMBED' }
      return fail('DETOUR_CLIMB_FAILED')
    }
    if (aloft(getBlock, start)) {
      const fy = Math.floor(start.y + 0.001)
      const down = { x: Math.floor(start.x), y: fy - ALOFT_DEPTH, z: Math.floor(start.z) }
      log(`長距離移動: 浮いた足場（y=${fy}）の上にいるため、先に下へ降ります`)
      const done = cell => cell.y <= fy - ALOFT_GAP && grounded(getBlock, cell)
      let low = null
      try { low = await build(down, { done, aborted, limits: { pad: ALOFT_PAD, rise: 4, maxNodes: 40000, maxMs: 4000, greed: 1 } }) } catch (error) { low = { ok: false, code: String(error?.code ?? error?.message ?? 'BUILD_FAILED').slice(0, 60) } }
      const now = getFeet()
      if (now && now.y <= start.y - 3) return { ok: true, code: 'DETOUR_DESCENDED' }
      log(`長距離移動: 浮いた足場から降りる道が見つかりません（${low?.code ?? '不明'}）`)
    }
    const candidates = standpoints(getBlock, start, destination)
    const banks = pit ? candidates.filter(p => p.y > fy && require('../modes/player-surface').openAbove(getBlock, p.x, p.y, p.z)) : []
    const spots = (banks.length ? banks : candidates).slice(0, TRIES)
    if (!spots.length) { log('長距離移動: 歩く道がなく、掘る・積む道の行き先（受信した立てるマス）も見つかりません'); return fail('DETOUR_NO_STANDPOINT') }
    let last = null
    for (const spot of spots) {
      if (aborted()) return { ok: false, code: 'DETOUR_CANCELLED' }
      log(`長距離移動: 歩く道がないため、掘る・積む道で (${spot.x}, ${spot.y}, ${spot.z}) へ進みます`)
      const done = cell => Math.abs(cell.x - spot.x) <= 1 && Math.abs(cell.z - spot.z) <= 1 && Math.abs(cell.y - spot.y) <= 1 &&
        (!banks.length || require('../modes/player-surface').openAbove(getBlock, cell.x, cell.y, cell.z))
      const limits = pit && spot.y > fy ? { sideSteps: true, allowShaft: false, greed: 12, pad: 4, rise: 3 } : null
      try { last = await build(spot, { done, aborted, ...(limits ? { limits } : {}) }) } catch (error) { last = { ok: false, code: String(error?.code ?? error?.message ?? 'BUILD_FAILED').slice(0, 60) } }
      if (movedFrom(start)) return { ok: true, code: 'DETOUR_BUILT' }
    }
    log(`長距離移動: 掘る・積む道でも進めませんでした（${last?.code ?? '不明'}）`)
    return fail(last?.code ?? 'DETOUR_FAILED')
  }
}

module.exports = { createTravelDetour, standpoints, aloft, AHEAD_MIN, AHEAD_MAX, REST_MS, CLIMB_ABOVE_M }
