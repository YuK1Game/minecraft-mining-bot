'use strict'

// The surface round the house and the mine's entrance is lit with torches until no cell there is dark
// (user 2026-12-01 02:48 JST: 「地上は周囲を湧き潰しできる仕様にできる？光源を１以上にしたい」).
// Bedrock spawns a hostile mob only at block light 0, by day too under an overhang or in a cave's mouth, and those
// walked out at the Bot while it built.
//
// - Where: within ANCHOR_M of the house's centre or of the mine's entrance, on the surface (light/surface-dark.js:
//   under the sky or a few cells in from it). Not on the house's plot (the build has its own torches), not in the
//   mine's entrance cells, never underground in the mine (the caller checks) and never while threatened.
// - What is dark is computed from the received blocks (light/block-light.js): Bedrock sends no light levels.
// - One torch a step: the dark cell the Bot can walk to with the most dark round it (light/torch-choice.js). A torch
//   counts only as the received torch block; a cell that did not take one rests for RETRY_MS, one the Bot could
//   not walk to for WALK_RETRY_MS. Standing on the house's plot (inside the house) the step waits.
// - Torches: those carried, down to KEEP_TORCHES (the mine works on with four, mining/mine-supplies.js, and refills
//   itself). With no torch to spare, one batch is made from carried coal or charcoal and a stick (sticks from
//   planks); nothing is fetched or smelted for it.
// - The survey is kept while the Bot stays near its centre and is run a few milliseconds at a time.
const { darkSurvey, addTorch } = require('./light/surface-dark')
const { runSliced } = require('./light/sliced')
const { chooseTorchCell } = require('./light/torch-choice')
const { createTorchPorts } = require('./player-torch-ports')
const { planTorchRestock } = require('./player-torch-supply')
const { cellKey } = require('../movement/plan-cache')

const TORCH = 'minecraft:torch'
const ANCHOR_M = 32, NEAR_M = ANCHOR_M + 8, LEVEL_M = 14, HALF = 20, WALK_M = 16, FAR_WALK_M = 30, REACH = 3.5
const ROUND_M = 20, ROUND_NEAR_M = 8, ROUND_AGAIN_MS = 2 * 60 * 60000
const KEEP_TORCHES = 4, KEEP_STICKS = 2
const MINE_RESERVE = 16
// While the base's expansion is still to come its closing bundle needs BUNDLE_TORCHES: lighting the surface down to
// four, the bundle asked for logs to make them again and the two took turns for an hour (live 2026-12-02 00:00-00:58
// JST, torches 35 -> 18, 「log 0/2」).
const BUNDLE_TORCHES = 16
const bundlePending = record => { const guard = record?.early?.waterguard; return guard?.starter?.ready === true && guard.starter.upgrade?.completed !== true }
const AGAIN_MS = 1500, IDLE_MS = 60000, NO_TORCH_MS = 60000, RETRY_MS = 30 * 60000, WALK_RETRY_MS = 5 * 60000, SURVEY_MS = 90000, SURVEY_MOVE_M = 10, MISS_LIMIT = 3, MISS_MS = 5 * 60000
const key = at => `${at.x},${at.y},${at.z}`
const count = (inventory, name) => (inventory?.items ?? []).filter(item => item?.name === name && item.count > 0).reduce((sum, item) => sum + item.count, 0)

// On the expedition-only route the rest of the future warehouse is open
// ground. Protect the rotated starter and its exterior step, not an empty
// expansion site. An upgrade in progress retains its full reservation.
function starterPlot (shared, record) {
  const origin = shared?.playerHouse?.origin, state = record?.early?.waterguard
  const { starterRoute, starterHome } = require('./house/expedition-home')
  if (!starterRoute(shared?.expeditionStarterOnly, state) || !starterHome(state)) return null
  const starter = require('./house/waterguard-starter-blueprint')
  if (!starter.isStarter(origin)) return null
  const points = starter.plan(origin).cells.map(c => c.position)
  const xs = points.map(p => p.x), zs = points.map(p => p.z)
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) }
}

function pathToMine (shared, record, plot) {
  const door = require('./house/waterguard-starter-access').layout(shared.playerHouse.origin).outer.outside
  const end = record?.early?.mine?.branch?.plan?.shaft?.approach ?? door
  const dx = end.x - door.x, dz = end.z - door.z, lengthSq = dx * dx + dz * dz
  return p => {
    const x = p.x + 0.5 - door.x, z = p.z + 0.5 - door.z
    const t = lengthSq ? Math.max(0, Math.min(1, (x * dx + z * dz) / lengthSq)) : 0
    return Math.hypot(x - dx * t, z - dz * t) <= 5 ||
      (p.x >= plot.minX - 4 && p.x <= plot.maxX + 4 && p.z >= plot.minZ - 4 && p.z <= plot.maxZ + 4)
  }
}

// The places kept lit, each with the cells left alone round it.
function anchors (shared, record) {
  const out = [], origin = shared?.playerHouse?.origin
  if (origin && [origin.x, origin.y, origin.z].every(Number.isFinite)) {
    const site = require('./house/waterguard-site')
    const b = starterPlot(shared, record) ?? (site.tagged(origin) ? site.siteBounds(origin) : { minX: origin.x - 2, maxX: origin.x + 8, minZ: origin.z - 2, maxZ: origin.z + 11 })
    out.push({ id: 'house', x: (b.minX + b.maxX) / 2, y: origin.y, z: (b.minZ + b.maxZ) / 2, skip: cell => cell.x >= b.minX - 1 && cell.x <= b.maxX + 1 && cell.z >= b.minZ - 1 && cell.z <= b.maxZ + 1 })
  }
  const plan = record?.early?.mine?.branch?.plan, top = plan?.shaft?.topLanding ?? plan?.shaft?.approach
  if (top && [top.x, top.y, top.z].every(Number.isFinite)) {
    const { reservedShaftCell } = require('./mining/mine-location')
    out.push({ id: 'mine', x: top.x, y: top.y, z: top.z, skip: cell => reservedShaftCell(plan, cell) || Math.abs(cell.x - Math.floor(top.x)) <= 1 && Math.abs(cell.z - Math.floor(top.z)) <= 1 })
  }
  return out
}

// With nothing dark left where the Bot stands, the rest of the kept ground is looked at: nine points round each
// anchor, ROUND_M apart, each again after ROUND_AGAIN_MS. A point the Bot cannot walk to counts as looked at.
async function patrol (ctx, state, near, feet, now, rest) {
  const seen = state.seen ??= new Map(), points = []
  for (const a of near) for (const dx of [-ROUND_M, 0, ROUND_M]) for (const dz of [-ROUND_M, 0, ROUND_M]) points.push({ id: `${a.id}:${dx},${dz}`, x: a.x + dx, z: a.z + dz })
  const away = point => Math.hypot(point.x - feet.x, point.z - feet.z)
  for (const point of points) if (away(point) <= ROUND_NEAR_M) seen.set(point.id, now())
  const next = points.filter(point => now() - (seen.get(point.id) ?? -Infinity) >= ROUND_AGAIN_MS).sort((a, b) => away(a) - away(b))[0]
  if (!next) return rest(IDLE_MS)
  seen.set(next.id, now())
  state.survey = null
  await ctx.hands?.approach?.({ x: next.x, z: next.z }, ROUND_NEAR_M - 2)
  return ctx.cancelled() ? null : { phase: 'working', reason: '湧き潰しの残りを確かめるため、拠点のまわりを見て回ります。' }
}

async function lightSurface (ctx, record = ctx.memory, { now = Date.now, onRoute = false } = {}) {
  const shared = ctx.shared, state = shared.playerSurfaceLight ??= { nextAt: 0, rested: new Map(), placed: 0, misses: 0, survey: null }
  if (now() < state.nextAt || ctx.runtime.raw?.()?.dimension !== 'overworld') return null
  state.nextAt = now() + AGAIN_MS
  const feet = ctx.getFeet?.(), inventory = ctx.runtime.inventory?.()
  if (!feet || inventory?.known !== true || inventory.uncertain || shared.inventoryUncertain) return null
  const near = anchors(shared, record).filter(a => Math.hypot(feet.x - a.x, feet.z - a.z) <= NEAR_M && Math.abs(feet.y - a.y) <= LEVEL_M)
  if (!near.length) { state.nextAt = now() + 10000; return null }
  const rest = ms => { state.nextAt = now() + ms; return null }
  // Inside the house the way out is the door routine's, not this step's: from the furnace every spot was 「近づけ
  // ませんでした」 at once and rested for half an hour (live 2026-12-01 03:46 and 03:50 JST, feet (15328, 79, 11514)).
  const here = { x: Math.floor(feet.x), y: Math.floor(feet.y + 0.001), z: Math.floor(feet.z) }
  if (near.some(a => a.skip(here))) return rest(5000)

  // Torches to spare, or one batch made of what is carried.
  const dry = require('./house/expedition-home').starterRoute(shared.expeditionStarterOnly, record?.early?.waterguard)
  // In transit for an active mine order, light only what can be reached
  // from the route. A patrol here led from Y95 to Y71 during tree felling
  // and used up the torches the next descent was waiting for.
  const order = record?.early?.mine?.branch?.request
  const supply = dry && order?.resource && order.delivered !== true
  const plot = starterPlot(shared, record)
  if (onRoute && !plot) return null
  const passing = onRoute || supply || !!plot && record.early?.reserveReady === true
  if (supply && count(inventory, TORCH) <= MINE_RESERVE) {
    // The final diamonds can be consumed underground. Their order still
    // belongs to the mine until the unfinished section is reconciled.
    // On the home refit, protect an ordinary descent's eight lights.
    if (!plot || order.resource !== 'diamond' || order.requester !== 'early' || order.sweep ||
        record.goal?.key !== 'early.home_reserve' || count(inventory, TORCH) <= 8 ||
        !require('./dragon-diamond').diamondNeed(inventory, ctx.runtime.armor?.()).done) return null
  }
  if (onRoute && count(inventory, TORCH) <= KEEP_TORCHES) return null
  const kept = KEEP_TORCHES + (!dry && bundlePending(record) ? BUNDLE_TORCHES : 0)
  if (count(inventory, TORCH) <= kept) {
    const plan = planTorchRestock(inventory, { target: kept + 4, keepCoal: 0, keepSticks: KEEP_STICKS })
    const output = plan.action === 'craft_torch' ? TORCH : plan.action === 'craft_sticks' ? 'minecraft:stick' : null
    if (!output) return rest(NO_TORCH_MS)
    const made = await createTorchPorts({ operations: ctx.operations, getBlock: ctx.getBlock, getInventory: () => ctx.runtime.inventory(), disposed: ctx.cancelled }).craft(output)
    if (!made) return rest(NO_TORCH_MS)
    return { phase: 'working', reason: output === TORCH ? '湧き潰し用の松明を作りました。' : '湧き潰し用の松明の棒を作りました。' }
  }

  // What is dark round here.
  let survey = state.survey
  const stale = !survey || now() - survey.at > SURVEY_MS || Math.hypot(feet.x - survey.centre.x, feet.z - survey.centre.z) > SURVEY_MOVE_M || Math.abs(feet.y - survey.centre.y) > 4
  if (stale) {
    const kept = cell => !near.some(a => Math.hypot(cell.x + 0.5 - a.x, cell.z + 0.5 - a.z) <= ANCHOR_M) || near.some(a => a.skip(cell))
    survey = await runSliced(darkSurvey({ getBlock: ctx.getBlock, centre: feet, half: HALF, skip: kept }), { cancelled: ctx.cancelled })
    if (!survey || ctx.cancelled()) return null
    survey.at = now()
    state.survey = survey
  }
  state.dark = survey.dark.length
  const reach = ctx.cells?.()
  const walkable = reach?.size > 0 ? cell => reach.has(cellKey(cell.x, cell.y, cell.z)) : () => true
  const at = ctx.getFeet() ?? feet
  const usable = cell => (state.rested.get(key(cell)) ?? 0) > now() || !walkable(cell) || cell.x === Math.floor(at.x) && cell.z === Math.floor(at.z)
  const along = plot && passing && pathToMine(shared, record, plot)
  const route = along ? survey.dark.filter(along) : survey.dark
  // A lit bend in the path can still reach dark ground around the
  // entrance. Project a single nearby source through received terrain
  // before spending it. Only a placement receipt updates the survey.
  const rejected = new Set()
  const nearby = () => {
    const rested = cell => rejected.has(cell) || usable(cell)
    const direct = chooseTorchCell(route, at, { walk: REACH, rested })
    if (direct || !along || !route.length) return direct
    const edge = chooseTorchCell(route, at, { walk: REACH, rested, range: 13, spots: survey.cells.filter(along) })
    return edge && survey.box.wouldLight(edge, route, 14) ? edge : null
  }
  let spot = passing ? nearby()
    : chooseTorchCell(survey.dark, at, { walk: WALK_M, rested: usable }) ?? chooseTorchCell(survey.dark, at, { walk: FAR_WALK_M, rested: cell => (state.rested.get(key(cell)) ?? 0) > now() })
  const torches = createTorchPorts({ operations: ctx.operations, getBlock: ctx.getBlock, getInventory: () => ctx.runtime.inventory(), disposed: ctx.cancelled })
  if (passing && spot && ctx.operations.interactions?.previewPlace) {
    const slot = await torches.torchSlot()
    if (slot == null || ctx.cancelled() || shared.inventoryUncertain) return null
    // A path can bend past a lower step whose top face is hidden. Use
    // the actual placement preview, not just the distance to its centre.
    while (spot) {
      const plan = ctx.operations.interactions.previewPlace({ position: spot, slot, face: 1 })
      if (plan?.ready && plan.expectedBlock === TORCH) break
      rejected.add(spot)
      spot = rejected.size < 8 ? nearby() : null
    }
  }
  if (!spot) return passing ? rest(5000) : patrol(ctx, state, near, at, now, rest)

  const dist = () => { const f = ctx.getFeet() ?? at; return Math.hypot(spot.x + 0.5 - f.x, spot.y - f.y, spot.z + 0.5 - f.z) }
  if (passing && dist() > REACH) return null
  const miss = (why, ms = RETRY_MS) => {
    state.rested.set(key(spot), now() + ms)
    if (++state.misses >= MISS_LIMIT) { state.misses = 0; state.nextAt = now() + MISS_MS }
    return { phase: 'working', reason: why }
  }
  if (dist() > REACH && !(await ctx.hands?.approach?.({ x: spot.x + 0.5, y: spot.y, z: spot.z + 0.5 }, 3)) || ctx.cancelled()) return ctx.cancelled() ? null : miss('湧き潰しの松明を置く場所へ近づけませんでした。', WALK_RETRY_MS)
  // The Bot's own cell cannot take a block.
  const f = ctx.getFeet() ?? at
  if (Math.floor(f.x) === spot.x && Math.floor(f.z) === spot.z && Math.abs(f.y - spot.y) < 1.8) return miss('湧き潰しの松明を置く場所に立っています。', 30000)
  const placed = await torches.place(spot)
  if (!placed) return miss(`(${spot.x}, ${spot.y}, ${spot.z}) に湧き潰しの松明を置けませんでした。`)
  state.misses = 0
  state.placed++
  const left = addTorch(survey, spot).length
  state.dark = left
  ctx.log?.(`プレイヤーモード: 地上の湧き潰しの松明を置きました (${spot.x}, ${spot.y}, ${spot.z})（近くの暗いマス 残り ${left}・松明 ${count(ctx.runtime.inventory(), TORCH)} 本）`)
  return { phase: 'working', reason: `地上を松明で湧き潰ししています（近くの暗いマス 残り ${left}）。` }
}

module.exports = { lightSurface, anchors, ANCHOR_M, KEEP_TORCHES, BUNDLE_TORCHES }
