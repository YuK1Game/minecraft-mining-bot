'use strict'

// The base's own infinite water source (user 2026-11-29 23:13 JST: 「作って」, to whether an infinite water source is
// made near the base). The water walls take 626 bucket uses. With the only water 50 m off and 16 blocks down a lake,
// every refill was a long trip. A 2×2 pit of natural ground just outside the plot, one block deep, gets two buckets
// poured into opposite corners. The other two corners fill themselves and all four become sources that refill forever.
// Success is only the four received source blocks (actions/waterguard-use.js `pour`).
const site = require('./waterguard-site')
const key = p => `${p.x},${p.y},${p.z}`
const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const source = b => b?.known === true && /^minecraft:(?:flowing_)?water$/.test(b.name ?? '') && (b.properties?.liquid_depth?.value ?? b.properties?.liquid_depth) === 0 && !b.extra?.length
const solid = b => b?.known === true && b.boundingBox === 'block' && !b.extra?.length && !/water|lava|leaves|log|chest|door|trapdoor|bed/.test(b.name ?? '')
const open = b => b?.known === true && (AIR.test(b.name ?? '') || site.open(b) && !site.treePart(b))
const FAR = 20, FAR_Y = 4, RING = 8

// The pit's four cells and its two pouring corners, from received terrain only: the ground surface at one height, solid
// under and around it, open above, and outside the plot and its rim. Nearest to the plot's middle first.
function poolSite (getBlock, origin) {
  if (!origin) return null
  const b = site.siteBounds(origin), mid = { x: (b.minX + b.maxX) / 2, z: (b.minZ + b.maxZ) / 2 }
  const surface = (x, z) => {
    for (let y = origin.y + 4; y >= origin.y - 6; y--) {
      const at = getBlock(x, y, z)
      if (at?.known !== true) return null
      if (site.ground(at)) return open(getBlock(x, y + 1, z)) ? y : null
      if (!open(at)) return null
    }
    return null
  }
  let best = null
  for (let x = b.minX - RING; x <= b.maxX + RING; x++) for (let z = b.minZ - RING; z <= b.maxZ + RING; z++) {
    // The pit and the ring of ground around it stay off the plot and its rim (siteBounds already includes the rim).
    if (x + 2 >= b.minX - 1 && x - 1 <= b.maxX + 1 && z + 2 >= b.minZ - 1 && z - 1 <= b.maxZ + 1) continue
    const y = surface(x, z)
    if (y == null) continue
    const cells = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([dx, dz]) => ({ x: x + dx, y, z: z + dz }))
    if (!cells.every(c => surface(c.x, c.z) === y && solid(getBlock(c.x, y - 1, c.z)))) continue
    let walled = true
    for (let dx = -1; dx <= 2 && walled; dx++) for (let dz = -1; dz <= 2; dz++) {
      if (dx >= 0 && dx <= 1 && dz >= 0 && dz <= 1) continue
      if (dx !== -1 && dx !== 2 && dz !== -1 && dz !== 2) continue
      if ((dx === -1 || dx === 2) && (dz === -1 || dz === 2)) continue // corners do not hold the water in
      if (!solid(getBlock(x + dx, y, z + dz))) { walled = false; break }
    }
    if (!walled) continue
    const cost = Math.hypot(x + 1 - mid.x, z + 1 - mid.z)
    if (!best || cost < best.cost) best = { cost, cells, corners: [cells[0], cells[3]] }
  }
  return best ? { cells: best.cells, corners: best.corners } : null
}

const poolHolder = state => state?.starter?.upgrade ?? state ?? null
const made = (getBlock, pool) => !!pool?.cells?.length && pool.cells.every(c => source(getBlock(c.x, c.y, c.z)))
// A finished pool where any received cell is no longer a water source (e.g., drained dry or damaged) needs repair.
// Unreceived cells are never treated as dry.
const poolBroken = (getBlock, pool) => !!pool?.cells?.length && typeof getBlock === 'function' && pool.cells.some(c => {
  const b = getBlock(c.x, c.y, c.z)
  return b?.known === true && !source(b)
})

// How many water buckets are still needed to pour the pool's opposite corners (0..2).
function poolWaterNeeded (getBlock, pool) {
  if (!pool?.corners?.length || typeof getBlock !== 'function') return 2
  return pool.corners.filter(c => !source(getBlock(c.x, c.y, c.z))).length
}

// Whether the pit is wanted now: the base is still unfinished, no intact nearby infinite source is available, and a
// bucket is carried (full or empty). One is enough: the second corner is a second trip. With two asked for, the Bot
// that made the one bucket of its plan never made the pool and began the build with its water 58 m off (live
// 2026-12-02 02:08 JST; owner: 「水バケツで無限水源ちゃんと作れてる？」).
function poolWanted (ctx, state) {
  const upgrade = poolHolder(state), origin = state?.origin
  if (!upgrade || !origin || state.done === true) return false
  const broken = poolBroken(ctx.getBlock, upgrade.pool)
  if (upgrade.pool?.done && !broken) return false
  const inv = ctx.getInventory?.() ?? ctx.runtime?.inventory?.()
  const held = name => (inv?.items ?? []).filter(row => row.name === `minecraft:${name}` && row.count > 0).reduce((sum, row) => sum + row.count, 0)
  if (held('bucket') + held('water_bucket') < 1) return false
  if (broken) return true
  const at = upgrade.waterSource, b = site.siteBounds(origin), mid = { x: (b.minX + b.maxX) / 2, z: (b.minZ + b.maxZ) / 2 }
  const atBlock = at && typeof ctx.getBlock === 'function' ? ctx.getBlock(at.x, at.y, at.z) : null
  const atDry = atBlock?.known === true && !source(atBlock)
  return !at || atDry || Math.hypot(at.x - mid.x, at.z - mid.z) > FAR || Math.abs(at.y - origin.y) > FAR_Y
}

// The pool's step, or null: the site is looked for once and kept; three failed makings and it is left.
function poolStep (ctx, state) {
  const up = poolHolder(state)
  if (!up || !poolWanted(ctx, state)) return null
  up.pool ??= {}
  if (!up.pool.cells) {
    const found = poolSite(ctx.getBlock, state.origin)
    if (found) Object.assign(up.pool, found)
    else up.pool.noSite = (up.pool.noSite ?? 0) + 1
  }
  if (!up.pool.cells || (state.failures?.['upgrade:pool']?.tries ?? 0) >= 3) return null
  return { id: 'upgrade:pool', kind: 'pool', pool: up.pool, item: 'water_bucket', nativeItem: 'minecraft:water_bucket', position: { ...up.pool.cells[0] }, cells: up.pool.cells.map(c => ({ ...c })), expectedCells: [], dependencies: [], origin: state.origin }
}

// The pool made: it is the water from now on.
function poolMade (ctx, state) {
  const up = poolHolder(state)
  up.pool = { ...up.pool, done: true }
  up.waterSource = { ...up.pool.corners[0] }
  delete up.waterProof
  ctx.log?.(`プレイヤーモード: 拠点の横に無限水源（2×2）を作りました (${up.pool.corners[0].x}, ${up.pool.corners[0].y}, ${up.pool.corners[0].z})`)
}

// Before the build's first watering (the upgrade began without a pool: an older checkpoint, or the pit's site was not
// received then): the pool is made first. `run(step)` executes the step. Null when no pool is to be made; otherwise
// { made } with the state updated, or { made: false, out } for a making that did not end.
async function poolBeforeWatering (ctx, state, run) {
  // Four received sources are the pool, whatever the makings before said (three failures and it was left: live
  // 2026-12-02 02:42 JST, the pool made and the water still fetched 58 m off).
  const up = poolHolder(state), known = up?.pool
  if (known?.done && poolBroken(ctx.getBlock, known)) {
    known.done = false
    known.said = false
    delete state.failures?.['upgrade:pool']
    const ws = up.waterSource
    if (ws && known.cells.some(c => key(c) === key(ws))) delete up.waterSource
    ctx.log?.(`プレイヤーモード: 拠点横の無限水源（2×2）の水がなくなっているため、作り直します (${known.cells[0].x}, ${known.cells[0].y}, ${known.cells[0].z})`)
  }
  if (known?.cells && !known.done && made(ctx.getBlock, known)) { delete state.failures?.['upgrade:pool']; poolMade(ctx, state); return { made: true } }
  const step = poolStep(ctx, state)
  if (!step) return null
  if (!up.pool.said) { up.pool.said = true; ctx.log?.(`プレイヤーモード: 給水の前に、拠点の横 (${step.position.x}, ${step.position.y}, ${step.position.z}) に無限水源（2×2）を作ります`) }
  const out = await run(step)
  if (out?.status === 'completed' && out.serverConfirmed === true) { poolMade(ctx, state); return { made: true, out } }
  if (out?.retrySafe !== false && !ctx.cancelled?.()) state.failures['upgrade:pool'] = { tries: Math.min(3, (state.failures['upgrade:pool']?.tries ?? 0) + 1), code: out?.code }
  return { made: false, out }
}

module.exports = { poolSite, poolHolder, poolWaterNeeded, poolWanted, poolStep, poolMade, poolBeforeWatering, made, poolBroken, source, FAR }
