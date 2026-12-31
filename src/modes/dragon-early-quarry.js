'use strict'

const { createBuildWalk } = require('./player-build-walk')
const { deepDark } = require('./deep-dark')
const { recordedFloors } = require('./player-tunnel-exit')
const { standable } = require('./house/house-steps')
const { low } = require('./low-block')
const { standClearOfLava } = require('../actions/obsidian-mining-safety')

const DEPTH = { raw_iron: 16, coal: 48, raw_gold: -16, redstone: -48, diamond: -48, obsidian: -55 }
const DIRECTIONS = [[1, 0], [0, 1], [-1, 0], [0, -1]]
// The short dig routes of the mine. `greed` leans the search toward the target (movement/build-route.js): through
// rock one step costs about eleven (two blocks mined), and with the plain distance as its guide the search spread
// over the whole box before it reached a cell six blocks away, and ended on its node limit.
// Real Realm 2026-11-20 14:28 JST (main ad1b4fc), in its own one-wide tunnel at y 20 with coal ore 5-6 blocks away:
// the routes to the sides of six coal ores ended twelve times in a row with BUILD_ROUTE_SEARCH_LIMIT (調べたマス 1100),
// about every 0.2 s, on every tick; then the heading of the mine was dug instead. In the 13:00 hour that line was
// logged 1,108 times, and an iron pickaxe (241 uses) was dug away in 33 minutes. The same routes are found within
// 620-750 cells, and with the lean within about 120 (test/dragon-ore-in-view.test.js, on the blocks received there).
const limits = { pad: 4, rise: 3, maxNodes: 550, maxMs: 200, greed: 8, allowShaft: false, blocks: 0 }
// Every heading of the mine failed from one cell: nothing is planned from that cell again.
const HEADINGS = 4
// A lava basin whose stand was not reached is not chosen again for BAD_LAVA_MS; a stand further than LEG_M is dug to a leg at a time.
const BAD_LAVA_MS = 20 * 60000, LEG_M = 10
// Leave after POND_MS without a new approach cut or after POUR_TRIES
// pours. Repeated walks and retries alone never extend the timeout.
const POND_MS = 3 * 60000, POUR_TRIES = 3
const point = p => ({ x: Math.floor(p.x), y: Math.floor(p.y + 0.05), z: Math.floor(p.z) })
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const same = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z
const liquidDepth = b => b?.properties?.liquid_depth?.value ?? b?.properties?.liquid_depth
const isLava = b => b?.known === true && /^(?:minecraft:)(?:flowing_)?lava$/.test(b.name ?? '')
const isFluid = b => b?.known === true && /^(?:minecraft:)(?:flowing_)?(?:water|lava)$/.test(b.name ?? '')
const isFalling = b => b?.known === true && /(?:gravel|(?:^|:|_)sand$|concrete_powder|anvil)/.test(b.name ?? '')
const safeBank = b => b?.known === true && b.boundingBox === 'block' && !b.extra?.length &&
  /^(?:minecraft:)(?:stone|deepslate|cobblestone|cobbled_deepslate|andesite|diorite|granite|tuff|dirt|grass_block|obsidian)$/.test(b.name)
const lake = b => isLava(b) && liquidDepth(b) === 0
const source = b => b?.known === true && /^(?:minecraft:)(?:flowing_)?water$/.test(b.name ?? '') && liquidDepth(b) === 0 && !b.extra?.length
const air = b => b?.known === true && /^(?:minecraft:)(?:air|cave_air|void_air)$/.test(b.name ?? '') && !b.extra?.length

function safeToClear (get, p, { checkBelow = true } = {}) {
  const b = get(p)
  if (!safeBank(b) || b.natural === false || b.protected || b.protectionSource) return false
  const above = get({ x: p.x, y: p.y + 1, z: p.z })
  if (above?.known !== true || isFluid(above) || isFalling(above)) return false
  for (const [dx, dz] of DIRECTIONS) {
    const side = get({ x: p.x + dx, y: p.y, z: p.z + dz })
    if (side?.known !== true || isFluid(side)) return false
  }
  if (checkBelow) {
    const below = get({ x: p.x, y: p.y - 1, z: p.z })
    if (below?.known !== true || isFluid(below)) return false
  }
  return true
}

// Walk along dry walkable cells (including branch-mine bottom slabs) to the nearest
// cell toward `target` that borders a full-block wall, so buildWalk does not start
// trapped in the middle of a slab floor with NO_BUILD_ROUTE.
async function stepTowardWall (ctx, target, cooling = null) {
  const feet = ctx.getFeet?.()
  if (!feet || typeof ctx.hands?.walk !== 'function') return false
  const frac = feet.y - Math.floor(feet.y)
  if (frac < 0.35 || frac > 0.65) return false
  const fx = Math.floor(feet.x), fy = Math.ceil(feet.y - 0.01), fz = Math.floor(feet.z)
  const get = (x, y, z) => ctx.getBlock(x, y, z)
  const open = (x, y, z) => { const b = get(x, y, z); return b?.known === true && !b.extra?.length && !isFluid(b) && (air(b) || b.boundingBox === 'empty') }
  const floorOk = (x, y, z) => { const b = get(x, y, z); return b?.known === true && b.boundingBox === 'block' && !b.extra?.length && !isFluid(b) }
  const canStand = (x, y, z) => floorOk(x, y - 1, z) && open(x, y, z) && open(x, y + 1, z) && standClearOfLava(get, { x, y, z })
  if (!canStand(fx, fy, fz)) return false
  const hasFullWall = (x, y, z) => DIRECTIONS.some(([dx, dz]) => {
    const b = get(x + dx, y - 1, z + dz)
    return b?.known === true && b.boundingBox === 'block' && !low(b) && !isFluid(b)
  })
  const key = (x, y, z) => `${x},${y},${z}`
  const visited = new Set([key(fx, fy, fz)])
  const queue = [{ x: fx, y: fy, z: fz }]
  let best = null, bestScore = Infinity
  for (let i = 0; i < queue.length && queue.length < 400; i++) {
    const cur = queue[i]
    if (cur.x !== fx || cur.z !== fz) {
      const wallBonus = hasFullWall(cur.x, cur.y, cur.z) ? 0 : 100
      const score = wallBonus + Math.hypot(cur.x - target.x, cur.z - target.z) + Math.abs(cur.y - target.y)
      if (score < bestScore) { bestScore = score; best = cur }
    }
    for (const [dx, dz] of DIRECTIONS) {
      const nx = cur.x + dx, nz = cur.z + dz
      if (Math.abs(nx - fx) > 16 || Math.abs(nz - fz) > 16) continue
      const id = key(nx, cur.y, nz)
      if (visited.has(id) || !canStand(nx, cur.y, nz) || cooling && !cooling.canApproach(cur, { x: nx, y: cur.y, z: nz })) continue
      visited.add(id); queue.push({ x: nx, y: cur.y, z: nz })
    }
  }
  if (!best) return false
  try {
    const floor = get(best.x, best.y - 1, best.z)
    const y = low(floor) ? best.y - 0.5 : best.y
    return await ctx.hands.walk({ x: best.x + 0.5, y, z: best.z + 0.5 }) === true
  } catch { return false }
}

// Only open the wall to a *side* face of the received ore. A path ending
// inside the ore would break it with whatever tool was used to dig the path.
async function approachOre (ctx, ore) {
  const from = point(ctx.getFeet())
  const targets = DIRECTIONS.map(([dx, dz]) => ({ x: ore.x + dx, y: ore.y, z: ore.z + dz }))
    .filter(p => Math.abs(from.y - p.y) <= 5 && distance(from, p) <= 12)
    .sort((a, b) => distance(from, a) - distance(from, b))
  const block = (x, y, z) => {
    const b = ctx.getBlock(x, y, z)
    return x === ore.x && y === ore.y && z === ore.z ? { ...b, natural: false } : b
  }
  const walk = createBuildWalk({ hands: { ...ctx.hands, block }, getHouse: () => ctx.shared.playerHouse, log: ctx.log })
  for (const to of targets.slice(0, 2)) {
    if (ctx.cancelled()) break
    if (same(from, to)) return true
    if ((await walk(to, { done: cell => same(cell, to), limits, aborted: ctx.cancelled })).ok) return true
  }
  return false
}

async function searchMine (ctx, name, { toward = null, cooling = null, above = false } = {}) {
  const targetY = DEPTH[name]
  if (targetY == null || ctx.runtime.raw().dimension !== 'overworld') return false
  const state = ctx.memory.early.mine ??= {}
  const from = point(ctx.getFeet())
  const old = recordedFloors(ctx.shared, ctx.runtime.raw())
    .map(p => ({ ...p, y: p.y + 1 })).filter(p => distance(p, from) < 12 && p.y < from.y - 1 &&
      p.y >= targetY && standable(ctx.getBlock, p.x, p.y, p.z)).sort((a, b) => a.y - b.y)
  for (const at of old.slice(0, 2)) {
    if (ctx.cancelled()) return true
    if (cooling && !cooling.canApproach(from, at)) continue
    if (await ctx.hands.walk({ x: at.x + 0.5, y: at.y, z: at.z + 0.5 })) return true
  }
  // At depth an overland leg first digs all the way back to the sky.
  // Use the recorded pool only as a bearing. Each stair still requires
  // a route through received dry terrain and the normal dig receipts.
  // `above`: the Bot came to stand over the pool; the stairs turn back over it all the way down, or they would
  // leave it 24 m behind after sixteen blocks.
  const directed = toward && name === 'obsidian' && (from.y < 0 || above) && toward.y < 0
  let index = state.direction ?? 0
  if (directed) {
    const dx = toward.x - from.x, dz = toward.z - from.z
    const heading = Math.abs(dx) > Math.abs(dz) ? (dx >= 0 ? 0 : 2) : (dz >= 0 ? 1 : 3)
    index = (heading + (state.stuck?.key?.startsWith(`${from.x},${from.y},${from.z},`) ? state.stuck.count : 0)) % 4
  }
  const house = ctx.shared.playerHouse?.origin
  // Leave the blueprint and its foundations before cutting a branch or stairs.
  if (house && from.x >= house.x - 2 && from.x <= house.x + 8 && from.z >= house.z - 2 && from.z <= house.z + 11 && from.y >= house.y - 3) {
    await ctx.travelTo({ destination: { x: house.x + 42, z: house.z + 22 } }, { aborted: ctx.cancelled })
    return true
  }
  const dy = Math.max(-1, Math.min(1, targetY - from.y))
  // A cell no heading leaves (the top of a tree: leaves are not dug, the ground is further down than this short
  // route looks; a pocket between water and gravel) is not asked again: the caller's search for another place
  // goes on from here (explore in dragon-supply-gather.js: a walk, then the long trip, which digs, stacks and drops).
  // Real Realm 2026-11-20 13:38-13:48 JST: on oak leaves at (9884, 71, 10158), 「掘る・積む道もありません
  // （NO_BUILD_ROUTE・調べたマス 2）」 about 290 times, one every two seconds, and no other step for ten minutes.
  const key = `${from.x},${from.y},${from.z},${dy}`
  if (state.stuck?.key === key && state.stuck.count >= HEADINGS) return false
  let to
  for (let i = 0; i < HEADINGS; i++, index++) {
    const [dx, dz] = DIRECTIONS[index % HEADINGS]
    const next = { x: from.x + dx * 3, y: from.y + dy * 2, z: from.z + dz * 3 }
    if (!cooling || cooling.canApproach(from, next)) { to = next; break }
  }
  if (!to) return false
  if (name === 'obsidian') await stepTowardWall(ctx, to, cooling)
  // Restrict the feet of each proposed step, without hiding the
  // surrounding floor or headroom needed to plan a way out.
  const dark = deepDark(ctx)
  const bounds = cooling ? { ...limits, canStep: (a, b) => cooling.canApproach(a, b) && dark.canStep(a, b) } : limits
  const walk = createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared.playerHouse, log: ctx.log })
  const out = await walk(to, { done: cell => same(cell, to), limits: bounds, aborted: ctx.cancelled })
  // For the goal (goal/goal-ledger.js): deeper toward the ore's level than ever is a mark, a part of the mine not yet walked one step.
  if (out.ok) { delete state.stuck; ctx.goal?.mark?.('mine:' + name, Math.abs(point(ctx.getFeet()).y - targetY), 4); ctx.goal?.reached?.('mine') }
  if (!out.ok && !ctx.cancelled()) {
    state.direction = (index + 1) % 4
    if (out.code === 'INTERRUPTED') return true
    state.stuck = { key, count: state.stuck?.key === key ? state.stuck.count + 1 : 1 }
    if (state.stuck.count >= HEADINGS) {
      ctx.goal?.fail?.({ stage: 'mine', target: name, code: 'NO_HEADING', state: { cell: key } })
      ctx.log?.(`プレイヤーモード: ここ (${from.x}, ${from.y}, ${from.z}) からは、どの向きにも掘り進む道がないため（${out.code}）、${name} を探す場所を変えます`)
      return false
    }
  }
  return true
}

// Prefer mining existing obsidian. A lava source in a natural basin can also
// be cooled from the upper face of a stone bank, without stepping into fluid.
// Remember our placed source so it can be picked back up before mining.
async function coolLava (ctx, sources, safe = () => true) {
  const checkpoint = ctx.memory.early.mine ??= {}
  let pond = checkpoint.pond
  // A pour at the feet chosen before that shape was taken out is dropped (see the search below).
  if (pond?.here && !pond.placed) { delete checkpoint.pond; pond = undefined }
  // A stand a warden or a shrieker received since stands by is given up, whatever was poured there (deep-dark.js).
  const dark = deepDark(ctx)
  if (pond?.stand && !dark.safe(pond.stand)) {
    ctx.log?.(`プレイヤーモード: 溶岩を冷やす足場 (${pond.stand.x}, ${pond.stand.y}, ${pond.stand.z}) はウォーデンかスカルクの近くのため、別の溶岩を探します`)
    delete checkpoint.pond
    return false
  }
  const get = at => ctx.getBlock(at.x, at.y, at.z)
  const held = name => ctx.runtime.inventory().items.find(i => i.name === 'minecraft:' + name && i.count > 0)
  const count = name => ctx.runtime.inventory().items.reduce((sum, i) => sum + (i.name === 'minecraft:' + name ? i.count : 0), 0)
  // A basin left for its height is taken up again once the Bot is down at its level: the descent ended 26 blocks from
  // it and the mine's branches were dug east and west past it, out of the 12-block look for lava (live 2026-12-05
  // 18:13-18:19 JST, feet y -50 by z 11606, lava (15372,-55,11632)).
  const hint = checkpoint.lavaHint, feetNow = ctx.getFeet?.()
  if (!pond && hint && feetNow && safe(hint.lava) && safe(hint.stand) && Math.abs(Math.floor(feetNow.y) - hint.stand.y) <= 8 && Math.hypot(feetNow.x - hint.stand.x, feetNow.z - hint.stand.z) <= 64) {
    delete checkpoint.lavaHint
    if (lake(get(hint.lava)) && air(get(hint.water))) {
      pond = checkpoint.pond = { ...hint, waits: 0 }
      ctx.log?.(`プレイヤーモード: 覚えていた溶岩 (${hint.lava.x}, ${hint.lava.y}, ${hint.lava.z}) と同じ高さまで下りたため、そこへ向かいます`)
    }
  }
  if (!pond) {
    const origin = ctx.shared.playerHouse?.origin
    const now = (ctx.now ?? Date.now)()
    const bad = (checkpoint.badLava ?? []).filter(p => p.until > now)
    const deathSites = (ctx.memory.early.lavaDeathSites ?? []).filter(p => now - p.at < 30 * 60000)
    const here0 = feetNow ? point(feetNow) : null
    const canCarve = typeof ctx.hands?.block === 'function'
    const allSources = [...sources]
    if (here0 && Array.isArray(ctx.memory.early.lavaSeen)) {
      for (const seen of ctx.memory.early.lavaSeen) {
        if (Math.abs(seen.y - here0.y) <= 8 && Math.hypot(seen.x - here0.x, seen.z - here0.z) <= 32 &&
            !allSources.some(q => same(q, seen))) {
          allSources.push(seen)
        }
      }
    }
    // Stand one block up and two or three out, with a dry bank
    // in between. The water stays below the feet.
    // Standing on the bank itself with the water poured at the feet, the flow pushed the Bot into the lava beside it,
    // dead in five seconds (live 2026-12-06 03:23:54-03:24:04 JST, stand (15421,-54,11499), lava (15420,-55,11499)).
    let best = null, bestTier = Infinity, bestScore = Infinity
    for (const lava of allSources) {
      if (!safe(lava) || !dark.safe(lava)) continue
      if (!lake(get(lava)) || origin && distance(origin, lava) < 20 || !air(get({ ...lava, y: lava.y + 1 }))) continue
      if (deathSites.some(d => Math.hypot(d.x - lava.x, d.z - lava.z) <= 24 && Math.abs(d.y - lava.y) <= 12)) continue
      const belowLava = get({ x: lava.x, y: lava.y - 1, z: lava.z })
      const solidBelow = belowLava?.known === true && belowLava.boundingBox === 'block' && !isLava(belowLava)
      const bordersDryObsidian = DIRECTIONS.some(([dx, dz]) => {
        const nb = get({ x: lava.x + dx, y: lava.y, z: lava.z + dz })
        if (nb?.known !== true || nb.name !== 'minecraft:obsidian') return false
        const underNb = get({ x: lava.x + dx, y: lava.y - 1, z: lava.z + dz })
        return underNb?.known === true && !isLava(underNb)
      })
      const coolPriority = (solidBelow || bordersDryObsidian) ? 0 : 1
      for (const [dx, dz] of DIRECTIONS) {
        const bank = { x: lava.x + dx, y: lava.y, z: lava.z + dz }
        let stand = { x: lava.x + 2 * dx, y: lava.y + 2, z: lava.z + 2 * dz }
        const water = { ...bank, y: bank.y + 1 }
        const win = { ...bank, y: bank.y + 2 }
        // A shallow shelf sometimes runs one cell farther before the
        // bank rises. Require a dry floor and clear line to the bank,
        // including headroom. The normal use action checks sight again.
        if (air(get({ ...stand, y: stand.y - 1 }))) {
          if (!safeBank(get({ ...stand, y: lava.y })) || !air(get(stand)) ||
              !air(get({ ...stand, y: stand.y + 1 })) || !safe(stand)) continue
          stand = { ...stand, x: stand.x + dx, z: stand.z + dz }
        }
        if (!safe(stand) || !safe(bank) || !dark.safe(stand)) continue
        if (bad.some(p => p.stand ? same(p.stand, stand) : distance(p, lava) <= 4)) continue
        if (!safeBank(get(bank)) || !air(get(water))) continue
        if (!safeBank(get({ ...stand, y: stand.y - 1 })) || !standClearOfLava(ctx.getBlock, stand)) continue
        const windowOpen = air(get(win))
        if (!windowOpen && !safeToClear(get, win, { checkBelow: false })) continue
        const standOpen = standable(ctx.getBlock, stand.x, stand.y, stand.z)
        const standCarvable = !standOpen && canCarve &&
          (air(get(stand)) || safeToClear(get, stand)) &&
          (air(get({ ...stand, y: stand.y + 1 })) || safeToClear(get, { ...stand, y: stand.y + 1 }))
        if (!standOpen && !standCarvable) continue
        const tier = coolPriority * 4 + (!standOpen ? 2 : windowOpen ? 0 : 1)
        const score = here0 ? Math.hypot(stand.x - here0.x, stand.z - here0.z) + Math.abs(stand.y - here0.y) * 2 : 0
        if (tier < bestTier || (tier === bestTier && score < bestScore)) {
          bestTier = tier; bestScore = score
          best = { bank, stand, water, window: win, lava: { x: lava.x, y: lava.y, z: lava.z }, ...(standOpen ? {} : { carve: true }), waits: 0 }
        }
      }
    }
    if (!best) return false
    pond = checkpoint.pond = best
  }
  // Every quiet wait on a basin ends. Beside lava at (15486,-54,11477) the pour at the feet was chosen once and then
  // nothing was logged, poured or moved for 25 minutes, obsidian 4/10, until a skeleton shot the Bot dead
  // (live 2026-12-05 21:35-22:00 JST).
  const now = (ctx.now ?? Date.now)()
  pond.since ??= now
  // The final stand was received as solid when this route was chosen.
  // A cut that just opened both body cells at that stand is progress
  // even when it was the short final leg, or resumed after a reload.
  if (pond.carve && pond.closestCut !== 0 && !pond.attempt && feetNow && same(point(feetNow), pond.stand) &&
      air(get(pond.stand)) && air(get({ ...pond.stand, y: pond.stand.y + 1 }))) {
    pond.closestCut = 0
    pond.lastCutAt = now
  }
  // The time the bucket is away being filled is no wait at the basin. Two good lavas, (-34,-55,161) and (-34,-55,166),
  // were left as unusable while the Bot looked for water on the surface (live 2026-12-31 23:35-23:58 JST).
  const fetching = !pond.placed && !held('water_bucket') && !(pond.attempt && !air(get(pond.water)))
  const restart = at => { pond.since = at; delete pond.lastCutAt }
  if (fetching) restart(now)
  if (!pond.placed && (now - (pond.lastCutAt ?? pond.since) > POND_MS || (pond.tries ?? 0) >= POUR_TRIES)) {
    ctx.log?.(`プレイヤーモード: 溶岩 (${pond.lava.x}, ${pond.lava.y}, ${pond.lava.z}) に水を注げないまま${(pond.tries ?? 0) >= POUR_TRIES ? ` ${pond.tries} 回試した` : '3 分たった'}ため、別の溶岩を探します`)
    checkpoint.badLava = [...(checkpoint.badLava ?? []).filter(p => p.until > now), { ...pond.lava, stand: pond.stand, until: now + BAD_LAVA_MS }].slice(-16)
    delete checkpoint.pond
    return false
  }
  if (pond.attempt && source(get(pond.water)) && count('bucket') > pond.attempt.empty && count('water_bucket') < pond.attempt.filled) pond.placed = true
  if (pond.attempt && !pond.placed && !air(get(pond.water))) return true
  if (!pond.placed && !held('water_bucket')) {
    try { await ctx.supplies.acquire('water_bucket', 1) } finally { restart((ctx.now ?? Date.now)()) }
    return true
  }
  if (ctx.cancelled()) return true
  const standSafe = standClearOfLava(ctx.getBlock, pond.stand) && (pond.carve
    ? safeBank(get({ ...pond.stand, y: pond.stand.y - 1 }))
    : standable(ctx.getBlock, pond.stand.x, pond.stand.y, pond.stand.z))
  if (!standSafe) {
    if (!pond.placed) delete checkpoint.pond
    return false
  }
  let here = point(ctx.getFeet())
  if (!same(here, pond.stand)) {
    // A basin far above or below, with no water of ours in it yet, is forgotten: the search goes down again and cools
    // the lava it finds there. The Bot filled its bucket on the surface and then stood still for eleven minutes, the
    // walk to a stand 120 blocks below ending at once on every tick with nothing said (live 2026-12-05 17:45-17:56
    // JST, feet (15369,66,11631), stand (15370,-53,11632)).
    if (!pond.placed && Math.abs(here.y - pond.stand.y) > 8) {
      ctx.log?.(`プレイヤーモード: 覚えていた溶岩 (${pond.lava.x}, ${pond.lava.y}, ${pond.lava.z}) は高さが ${Math.abs(here.y - pond.stand.y)} ブロック離れているため、下りながら溶岩を探し直します`)
      checkpoint.lavaHint = { bank: pond.bank, stand: pond.stand, water: pond.water, ...(pond.window ? { window: pond.window } : {}), lava: pond.lava }
      const seen = ctx.memory.early.lavaSeen ??= []
      if (!seen.some(q => q.x === pond.lava.x && q.y === pond.lava.y && q.z === pond.lava.z)) seen.push({ ...pond.lava })
      delete checkpoint.pond
      return false
    }
    // Refill trips can end away from the basin. Approach the remembered *dry*
    // stand, never the source cell or the obsidian above the lava lake.
    let went = false
    const pathNearLava = () => {
      const steps = Math.min(32, Math.max(1, Math.ceil(Math.hypot(pond.stand.x - here.x, pond.stand.y - here.y, pond.stand.z - here.z))))
      for (let i = 0; i <= steps; i++) {
        const t = i / steps
        const cx = Math.round(here.x + (pond.stand.x - here.x) * t)
        const cy = Math.round(here.y + (pond.stand.y - here.y) * t)
        const cz = Math.round(here.z + (pond.stand.z - here.z) * t)
        for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (let dy = -2; dy <= 1; dy++) {
          if (isLava(ctx.getBlock(cx + dx, cy + dy, cz + dz))) return true
        }
      }
      return false
    }
    if (!pond.carve && !(typeof ctx.hands?.block === 'function' && pathNearLava())) {
      try {
        if (distance(here, pond.stand) > 16) went = await ctx.hands.approach(pond.stand, 10)
        else went = await ctx.hands.walk({ x: pond.stand.x + 0.5, y: pond.stand.y, z: pond.stand.z + 0.5 })
      } catch { went = false }
    }
    // Underground the walk finds no way through the rock: dig and stack to the stand. A stand far off is dug to a leg
    // at a time: the whole way of 38 m ended on the search's limit every time, and the same stand was chosen again
    // after each 「別の溶岩を探します」 (live 2026-12-05 21:05-21:12 JST, 42 times, stand (15484,-53,11480)).
    if (!went && !ctx.cancelled() && typeof ctx.hands?.block === 'function') {
      if (await stepTowardWall(ctx, pond.stand)) {
        here = point(ctx.getFeet())
        if (same(here, pond.stand)) { went = true }
      }
      if (!went && !ctx.cancelled()) {
        try {
          const walk = createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared.playerHouse, log: ctx.log })
          const aborted = () => ctx.cancelled() || dark.appeared()
          const span = Math.hypot(pond.stand.x - here.x, pond.stand.z - here.z)
          if (span > LEG_M) {
            const k = LEG_M / span
            const leg = { x: Math.round(here.x + (pond.stand.x - here.x) * k), y: Math.abs(here.y - pond.stand.y) <= 3 ? pond.stand.y : here.y, z: Math.round(here.z + (pond.stand.z - here.z) * k) }
            const out = await walk(leg, { done: cell => Math.hypot(cell.x - leg.x, cell.z - leg.z) <= 1.5 && Math.abs(cell.y - leg.y) <= 2, limits: { canStep: dark.canStep }, aborted })
            went = out?.ok === true
            if (went) {
              const end = point(ctx.getFeet())
              const left = Math.hypot(pond.stand.x - end.x, pond.stand.z - end.z)
              // Long, productive tunnels can outlast the pour timeout.
              // Require new excavation and a shorter remaining distance.
              // Walking the same corridor again never renews the clock.
              if (out.mined > 0 && left + 2 <= Math.min(span, pond.closestCut ?? Infinity) &&
                  air(get(end)) && air(get({ ...end, y: end.y + 1 }))) {
                pond.closestCut = left
                pond.lastCutAt = (ctx.now ?? Date.now)()
              }
              pond.missed = 0
              return true
            }
          } else {
            went = (await walk(pond.stand, { done: cell => same(cell, pond.stand), limits: { canStep: dark.canStep }, aborted }))?.ok === true
          }
        } catch { went = false }
      }
    }
    if (!ctx.cancelled() && !went && !same(point(ctx.getFeet()), pond.stand) && !pond.placed && (pond.missed = (pond.missed ?? 0) + 1) >= 3) {
      ctx.log?.(`プレイヤーモード: 溶岩を冷やす足場 (${pond.stand.x}, ${pond.stand.y}, ${pond.stand.z}) へ3回続けて行けなかったため、別の溶岩を探します`)
      const now = (ctx.now ?? Date.now)()
      checkpoint.badLava = [...(checkpoint.badLava ?? []).filter(p => p.until > now), { ...pond.lava, stand: pond.stand, until: now + BAD_LAVA_MS }].slice(-16)
      delete checkpoint.pond
      return false
    }
    return true
  }
  if (pond.carve) delete pond.carve
  if (!pond.placed) {
    if (!lake(get(pond.lava)) || !air(get(pond.water))) { delete checkpoint.pond; return true }
    const win = pond.window ?? { x: pond.bank.x, y: pond.bank.y + 2, z: pond.bank.z }
    if (!air(get(win)) && typeof ctx.hands?.mine === 'function') {
      if (!safeToClear(get, win, { checkBelow: false })) { pond.tries = POUR_TRIES; return true }
      try {
        await ctx.hands.pick?.(win)
        const cleared = (ctx.hands.canMine?.(win) !== false) && await ctx.hands.mine(win) === true
        if (!cleared && !ctx.cancelled()) pond.tries = (pond.tries ?? 0) + 1
      } catch { if (!ctx.cancelled()) pond.tries = (pond.tries ?? 0) + 1 }
      return true
    }
    pond.attempt = { empty: count('bucket'), filled: count('water_bucket') }
    pond.tries = (pond.tries ?? 0) + 1
    await ctx.supplies.waterAt(pond.bank, { stay: true })
    if (source(get(pond.water)) && count('bucket') > pond.attempt.empty && count('water_bucket') < pond.attempt.filled) pond.placed = true
    return true
  }
  if (get(pond.water)?.known !== true) return true
  if (!source(get(pond.water))) { delete checkpoint.pond; return true }
  if (get(pond.lava).name !== 'minecraft:obsidian' && ++pond.waits < 4) return true
  const bucket = held('bucket')
  if (!bucket) { await ctx.supplies.acquire('bucket', 1); return true }
  const equip = await ctx.operations.inventory.equip(bucket.slot)
  if (ctx.cancelled() || !Number.isInteger(equip?.slot)) return true
  try {
    await ctx.operations.interactions.useDragonItem({ item: 'minecraft:bucket', position: pond.water, slot: equip.slot })
  } catch (error) {
    ctx.log?.(`プレイヤーモード: 溶岩を冷やした水の回収に失敗しました（${String(error?.message ?? error).slice(0, 60)}）`)
  }
  if (held('water_bucket') && !source(get(pond.water))) delete checkpoint.pond
  return true
}

module.exports = { approachOre, searchMine, coolLava, stepTowardWall, DEPTH, lake }
