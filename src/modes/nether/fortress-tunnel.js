'use strict'

// The way to the seed-predicted nether fortress goes through the rock, not across the open ground (user 2026-12-07
// 21:47 JST: 「直接、ネザー要塞に行くのではなく、地面を深く掘ってネザー要塞の真下に繋いで上に登る形にしてください」
// 「直下掘り、真上掘りのときに溶岩に当たらないような座標で調整してください」). Five trips over the basalt delta by the
// gate died to magma cubes and ghasts (2026-12-07 18:12-19:42 JST).
//
// Until 2026-12-09 the tunnel ran deep, at Y40, and came up under the fortress. Two days of it ended 65 m from the
// gate: south of z 1490 the rock at Y47-71 gives way to a cavern with no floor (the lava sea lies at Y31 under it), so
// there is no rock to dig at that depth (live 18:52-18:57 JST, 61 times 「地下通路の次の一歩がありません（…床なし…）」).
// The tunnel now runs high, at TUNNEL_Y in the rock under the bedrock roof, where the caverns do not reach, and
// goes down to the fortress's height within NEAR_M of it. The user's point is kept: through the rock, every opened
// cell checked for lava (tunnel-cells.js); only the depth is changed, because the deep way is not there.
//
// The way is searched a dozen steps ahead (tunnel-path.js) and followed a step a call: the cells of the step are
// opened from the top down, then walked into. Cells already open (the tunnel of an earlier trip) are walked HOP at a
// time. A step whose blocks changed is searched again; a cell that cannot be dug or walked into is left out for
// BLOCK_MS. The tunnel stays dug, so the next trip walks it.
const TURNS_MS = 5 * 60000
const TURNS_KEPT = 200
const { key, cellIssue, checkStep, stepCells, isAir, floorOk, LAVA } = require('./tunnel-cells')
const { findPath, exposedEdge, REACH, BUDGET } = require('./tunnel-path')
const { trunkSearch, rejoinCell, parallelJoin } = require('./tunnel-trunk')
const { noPickFor, premiumSpent, digTool, finishWith, onLeave, LAST_KEEP } = require('../dig-tool')

const TUNNEL_Y = 114 // feet; the bedrock roof begins at Y123
const FORTRESS_Y = 60 // feet, where the fortress has not been seen (its pieces lie between Y48 and Y70)
const NEAR_M = 64 // from here the tunnel goes down to the fortress's height
const ARRIVE_M = 4
const FINISH_SPARE = 16 // cells over the straight count (a turn round lava, gold ore beside the way) for dig-tool.js `finishWith`
const OUT_ABOVE = 12 // out in the open this little above the fortress's height, the tunnel has done its part
const DIG_TRIES = 4
const WALK_TRIES = 4
// A walk along the Bot's own open cells is refused by what holds its input (a ghast's fire, a fight, the cover from
// them), not by the cells: such a walk is asked again for this long before the way is taken for shut. Four refusals
// come within two seconds, and the answer to them was a way dug round the open cells (live 2026-12-10 03:19 JST).
const REFUSED_MS = 15000
const TURNS = 3
const TURN_REST_MS = 5 * 60000
const WALLED_M = 16
const REOPEN_MS = 60000
const BLOCK_MS = 10 * 60000
const HOP = 8
const UNKNOWN_WAITS = 40
const WIDE = 1.6 // the second search when the first finds no way: this much farther round, twice the cells
const PLAN_V = 4

// Out of the rock: the Bot stands in an open space it did not dig (the fortress corridor, or a cave or the open
// ground beside it), with room for its head.
function emerged (getBlock, at, dug) {
  return !dug.has(key(at)) && isAir(getBlock(at.x, at.y, at.z)) && isAir(getBlock(at.x, at.y + 1, at.z))
}

// The height the tunnel keeps: high on the way, the fortress's own within NEAR_M of it. A goal that names its own
// height (`level`: the gate, for the walk back, tunnel-return.js) ends at that.
function levelOf (nether, goal, flat) {
  if (flat > NEAR_M) return TUNNEL_Y
  if (Number.isFinite(goal?.level)) return goal.level
  const seen = nether?.fortress
  return seen && seen.x === goal.x && seen.z === goal.z && Number.isFinite(seen.y) ? seen.y : FORTRESS_Y
}

// What is left from a cell to `goal` by the tunnel's own rule: the way along the ground, and far from the goal the
// climb to the tunnel's height and the way down at the end.
function leftTo (nether, goal) {
  const end = levelOf(nether, goal, 0)
  return p => Math.abs(goal.x - p.x) + Math.abs(goal.z - p.z) +
    (Math.hypot(goal.x - p.x, goal.z - p.z) > NEAR_M ? Math.abs(TUNNEL_Y - p.y) + Math.abs(TUNNEL_Y - end) : Math.abs(p.y - end))
}

// By the predicted place the bricks are looked for over the whole height before the walk judges the guess
// (fortress-look.js). Only for the fortress's guess: the tunnel also leads to other places (warped-forest.js).
function lookFrom (ctx, nether, goal, at) {
  const guess = nether?.fortressGuess
  if (!guess || guess.x !== goal.x || guess.z !== goal.z) return
  try { require('./fortress-look').lookAtTunnelEnd(ctx, nether, at) } catch { /* the walk's own look goes on */ }
}

// On the way the same look is taken every LOOK_EVERY_M the tunnel comes nearer than it has been: the predicted place
// is a guess, a fortress is a hundred blocks and more across, and from under the roof the walk's own look (eight
// blocks up and down from the feet) sees none of it. Bricks seen become the place the tunnel leads to
// (dragon-nether-route.js `survey`). A stretch looked at before is not looked at again on the next trip's walk.
const LOOK_EVERY_M = 24
function lookOnWay (ctx, nether, plan, goal, flat, at) {
  const guess = nether?.fortressGuess
  if (nether?.fortress || !guess || guess.x !== goal.x || guess.z !== goal.z) return false
  if (Number.isFinite(plan.lookedFlat) && flat > plan.lookedFlat - LOOK_EVERY_M) return false
  plan.lookedFlat = flat
  try { return Boolean(require('./fortress-look').lookAtTunnelEnd(ctx, nether, at, { onWay: true })) } catch { return false }
}

function block (plan, p, t) {
  (plan.blocked ??= {})[key(p)] = t + BLOCK_MS
  delete plan.path
}

function blockedNow (plan, t) {
  const out = new Set()
  for (const [cell, until] of Object.entries(plan.blocked ?? {})) { if (until > t) out.add(cell); else delete plan.blocked[cell] }
  return out
}

// A tunnel that ended is taken up again: by the gate on a new trip (dragon-nether-route.js), or WALLED_M from where
// it found no way. One that found no way is not asked again within REOPEN_MS from the same place.
function reopen (plan, now = Date.now()) {
  if (!plan?.done) return false
  if (plan.walled && now - (plan.walledAt ?? 0) < REOPEN_MS) return false
  delete plan.done; delete plan.walled; delete plan.walledAt; delete plan.path
  return true
}

// One step toward `goal` ({x, z}). Returns a pending result, or null when the tunnel has done its part (the Bot is
// out of the rock by the fortress, or at its place) or finds no way on; `nether.fortressTunnel` keeps the plan.
// `to`: the goal's name in the lines. `toOpen`: the cells the caller expects to open, where the way is its own tunnel
// walked again (the count from the distance stands for a tunnel still to dig). `noPick`: asked in place of the walk
// back for pickaxes when a cell needs one the Bot has not got (the walk back itself, which must not send itself back).
async function tunnelStep (ctx, nether, at, goal, { pending, walk, recordStep, now = Date.now, to = '要塞', toOpen: openCount = null, noPick = null, returning = false }) {
  const getBlock = ctx.getBlock, t = now()
  let plan = nether.fortressTunnel
  // The cells dug on an earlier trip stay known as dug, so walking the old tunnel is never taken for open ground.
  // A plan of an older rule (PLAN_V) starts again with its dug cells: its refusals, its level and its end were that rule's.
  if (!plan || plan.goal.x !== goal.x || plan.goal.z !== goal.z || plan.v !== PLAN_V) {
    plan = nether.fortressTunnel = { v: PLAN_V, goal: { x: goal.x, z: goal.z }, dug: plan?.dug ?? [], ...(plan?.goldSkipped ? { goldSkipped: plan.goldSkipped } : {}), ...(plan?.goldTaken ? { goldTaken: plan.goldTaken } : {}) }
  }
  // A tunnel that found no way is begun again once the Bot is WALLED_M from where it ended (the walk above took it
  // elsewhere), and not within REOPEN_MS: walking back along its own tunnel and forward again finds the same end.
  if (plan.done && plan.walled && Math.hypot(at.x - plan.walled.x, at.z - plan.walled.z) >= WALLED_M) reopen(plan, t)
  if (plan.done) return null
  // On a stair edge the collision box can rest on the last tread with
  // the centre over air. The dig guard correctly rejects every target
  // from there. Use the ordinary simulated ledge connector first.
  if (typeof ctx.hands?.footing === 'function' && typeof ctx.getFeet === 'function' &&
      isAir(getBlock(at.x, at.y - 1, at.z)) && require('../ledge-footing').onRim(getBlock, ctx.getFeet())) {
    const moved = await ctx.hands.footing({ x: goal.x + 0.5, y: at.y, z: goal.z + 0.5 })
    if (moved || ctx.cancelled?.()) {
      delete plan.path
      delete plan.stateFail
      return pending('階段の縁から足場に戻り、地下通路の続きと足元を確かめます')
    }
  }
  // Gold ore that touches the tunnel is taken on the way, for the next pair of boots (tunnel-gold.js).
  const gold = await require('./tunnel-gold').mineGoldBeside(ctx, plan, at, { cellIssue, pending })
  if (gold) return gold
  const dug = new Set(plan.dug)
  const flat = Math.hypot(goal.x - at.x, goal.z - at.z), near = flat <= NEAR_M
  // By the gate, on the way out: the one mouth of the dug way first (gate-mouth.js). Not for the way back to the gate.
  if (flat > NEAR_M) {
    const mouth = await require('./gate-mouth').toMouth(ctx, nether, at, dug, leftTo(nether, goal), { walk, pending, now: t })
    if (mouth) return mouth
  }
  // Nearer than ever by 16 m is progress of the goal (goal/goal-ledger.js `mark`). The tunnel told its goal nothing:
  // 400 m dug in ten minutes counted as a stall, said twice (live 2026-12-09 23:16 and 23:24 JST, a block every 1.5 s).
  ctx.goal?.mark?.(`tunnel:${goal.x},${goal.z}`, flat)
  const level = levelOf(nether, goal, flat)
  // The cells left to open, said to the hands on every step: with that few left a diamond pickaxe's kept uses may
  // finish the tunnel when the stone ones are gone (dig-tool.js `finishWith`).
  const toOpen = (Number.isFinite(openCount) ? openCount : Math.ceil(2 * flat + Math.abs(at.y - level) + Math.abs(level - levelOf(nether, goal, 0)))) + FINISH_SPARE
  finishWith(toOpen)
  if (near && (flat <= ARRIVE_M && Math.abs(at.y - level) <= 2 || at.y <= level + OUT_ABOVE && emerged(getBlock, at, dug))) {
    plan.done = true
    delete plan.path
    ctx.log?.(`プレイヤーモード: 地下通路から${to}の近くへ出ました（${at.x}, ${at.y}, ${at.z}）`)
    lookFrom(ctx, nether, goal, at)
    return null
  }
  if (lookOnWay(ctx, nether, plan, goal, flat, at)) return pending('要塞のレンガが見えたため、地下通路の行き先をそこへ変えます')
  // Before the last pickaxe is gone, stone ones are made here from the cobblestone and sticks carried (tunnel-picks.js).
  const making = await require('./tunnel-picks').makePicks(ctx, plan, { toOpen: toOpen - FINISH_SPARE, pending, now: t })
  if (making) return making
  const openNow = cells => cells.every(p => isAir(getBlock(p.x, p.y, p.z)))
  // The cells dug before are the way as far as they lead, before any new cell is searched for (tunnel-trunk.js).
  // A cell of it not received yet is waited for; one that no longer stands open is the search's to go round.
  if (plan.trunkFail && plan.trunkFail.cell !== key(at)) delete plan.trunkFail
  if (plan.noHop && plan.noHop !== key(at)) delete plan.noHop
  // What is left from a cell by the tunnel's own rule: the way along the ground, and far from the goal the climb to
  // the tunnel's height and the way down at the end (so the stairs up by the gate lead on, an older tunnel's stairs
  // down do not).
  const leftFrom = leftTo(nether, goal)
  const standable = p => isAir(getBlock(p.x, p.y, p.z)) && isAir(getBlock(p.x, p.y + 1, p.z)) && floorOk(getBlock(p.x, p.y - 1, p.z))
  const { path: way, seen: joined } = trunkSearch(dug, at, leftFrom, standable)
  const trunkShut = (plan.trunkFail?.tries ?? 0) >= WALK_TRIES && t - (plan.trunkFail.since ?? 0) >= REFUSED_MS
  if (trunkShut && !plan.trunkFail.said) {
    plan.trunkFail.said = true
    ctx.log?.(`プレイヤーモード: 掘ってある地下通路の (${plan.trunkFail.to}) へ ${Math.round(REFUSED_MS / 1000)} 秒歩けなかったため、その先へつなぐ道を探します（足 ${at.x}, ${at.y}, ${at.z}・${plan.trunkFail.tries} 回・${plan.trunkFail.why}）`)
  }
  // A dug way that leads back over the cell the last walk along it began at, three times: its end is not settled
  // (two ways of about the same worth, or a reading of the record that differs from cell to cell), and to and fro
  // is no way. For TURN_REST_MS the tunnel is dug on from here by the search. Live 2026-12-10 03:22-03:30 JST the
  // Bot walked eight cells south and eight north in its second tunnel 130 times.
  // The reversal guard belongs to the stretch that was oscillating.
  // After a real advance of two hops, use a forward connection again
  // instead of cutting a parallel tunnel until the timeout.
  if (plan.trunkTurn && typeof plan.trunkCame === 'string' && way.length) {
    const [x, y, z] = plan.trunkCame.split(',').map(Number)
    const from = leftFrom({ x, y, z }), here = leftFrom(at)
    const link = way.slice(0, HOP)
    if (from - here >= 2 * HOP && link.every(p => leftFrom(p) <= here) && leftFrom(link.at(-1)) < here) {
      delete plan.trunkTurn
      delete plan.trunkCame
    }
  }
  if (plan.trunkTurn?.join && key(plan.trunkTurn.join) === key(at) && standable(at)) {
    delete plan.trunkTurn
    delete plan.trunkCame
    delete plan.path
  }
  const turning = (plan.trunkTurn?.n ?? 0) >= TURNS && t - plan.trunkTurn.at < TURN_REST_MS
  if (turning && !plan.trunkTurn.said) {
    plan.trunkTurn.said = true
    ctx.log?.(`プレイヤーモード: 掘ってある地下通路の行き先が ${TURNS} 回入れ替わったため、${Math.round(TURN_REST_MS / 60000)} 分はここ（${at.x}, ${at.y}, ${at.z}）から先を掘って進みます`)
  }
  if (plan.trunkTurn && t - plan.trunkTurn.at >= TURN_REST_MS) delete plan.trunkTurn
  const exposed = !near && !returning && way.slice(0, HOP + 2).some(p => exposedEdge(getBlock, p, dug))
  // A connector may start with a step back from lava. Replacing it there
  // with the old tunnel walk sends us straight back to the blocked step.
  // Keep only a path ending on received open tunnel cells. The normal
  // checkStep below still validates every dig and every step of a hop.
  const endCell = plan.pathLevel === null && Array.isArray(plan.path) && plan.path.at(-1)
  const connector = endCell && !turning && key(endCell) !== key(at) && dug.has(key(endCell)) &&
    standable(endCell) && plan.path.some(p => key(p) === key(at)) && (returning || !exposedEdge(getBlock, endCell, dug))
  const trunk = trunkShut || turning || exposed || connector ? [] : way
  if (trunk.length) {
    const first = checkStep(getBlock, at, trunk[0])
    if (!first.ok && first.why === 'unknown' && (plan.unknownWaits = (plan.unknownWaits ?? 0) + 1) <= UNKNOWN_WAITS) return pending('地下通路の先の地形を受信しています')
    if (first.ok && openNow(first.open)) {
      // A hop that was refused from this cell is taken a cell at a time, as the searched way is.
      let hop = 0
      while (!plan.noHop && hop + 1 < HOP && hop + 1 < trunk.length) {
        const more = checkStep(getBlock, trunk[hop], trunk[hop + 1])
        if (!more.ok || !openNow(more.open)) break
        hop++
      }
      delete plan.unknownWaits
      delete plan.path
      if (await walk(trunk[hop])) {
        recordStep(nether, trunk[hop]); delete plan.trunkFail
        // Back over the cell the last walk along the dug way began at, or beginning at it again (the search between
        // the two walks led the other way).
        if (plan.trunkCame && (plan.trunkCame === key(at) || trunk.slice(0, hop + 1).some(p => key(p) === plan.trunkCame))) plan.trunkTurn = { n: (plan.trunkTurn?.n ?? 0) + 1, at: t }
        plan.trunkCame = key(at)
      } else {
        plan.noHop = key(at)
        plan.trunkFail = { cell: key(at), tries: (plan.trunkFail?.tries ?? 0) + 1, since: plan.trunkFail?.since ?? t, to: `${trunk[hop].x}, ${trunk[hop].y}, ${trunk[hop].z}`, why: String(ctx.hands?.why?.() ?? '理由不明').slice(0, 100) }
      }
      return pending(`掘ってある地下通路を進みます（${to}まで約 ${Math.round(flat)}m・Y${at.y}）`)
    }
  }
  // The way searched before is followed from the cell the Bot stands on; off it (a knock, a fight), or with the
  // level changed, it is searched again.
  // A dug way that is not walked from here is where the search leads, a few cells on along it (tunnel-trunk.js
  // `rejoinCell`): round the cell that closed it and back onto it, not on to the fortress beside it.
  if (turning && !near && !returning && !plan.trunkTurn.join) {
    const link = parallelJoin(dug, at, way, leftFrom, p => standable(p) && !exposedEdge(getBlock, p, dug))
    if (link) plan.trunkTurn.join = { x: link.x, y: link.y, z: link.z }
  }
  const link = turning && plan.trunkTurn.join
  const rejoin = connector ? endCell : link && standable(link) && !exposedEdge(getBlock, link, dug) ? link
    : turning || exposed ? null : rejoinCell(dug, at, way, leftFrom, standable, joined)
  let joining = Boolean(connector)
  let path = connector || (!rejoin && Array.isArray(plan.path) && plan.pathLevel === level) ? plan.path : []
  const on = path.findIndex(p => p.x === at.x && p.y === at.y && p.z === at.z)
  path = on >= 0 ? path.slice(on) : []
  // Walking cells already open, the way is searched on before its end is in reach, so each walk is a full HOP.
  if (!connector && path.length >= 2 && path.length <= HOP) {
    const ahead = checkStep(getBlock, at, path[1])
    if (ahead.ok && openNow(ahead.open)) path = []
  }
  if (path.length < 2) {
    const left = blockedNow(plan, t)
    // By the fortress the open space is where the way leads (its corridors, the cave it stands in): no cost there.
    const options = { level, dug, blocked: left.size ? p => left.has(key(p)) : null, ...(near ? { openCost: 0 } : {}), returning }
    let found = rejoin ? findPath(getBlock, at, { x: rejoin.x, z: rejoin.z }, { ...options, level: rejoin.y, ahead: 4 * REACH }) : null
    joining = Boolean(found?.path.length && (!link || found.reached))
    if (!joining) found = findPath(getBlock, at, goal, options)
    if (!found.path.length && found.why.unknown > 0 && (plan.unknownWaits = (plan.unknownWaits ?? 0) + 1) <= UNKNOWN_WAITS) return pending('地下通路の先の地形を受信しています')
    if (!found.path.length) found = findPath(getBlock, at, goal, { ...options, reach: Math.round(REACH * WIDE), budget: BUDGET * 2 })
    delete plan.unknownWaits
    if (!found.path.length) {
      delete plan.path
      plan.done = true
      plan.walled = { x: at.x, y: at.y, z: at.z }
      plan.walledAt = t
      ctx.log?.(`プレイヤーモード: 地下通路の先へ近づく道が岩の中に見つからないため、地下通路をここまでにします（${at.x}, ${at.y}, ${at.z}・高さの目標 Y${level}・${found.searched} マス調べて、床なし ${found.why.floor}・溶岩 ${found.why.lava}・未受信 ${found.why.unknown}・落ちる物 ${found.why.falling}）`)
      if (near) lookFrom(ctx, nether, goal, at)
      return null
    }
    // A way that comes less than a search's reach nearer is said, once for the cell it ends at: the rock ends ahead,
    // and what closed it is counted.
    const end = key(found.path.at(-1))
    if (!joining && !found.reached && plan.saidShort !== end) {
      plan.saidShort = end
      ctx.log?.(`プレイヤーモード: 地下通路は ${found.path.length} 歩先までしか近づけません（${at.x}, ${at.y}, ${at.z}・高さの目標 Y${level}・床なし ${found.why.floor}・溶岩 ${found.why.lava}・未受信 ${found.why.unknown}）`)
    }
    path = [{ x: at.x, y: at.y, z: at.z }, ...found.path]
    plan.pathLevel = joining ? null : level
  }
  plan.path = path
  const next = path[1]
  const check = checkStep(getBlock, at, next)
  if (!check.ok) {
    // The blocks are not what the search read (lava ran in, a cell fell, the terrain is being sent again).
    delete plan.path
    return pending(check.why === 'unknown' ? '地下通路の先の地形を受信しています' : '地下通路の道を選び直します')
  }
  // Cells already open are walked several at a time: a step a call took 2.2 s a cell through the tunnel of an
  // earlier trip (live 2026-12-09 18:49-18:51 JST, 35 m in two minutes), 24 minutes for the whole way.
  if (plan.noHop && plan.noHop !== key(at)) delete plan.noHop
  if (!plan.noHop && openNow(check.open)) {
    let hop = 1
    while (hop < HOP && hop + 1 < path.length) {
      const more = checkStep(getBlock, path[hop], path[hop + 1])
      if (!more.ok || !openNow(more.open)) break
      hop++
    }
    if (hop >= 2) {
      if (await walk(path[hop])) recordStep(nether, path[hop])
      else plan.noHop = key(at)
      const own = path.slice(1, hop + 1).every(p => dug.has(key(p)))
      return pending(`${own ? '掘ってある地下通路' : '開いている所'}を進みます（${to}まで約 ${Math.round(flat)}m・Y${at.y}）`)
    }
  }
  // From the top down: a cell is taken from a face in sight, and the lowest cell of a stair down shows none until the
  // ones over it are gone. Taken bottom first, every stair down was refused 「掘れないブロックを避けて地下通路の向きを
  // 変えます」 (47 times, the Bot kept at Y73-78 and the tunnel ended twice as walled in, live 2026-12-08 04:00-04:08 JST).
  const stoodOpen = openNow(check.open)
  for (const p of [...check.open].sort((a, b) => b.y - a.y)) {
    if (isAir(getBlock(p.x, p.y, p.z))) continue
    // With no pickaxe the hands take for this block, no cell of the tunnel opens: the Bot goes back for pickaxes now
    // (dig-tool.js `noPickFor`). The cell is not counted as one that could not be dug.
    const bag = ctx.runtime?.inventory?.()?.items
    // A block above the pickaxes carried (obsidian, the gate's frame) is a wall while one for rock is carried: live
    // 2026-12-11 17:11:34-17:16:31 JST a new dig by the gate met its frame and the Bot went out for pickaxes six times
    // with a stone pickaxe at 68/131 in the bag.
    if (noPickFor(bag, getBlock(p.x, p.y, p.z)?.name) && !noPickFor(bag, 'minecraft:netherrack')) {
      block(plan, next, t)
      return pending(`持っているツルハシでは掘れないブロックを避けて地下通路の向きを変えます（${p.x}, ${p.y}, ${p.z} ${String(getBlock(p.x, p.y, p.z)?.name).replace(/^minecraft:/, '')}）`)
    }
    if (noPickFor(bag, getBlock(p.x, p.y, p.z)?.name)) {
      if (noPick) return noPick()
      nether.returning = 'supplies'
      const kept = bag.find(item => item?.count > 0 && premiumSpent(item))
      const line = `岩に使えるツルハシがなくなったため、地上へ戻って用意します（${to}まで約 ${Math.round(flat)}m${kept ? `・${kept.name.replace(/^minecraft:/, '')} の残り ${kept.durabilityRemaining} 回は黒曜石と鉱石のために残します` : ''}）`
      ctx.log?.('プレイヤーモード: ' + line)
      return pending(line)
    }
    const last = onLeave(bag)
    if (last && plan.finishSaid !== true && digTool(bag, getBlock(p.x, p.y, p.z)?.name)?.slot === last.slot) {
      plan.finishSaid = true
      ctx.log?.(`プレイヤーモード: 石のツルハシがなくなったため、地下通路の残り約 ${toOpen - FINISH_SPARE} マスは ${last.name.replace(/^minecraft:/, '')}（残り ${last.durabilityRemaining} 回）で掘り切ります（黒曜石と鉱石のために ${LAST_KEEP} 回は残します）`)
    }
    // The pickaxe is taken in hand before the check, as every other dig does (player-climb.js, player-pit.js): checked
    // with the bow still held after a ghast, each cell answered 「適切なツルハシの装備を確認できません」 and the tunnel
    // turned at the gate until a fire and a fall killed the Bot (live 2026-12-08 07:07:40-07:07:57 JST, (1935, 73, 1456)).
    // Gilded blackstone and gold blocks are a bastion's: breaking one angers every piglin that sees it. With no armour
    // worn the tunnel dug one by a bastion's wall (live 2026-12-10 13:47 JST, gilded_blackstone 1 in the bag). The
    // step is turned as for a block no pickaxe takes.
    if (PIGLIN_GOLD.test(getBlock(p.x, p.y, p.z)?.name ?? '')) {
      block(plan, next, t)
      return pending(`ピグリンを怒らせるブロックを避けて地下通路の向きを変えます（${p.x}, ${p.y}, ${p.z} ${String(getBlock(p.x, p.y, p.z)?.name).replace(/^minecraft:/, '')}）`)
    }
    if (ctx.hands.canMine && !ctx.hands.canMine(p) && !(await ctx.hands.pick(p) && ctx.hands.canMine(p))) {
      const why = String(ctx.hands.reason?.(p) ?? '').slice(0, 60)
      // A hand not yet holding the pickaxe is the Bot's state, not the cell's: the fights by the gate took the hand
      // between checks (38 magma cubes in four minutes), and every cell of the way down was refused for it (live
      // 2026-12-08 07:51:57-07:52:15 JST, blackstone at (1939..1941, 73, 1454..1456), iron pickaxe 181/250 carried).
      // The cell is kept and the step tried again.
      // A full bag is the Bot's state too: the cell is kept and the expedition's pack room throws rubble first
      // (dragon-runtime.js). Refused, every way on was taken for a dead end, 99 times in six minutes (live 2026-12-08
      // 22:47-22:49 JST, (1934, 91, 1477), 36/36 slots with 113 basalt).
      if (BAG_FULL.test(why)) return pending(`持ち物が満杯のため、空きを作ってから地下通路を掘ります（${p.x}, ${p.y}, ${p.z}）`)
      if (TOOL_STATE.test(why)) {
        // With no working pickaxe carried at all, holding one again never comes: the Bot goes back for one
        // (live 2026-12-08 12:56-13:06 JST, the iron pickaxe broken, ten minutes on this line by the gate).
        const items = ctx.runtime?.inventory?.()?.items
        if (Array.isArray(items) && !require('../dragon-supply-kit').hasWorkingPick(items, 'stone')) {
          if (noPick) return noPick()
          nether.returning = 'supplies'
          ctx.log?.('プレイヤーモード: 使えるツルハシを持っていないため、地上へ戻って用意します')
          return pending('使えるツルハシを持っていないため、地上へ戻って用意します')
        }
        return pending(`ツルハシを持ち直してから地下通路を掘ります（${p.x}, ${p.y}, ${p.z}）`)
      }
      // So is a body not at rest (a knock, a fall, a fight's last step): 「通常の地面に静止していることを確認できません」
      // gave up a basalt cell at (1953, 71, 1511) that was in the way (live 2026-12-09 19:06 JST). Asked again for a
      // while; a cell that keeps answering so is left out like any other.
      if (BODY_STATE.test(why) && stateTries(plan, p) < STATE_TRIES) return pending(`足元が落ち着いてから地下通路を掘ります（${p.x}, ${p.y}, ${p.z}・${why}）`)
      delete plan.stateFail
      block(plan, next, t)
      // Each turn is kept with its time (TURNS_KEPT), for the caller to judge a way that only turns (warped-forest.js).
      plan.turned = [...(plan.turned ?? []).filter(at => t - at < TURNS_MS), t].slice(-TURNS_KEPT)
      return pending(`掘れないブロックを避けて地下通路の向きを変えます（${p.x}, ${p.y}, ${p.z} ${String(getBlock(p.x, p.y, p.z)?.name ?? '?').replace(/^minecraft:/, '')}${why ? '・' + why : ''}）`)
    }
    if (!await ctx.hands.pick(p) || !await ctx.hands.mine(p)) {
      // A dig that fails again and again on the same cell is said with its reason, and after DIG_TRIES the step is
      // turned like a refused one: 「地下通路のブロックを掘っています」 stood for seven minutes by the gate with no
      // reason in the log (live 2026-12-08 09:40-09:47 JST, (1934, 73, 1456)).
      const why = String(ctx.hands.why?.() ?? ctx.hands.reason?.(p) ?? '').slice(0, 80)
      if (BAG_FULL.test(why)) return pending(`持ち物が満杯のため、空きを作ってから地下通路を掘ります（${p.x}, ${p.y}, ${p.z}）`)
      if (BODY_STATE.test(why) && stateTries(plan, p) < STATE_TRIES) return pending(`足元が落ち着いてから地下通路を掘ります（${p.x}, ${p.y}, ${p.z}・${why}）`)
      const tries = plan.digFail?.cell === key(p) ? plan.digFail.tries + 1 : 1
      plan.digFail = { cell: key(p), tries }
      if (tries >= DIG_TRIES) {
        delete plan.digFail
        block(plan, next, t)
        ctx.log?.(`プレイヤーモード: 地下通路の (${p.x}, ${p.y}, ${p.z}) ${String(getBlock(p.x, p.y, p.z)?.name ?? '?').replace(/^minecraft:/, '')} を ${tries} 回掘れなかったため、向きを変えます（${why || '理由不明'}）`)
        return pending('掘れなかったブロックを避けて地下通路の向きを変えます')
      }
      return pending(`地下通路のブロックを掘っています（${p.x}, ${p.y}, ${p.z}${why ? '・' + why : ''}）`)
    }
    delete plan.digFail
    delete plan.stateFail
    dug.add(key(p))
  }
  plan.dug = [...dug].slice(-6000)
  if (await walk(next)) { recordStep(nether, next); delete plan.walkFail } else {
    // A cell opened and not walked into, again and again, is left out for a while like one that could not be dug.
    // A cell of the Bot's own that stood open before this step is asked again for REFUSED_MS (see there).
    const same = plan.walkFail?.cell === key(next)
    const tries = same ? plan.walkFail.tries + 1 : 1
    const since = same ? plan.walkFail.since ?? t : t
    plan.walkFail = { cell: key(next), tries, since }
    const own = stoodOpen && dug.has(key(next))
    if (tries >= WALK_TRIES && (!own || t - since >= REFUSED_MS)) {
      delete plan.walkFail
      block(plan, next, t)
      ctx.log?.(`プレイヤーモード: 地下通路の (${next.x}, ${next.y}, ${next.z}) へ ${tries} 回歩けなかったため、別の道を探します`)
    }
  }
  if (joining) return pending(`掘ってある地下通路（${rejoin.x}, ${rejoin.y}, ${rejoin.z}）へつなぐ道を進みます（${to}まで約 ${Math.round(flat)}m・Y${at.y}）`)
  const what = !near && at.y < level - 1 ? '岩の高い所へ上る階段' : near && at.y > level ? `${to}の高さへ下りる階段` : `${to}へ向かう地下通路`
  return pending(`溶岩を確かめながら${what}を掘ります（${to}まで約 ${Math.round(flat)}m・Y${at.y}）`)
}

const TOOL_STATE = /ツルハシ|道具|装備|TOOL_|手に持/
const PIGLIN_GOLD = /^minecraft:(?:gilded_blackstone|gold_block|raw_gold_block)$/
const BAG_FULL = /持ち物が満杯/
// The dig's answers about the Bot itself, not the cell (actions/mining.js).
const BODY_STATE = /静止していること|体力を確認|持ち物の一覧|位置取得|足元は掘れません|ACTION_BUSY/
const STATE_TRIES = 40
function stateTries (plan, p) {
  const tries = plan.stateFail?.cell === key(p) ? plan.stateFail.tries + 1 : 1
  plan.stateFail = { cell: key(p), tries }
  return tries
}

// Whether `at` (a feet cell) is a cell of the Bot's own tunnel with rock over its head.
function inTunnel (nether, at, getBlock) {
  const dug = nether?.fortressTunnel?.dug
  if (!Array.isArray(dug) || !dug.includes(key(at))) return false
  const roof = getBlock(at.x, at.y + 2, at.z)
  return roof?.known === true && roof.boundingBox === 'block' && !LAVA.test(String(roof.name ?? ''))
}

module.exports = { inTunnel, tunnelStep, reopen, levelOf, leftTo, checkStep, cellIssue, stepCells, PLAN_V, TUNNEL_Y, FORTRESS_Y, NEAR_M, HOP, BLOCK_MS }
