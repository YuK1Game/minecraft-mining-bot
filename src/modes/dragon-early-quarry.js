'use strict'

const { createBuildWalk } = require('./player-build-walk')
const { recordedFloors } = require('./player-tunnel-exit')
const { standable } = require('./house/house-steps')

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
// A basin whose water is not poured within POND_MS of choosing it, or after POUR_TRIES pours, is left (and not chosen
// again for BAD_LAVA_MS): the wait has no other end.
const POND_MS = 3 * 60000, POUR_TRIES = 3
const point = p => ({ x: Math.floor(p.x), y: Math.floor(p.y + 0.05), z: Math.floor(p.z) })
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const same = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z
const safeBank = b => b?.known === true && b.boundingBox === 'block' && !b.extra?.length &&
  /^(?:minecraft:)(?:stone|deepslate|cobblestone|cobbled_deepslate|andesite|diorite|granite|tuff|dirt|grass_block|obsidian)$/.test(b.name)
const lake = b => b?.known && /^(?:minecraft:)(?:flowing_)?lava$/.test(b.name) && b.properties?.liquid_depth === 0
const source = b => b?.known && b.name === 'minecraft:water' && b.properties?.liquid_depth === 0
const air = b => b?.known && b.name === 'minecraft:air' && !b.extra?.length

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

async function searchMine (ctx, name) {
  const targetY = DEPTH[name]
  if (targetY == null || ctx.runtime.raw().dimension !== 'overworld') return false
  const state = ctx.memory.early.mine ??= {}
  const from = point(ctx.getFeet())
  const old = recordedFloors(ctx.shared, ctx.runtime.raw())
    .map(p => ({ ...p, y: p.y + 1 })).filter(p => distance(p, from) < 12 && p.y < from.y - 1 &&
      p.y >= targetY && standable(ctx.getBlock, p.x, p.y, p.z)).sort((a, b) => a.y - b.y)
  for (const at of old.slice(0, 2)) {
    if (ctx.cancelled()) return true
    if (await ctx.hands.walk({ x: at.x + 0.5, y: at.y, z: at.z + 0.5 })) return true
  }
  const index = state.direction ?? 0
  const [dx, dz] = DIRECTIONS[index % 4]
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
  const to = { x: from.x + dx * 3, y: from.y + dy * 2, z: from.z + dz * 3 }
  const walk = createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared.playerHouse, log: ctx.log })
  const out = await walk(to, { done: cell => same(cell, to), limits, aborted: ctx.cancelled })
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
async function coolLava (ctx, sources) {
  const checkpoint = ctx.memory.early.mine ??= {}
  let pond = checkpoint.pond
  const get = at => ctx.getBlock(at.x, at.y, at.z)
  const held = name => ctx.runtime.inventory().items.find(i => i.name === 'minecraft:' + name && i.count > 0)
  const count = name => ctx.runtime.inventory().items.reduce((sum, i) => sum + (i.name === 'minecraft:' + name ? i.count : 0), 0)
  // A basin left for its height is taken up again once the Bot is down at its level: the descent ended 26 blocks from
  // it and the mine's branches were dug east and west past it, out of the 12-block look for lava (live 2026-12-05
  // 18:13-18:19 JST, feet y -50 by z 11606, lava (15372,-55,11632)).
  const hint = checkpoint.lavaHint, feetNow = ctx.getFeet?.()
  if (!pond && hint && feetNow && Math.abs(Math.floor(feetNow.y) - hint.stand.y) <= 8 && Math.hypot(feetNow.x - hint.stand.x, feetNow.z - hint.stand.z) <= 64) {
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
    // Two shapes, the second only when no lava has the first: a stand one block up and two out, the water poured on the
    // bank between; or the bank itself stood on, the water poured at the feet and running over the edge onto the lava.
    // Sixteen lava sources were seen in the mine's caves and none had the first shape: the Bot went from one to the
    // next and up to the surface between, obsidian 0/10 for twenty minutes (live 2026-12-06 02:12-02:34 JST).
    for (const side of [false, true]) {
      for (const lava of sources) {
        if (!lake(get(lava)) || origin && distance(origin, lava) < 20 || !air(get({ ...lava, y: lava.y + 1 }))) continue
        if (bad.some(p => distance(p, lava) <= 4)) continue
        for (const [dx, dz] of DIRECTIONS) {
          const bank = { x: lava.x + dx, y: lava.y, z: lava.z + dz }
          const stand = side ? { ...bank, y: lava.y + 1 } : { x: lava.x + 2 * dx, y: lava.y + 2, z: lava.z + 2 * dz }
          const water = { ...bank, y: bank.y + 1 }
          if (safeBank(get(bank)) && standable(ctx.getBlock, stand.x, stand.y, stand.z) && air(get(water))) {
            pond = { bank, stand, water, lava: { x: lava.x, y: lava.y, z: lava.z }, waits: 0, ...(side ? { here: true } : {}) }
            break
          }
        }
        if (pond) break
      }
      if (pond) break
    }
    // Lava right beside the feet and a water bucket in hand: the water is poured where the Bot stands, on the block
    // under it, and flows onto the lava beside. Beside a basin every way out was 「Lava traversal is unsupported」 and
    // the Bot stood seven minutes with obsidian 4/10 (live 2026-12-05 21:22-21:29 JST, feet (15486,-54,11477)).
    const feetAt = ctx.getFeet?.()
    if (!pond && feetAt && held('water_bucket')) {
      // Feet received a hair under the block's top (-54.02 on a block whose top is -54) are on that block, not in it.
      const at = { x: Math.floor(feetAt.x), y: Math.floor(feetAt.y + 0.05), z: Math.floor(feetAt.z) }, under = { x: at.x, y: at.y - 1, z: at.z }
      const beside = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]
        .flatMap(([dx, dz]) => [0, -1].map(dy => ({ x: at.x + dx, y: at.y + dy, z: at.z + dz })))
        .find(cell => lake(get(cell)) && !bad.some(p => distance(p, cell) <= 4))
      if (beside && safeBank(get(under)) && air(get(at))) {
        pond = { bank: under, stand: at, water: at, lava: beside, waits: 0, here: true }
        ctx.log?.(`プレイヤーモード: すぐ横に溶岩 (${beside.x}, ${beside.y}, ${beside.z}) があるため、足元に水を置いて黒曜石にします`)
      }
    }
    if (!pond) return false
    checkpoint.pond = pond
  }
  // Every quiet wait on a basin ends. Beside lava at (15486,-54,11477) the pour at the feet was chosen once and then
  // nothing was logged, poured or moved for 25 minutes, obsidian 4/10, until a skeleton shot the Bot dead
  // (live 2026-12-05 21:35-22:00 JST).
  const now = (ctx.now ?? Date.now)()
  pond.since ??= now
  if (!pond.placed && (now - pond.since > POND_MS || (pond.tries ?? 0) >= POUR_TRIES)) {
    ctx.log?.(`プレイヤーモード: 溶岩 (${pond.lava.x}, ${pond.lava.y}, ${pond.lava.z}) に水を注げないまま${(pond.tries ?? 0) >= POUR_TRIES ? ` ${pond.tries} 回試した` : '3 分たった'}ため、別の溶岩を探します`)
    checkpoint.badLava = [...(checkpoint.badLava ?? []).filter(p => p.until > now), { ...pond.lava, until: now + BAD_LAVA_MS }].slice(-16)
    delete checkpoint.pond
    return false
  }
  if (pond.attempt && source(get(pond.water)) && count('bucket') > pond.attempt.empty && count('water_bucket') < pond.attempt.filled) pond.placed = true
  if (pond.attempt && !pond.placed && !air(get(pond.water))) return true
  if (!pond.placed && !held('water_bucket')) {
    await ctx.supplies.acquire('water_bucket', 1)
    return true
  }
  if (ctx.cancelled()) return true
  if (!standable(ctx.getBlock, pond.stand.x, pond.stand.y, pond.stand.z)) {
    if (!pond.placed) delete checkpoint.pond
    return false
  }
  const here = point(ctx.getFeet())
  if (!same(here, pond.stand)) {
    // A basin far above or below, with no water of ours in it yet, is forgotten: the search goes down again and cools
    // the lava it finds there. The Bot filled its bucket on the surface and then stood still for eleven minutes, the
    // walk to a stand 120 blocks below ending at once on every tick with nothing said (live 2026-12-05 17:45-17:56
    // JST, feet (15369,66,11631), stand (15370,-53,11632)).
    if (!pond.placed && Math.abs(here.y - pond.stand.y) > 8) {
      ctx.log?.(`プレイヤーモード: 覚えていた溶岩 (${pond.lava.x}, ${pond.lava.y}, ${pond.lava.z}) は高さが ${Math.abs(here.y - pond.stand.y)} ブロック離れているため、下りながら溶岩を探し直します`)
      checkpoint.lavaHint = { bank: pond.bank, stand: pond.stand, water: pond.water, lava: pond.lava }
      const seen = ctx.memory.early.lavaSeen ??= []
      if (!seen.some(q => q.x === pond.lava.x && q.y === pond.lava.y && q.z === pond.lava.z)) seen.push({ ...pond.lava })
      delete checkpoint.pond
      return false
    }
    // Refill trips can end away from the basin. Approach the remembered *dry*
    // stand, never the source cell or the obsidian above the lava lake.
    let went = false
    try {
      if (distance(here, pond.stand) > 16) went = await ctx.hands.approach(pond.stand, 10)
      else went = await ctx.hands.walk({ x: pond.stand.x + 0.5, y: pond.stand.y, z: pond.stand.z + 0.5 })
    } catch { went = false }
    // Underground the walk finds no way through the rock: dig and stack to the stand. A stand far off is dug to a leg
    // at a time: the whole way of 38 m ended on the search's limit every time, and the same stand was chosen again
    // after each 「別の溶岩を探します」 (live 2026-12-05 21:05-21:12 JST, 42 times, stand (15484,-53,11480)).
    if (!went && !ctx.cancelled() && typeof ctx.hands?.block === 'function') {
      try {
        const walk = createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared.playerHouse, log: ctx.log })
        const span = Math.hypot(pond.stand.x - here.x, pond.stand.z - here.z)
        if (span > LEG_M) {
          const k = LEG_M / span
          const leg = { x: Math.round(here.x + (pond.stand.x - here.x) * k), y: Math.abs(here.y - pond.stand.y) <= 3 ? pond.stand.y : here.y, z: Math.round(here.z + (pond.stand.z - here.z) * k) }
          const out = await walk(leg, { done: cell => Math.hypot(cell.x - leg.x, cell.z - leg.z) <= 1.5 && Math.abs(cell.y - leg.y) <= 2, aborted: ctx.cancelled })
          went = out?.ok === true
          if (went) { pond.missed = 0; return true }
        } else {
          went = (await walk(pond.stand, { done: cell => same(cell, pond.stand), aborted: ctx.cancelled }))?.ok === true
        }
      } catch { went = false }
    }
    if (!ctx.cancelled() && !went && !same(point(ctx.getFeet()), pond.stand) && !pond.placed && (pond.missed = (pond.missed ?? 0) + 1) >= 3) {
      ctx.log?.(`プレイヤーモード: 溶岩を冷やす足場 (${pond.stand.x}, ${pond.stand.y}, ${pond.stand.z}) へ3回続けて行けなかったため、別の溶岩を探します`)
      const now = (ctx.now ?? Date.now)()
      checkpoint.badLava = [...(checkpoint.badLava ?? []).filter(p => p.until > now), { ...pond.lava, until: now + BAD_LAVA_MS }].slice(-16)
      delete checkpoint.pond
      return false
    }
    return true
  }
  if (!pond.placed) {
    if (!lake(get(pond.lava)) || !air(get(pond.water))) { delete checkpoint.pond; return true }
    pond.attempt = { empty: count('bucket'), filled: count('water_bucket') }
    pond.tries = (pond.tries ?? 0) + 1
    await ctx.supplies.waterAt(pond.bank)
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
  await ctx.operations.interactions.useDragonItem({ item: 'minecraft:bucket', position: pond.water, slot: equip.slot })
  if (held('water_bucket') && !source(get(pond.water))) delete checkpoint.pond
  return true
}

module.exports = { approachOre, searchMine, coolLava, DEPTH, lake }
