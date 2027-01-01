'use strict'

const { mineSteps,stepCells,lineLength,segmentPoint }=require('./mine-geometry')
const { at,air,open,solid,standY,key,scope,live,received,feetAt,blocked,stopped,observe,action,results }=require('./mine-common')
const { wantLadders }=require('./mine-needs')
const { walkCell,digCell }=require('./mine-excavate')
const { climb,topStand,installRungsUpward,rungInstalled,fillCell }=require('./mine-shaft')
const { insideMine }=require('./mine-location')
const { lowLadderEntry } = require('./mine-ladder-entry')
const { clearTopHeadroom } = require('./mine-top-headroom')
const { createBuildWalk } = require('../player-build-walk')
const { underCover } = require('../player-surface')
const { standpoints } = require('../../travel/travel-detour')
const same=(a,b)=>a.x===b.x && a.z===b.z
const onShaft=(plan,feet)=>!!feet && !!plan.shaft?.ladder && Math.floor(feet.x)===plan.shaft.ladder.x && Math.floor(feet.z)===plan.shaft.ladder.z
const MAX_COVERED_DY = 12, MAX_SURFACE_DY = 48
const FLANK_DIST = 32, FLANK_REACHED_M = 24, FLANK_TRIES = 3, FLANK_WINDOW_MS = 5 * 60000
const UNDERGROUND_REENTRY_MIN_DEPTH = 16, UNDERGROUND_REENTRY_RADIUS = 48, UNDERGROUND_REENTRY_DY = 12, UNDERGROUND_REENTRY_LEG = 10
const ENTRY_LEG_TRIES = 3

// When already underground outside the mine (e.g. after exploring a lava cave at Y-51 for obsidian),
// walk or build-walk directly back into a nearby opened corridor/shaft stand on a matching layer
// instead of demanding a surface route to the entrance 120+ blocks above.
async function reenterUnderground (ctx, branch, before, to) {
  const start = ctx.getFeet()
  const plan = branch?.plan
  if (!start || !plan || start.y >= to.y - UNDERGROUND_REENTRY_MIN_DEPTH) return null
  if (typeof ctx.getBlock !== 'function' || typeof ctx.hands?.walk !== 'function') return null
  const layers = Array.isArray(plan.layers) ? plan.layers : []
  const candidates = []
  for (const layer of layers) {
    if (!Number.isFinite(layer?.y) || Math.abs(layer.y - start.y) > UNDERGROUND_REENTRY_DY) continue
    let stands
    try { stands = layerStands(ctx, plan, layer.id, branch) } catch { continue }
    for (const stand of stands.values()) {
      const dist = Math.hypot(stand.x - start.x, stand.z - start.z)
      if (dist > UNDERGROUND_REENTRY_RADIUS) continue
      candidates.push({ stand, dist, dy: Math.abs(stand.y - start.y) })
    }
  }
  if (!candidates.length) return null
  candidates.sort((a, b) => (a.dist + a.dy * 1.5) - (b.dist + b.dy * 1.5))
  const seen = new Set()
  const targets = []
  for (const c of candidates) {
    const id = `${Math.floor(c.stand.x)},${Math.floor(c.stand.y)},${Math.floor(c.stand.z)}`
    if (seen.has(id)) continue
    seen.add(id)
    targets.push(c)
    if (targets.length >= 3) break
  }
  for (const { stand, dist } of targets) {
    if (!live(ctx, before)) return stopped()
    const goalCell = { x: Math.floor(stand.x), y: Math.floor(stand.y + 0.05), z: Math.floor(stand.z) }
    try {
      if (dist <= 16) await ctx.hands.walk(stand)
      else if (typeof ctx.hands?.approach === 'function') await ctx.hands.approach(goalCell, 6)
    } catch {}
    if (!live(ctx, before)) return stopped()
    if (insideMine(ctx, branch)) {
      if (ctx.shared?.mineEntryFlank) delete ctx.shared.mineEntryFlank
      return { ...results.completed('MINE_INSIDE'), serverConfirmed: true }
    }
    const afterWalk = ctx.getFeet()
    if (afterWalk && Math.hypot(afterWalk.x - stand.x, afterWalk.z - stand.z) <= dist - 2) {
      return results.partial('MINE_REENTRY_APPROACHED', { detail: '地下から採掘場の開通済み坑道へ戻っています。' })
    }
    if (typeof ctx.hands?.block === 'function') {
      const here = afterWalk ?? start
      const hereX = Math.floor(here.x), hereZ = Math.floor(here.z)
      const span = Math.hypot(goalCell.x - hereX, goalCell.z - hereZ)
      const buildTarget = span > UNDERGROUND_REENTRY_LEG
        ? {
            x: Math.round(hereX + (goalCell.x - hereX) * (UNDERGROUND_REENTRY_LEG / span)),
            y: Math.abs(here.y - goalCell.y) <= 3 ? goalCell.y : Math.floor(here.y + 0.05),
            z: Math.round(hereZ + (goalCell.z - hereZ) * (UNDERGROUND_REENTRY_LEG / span))
          }
        : goalCell
      const build = createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared?.playerHouse, log: ctx.log })
      try {
        await build(buildTarget, {
          done: p => span > UNDERGROUND_REENTRY_LEG
            ? Math.hypot(p.x - buildTarget.x, p.z - buildTarget.z) <= 1.5 && Math.abs(p.y - buildTarget.y) <= 2
            : (p.x === goalCell.x && p.z === goalCell.z && Math.abs(p.y - goalCell.y) <= 1),
          aborted: () => !live(ctx, before),
          limits: { allowShaft: false, pad: 6, rise: 4, maxNodes: 3000, maxMs: 800, greed: 6 }
        })
      } catch {}
      if (!live(ctx, before)) return stopped()
      if (insideMine(ctx, branch)) {
        if (ctx.shared?.mineEntryFlank) delete ctx.shared.mineEntryFlank
        return { ...results.completed('MINE_INSIDE'), serverConfirmed: true }
      }
      const afterBuild = ctx.getFeet()
      if (afterBuild && Math.hypot(afterBuild.x - stand.x, afterBuild.z - stand.z) <= dist - 2) {
        return results.partial('MINE_REENTRY_APPROACHED', { detail: '地下から採掘場の開通済み坑道へ戻っています。' })
      }
    }
  }
  return null
}

// Candidate points on other sides of the mine entrance when a steep cliff blocks climbing from the current side.
function entryFlankPoint (to, local, attempt) {
  const dx = to.x - local.x, dz = to.z - local.z
  const len = Math.hypot(dx, dz)
  const ux = len >= 0.5 ? dx / len : 1, uz = len >= 0.5 ? dz / len : 0
  const dirs = [[ux, uz], [-uz, ux], [uz, -ux]]
  const [vx, vz] = dirs[attempt % dirs.length]
  return { x: Math.floor(to.x + vx * FLANK_DIST), z: Math.floor(to.z + vz * FLANK_DIST) }
}

async function tryEntryFlank (ctx, branch, before, to, local) {
  if (typeof ctx.travelTo !== 'function' || !local) return null
  const now = (ctx.now ?? Date.now)()
  const keyScope = `${branch.plan?.id ?? 'mine'}|${before}`
  const memo = ctx.shared ? (ctx.shared.mineEntryFlank ??= { key: null, tries: 0, since: 0 }) : { key: null, tries: 0, since: 0 }
  if (memo.key !== keyScope || now - memo.since >= FLANK_WINDOW_MS) {
    memo.key = keyScope; memo.tries = 0; memo.since = now
  }
  if (memo.tries >= FLANK_TRIES) return null
  let flank = null
  while (memo.tries < FLANK_TRIES && !flank) {
    const candidate = entryFlankPoint(to, local, memo.tries++)
    if (Math.hypot(candidate.x + 0.5 - local.x, candidate.z + 0.5 - local.z) > FLANK_REACHED_M) flank = candidate
  }
  if (!flank) return null
  const cell = { x: Math.floor(to.x), y: to.y, z: Math.floor(to.z) }
  ctx.log?.(`採掘場: 入口 (${cell.x}, ${cell.y}, ${cell.z}) へ現在の側から登れないため、別の側 (${flank.x}, ${flank.z}) へ回ってから入り直します（${memo.tries}/${FLANK_TRIES}）`)
  try {
    await ctx.travelTo({ destination: flank }, { aborted: () => !live(ctx, before) })
  } catch {
    return null
  }
  if (!live(ctx, before)) return stopped()
  const after = ctx.getFeet()
  if (after && (Math.hypot(after.x - local.x, after.z - local.z) >= 8 || Math.abs(after.y - to.y) <= Math.abs(local.y - to.y) - 2)) {
    return results.partial('MINE_ENTRY_FLANKED', { detail: '採掘場の入口へ別の側から入り直します。' })
  }
  return null
}

// The shaft's columns as the entry routes see them: below the cell under the top they are hidden (unreceived), so no
// route digs into or stands in the shaft. The cell under the top is a floor that is never mined (the filled columns'
// ground beside the ladder), and the top and above are the real surface. With the whole column hidden, the Bot that
// clung to the shaft's top ladder rung had no start: 「採掘場の入口への道を作れません（NO_BUILD_ROUTE）」 with
// 「調べたマス 2」 every 24 s from (15318.7, 101.5, 11382.5), the entrance two cells away, for almost four hours
// (live 2026-12-07 06:02-09:50 JST). A plan without topY keeps the whole column hidden.
function shaftHiddenBlock (block, shaft) {
  const columns = new Set((shaft?.columns ?? []).map(p => `${p.x},${p.z}`))
  const top = Number.isFinite(shaft?.topY) ? shaft.topY : Infinity
  return (x, y, z) => {
    if (!columns.has(`${x},${z}`) || y >= top) return block(x, y, z)
    if (y < top - 1) return { known: false }
    const found = block(x, y, z)
    return found && typeof found === 'object' ? { ...found, natural: false } : found
  }
}

async function advanceEntryLeg (ctx, branch, before, to, from, { uphill = false } = {}) {
  if (!from || typeof ctx.getBlock !== 'function' || typeof ctx.hands?.block !== 'function') return null
  const remaining = p => Math.hypot(p.x - to.x, p.z - to.z)
  // From the open sky no leg ends under an overhang below the entrance: the next step climbs out of there first, back
  // to where this one began. Live 2027-01-01 01:16-01:26 JST: (-28,67,106) to (-33,68,104) and back, 118 times.
  const covered = p => underCover(ctx.getBlock, { x: p.x, y: p.y + 1.62, z: p.z })
  const undone = !covered(from) ? p => p.y < to.y - 3 && covered(p) : () => false
  const spots = standpoints(ctx.getBlock, from, to).filter(p => !undone(p) && (!uphill ||
    (p.y > from.y && p.y <= to.y && remaining(p) <= remaining(from) - 3))).slice(0, ENTRY_LEG_TRIES)
  if (!spots.length) return null
  const hands = { ...ctx.hands, block: shaftHiddenBlock(ctx.hands.block, branch.plan?.shaft) }
  const build = createBuildWalk({ hands, getHouse: () => ctx.shared?.playerHouse, log: ctx.log })
  const startDist = Math.hypot(from.x - to.x, from.z - to.z)
  const startDy = Math.abs(from.y - to.y)
  const startChunkX = Math.floor(from.x / 16), startChunkZ = Math.floor(from.z / 16)
  const fy = Math.floor(from.y + 0.001)
  for (const spot of spots) {
    if (!live(ctx, before)) return stopped()
    try {
      await build(spot, {
        done: c => Math.abs(c.x - spot.x) <= 1 && Math.abs(c.z - spot.z) <= 1 && Math.abs(c.y - spot.y) <= 1 && !undone(c),
        aborted: () => !live(ctx, before),
        limits: { allowShaft: false, pad: 8, rise: Math.max(8, Math.abs(spot.y - fy) + 2), maxNodes: 12000, maxMs: 2000, greed: 3 }
      })
    } catch {}
    if (!live(ctx, before)) return stopped()
    const after = ctx.getFeet()
    if (!after) continue
    const afterDist = Math.hypot(after.x - to.x, after.z - to.z)
    const afterDy = Math.abs(after.y - to.y)
    const leftChunk = Math.floor(after.x / 16) !== startChunkX || Math.floor(after.z / 16) !== startChunkZ
    if (afterDist <= 24) return 'reached'
    if (afterDist <= startDist - 2 || (afterDy <= startDy - 2 && afterDist <= startDist + 2) || (leftChunk && afterDist <= startDist + 4)) {
      return results.partial('MINE_ENTRY_APPROACHING', { detail: '採掘場の入口へ向かって斜面を進んでいます。' })
    }
  }
  return null
}

// Every underground consumer enters through the same received surface approach
// and ladder. A chest or saved work point is not a surface walking destination.
async function enterMine(ctx,branch){
  if(!live(ctx))return stopped()
  if(insideMine(ctx,branch)){
    if (ctx.shared?.mineEntryFlank) delete ctx.shared.mineEntryFlank
    return {...results.completed('MINE_INSIDE'),serverConfirmed:true}
  }
  const before = scope(ctx), { shaft } = branch.plan, to = entryStand(ctx, branch.plan)
  const distance = feet => feet ? Math.hypot(feet.x - to.x, feet.z - to.z) : Infinity
  const covered = feet => !!feet && typeof ctx.getBlock === 'function' && underCover(ctx.getBlock, { x: feet.x, y: feet.y + 1.62, z: feet.z })
  // Clinging to the shaft's own ladder near its top: no walk or build walk starts from a rung (the settling slides down
  // the ladder: 「Settling exceeds the bounded vertical displacement」, and each failed step off it was barred), so the
  // ladder's own move takes the body up onto the top landing first. Live 2026-12-07 06:02-09:50 JST: feet
  // (15318.7, 101.5, 11382.5) in the top rung, 「採掘場の入口への道を作れません（NO_BUILD_ROUTE・調べたマス 2）」 every 24 s.
  const rungFeet = ctx.getFeet()
  if (rungFeet && shaft?.ladder && Number.isFinite(shaft.topY) && typeof ctx.minePorts?.ladderMove === 'function' &&
      Math.floor(rungFeet.x) === shaft.ladder.x && Math.floor(rungFeet.z) === shaft.ladder.z &&
      rungFeet.y >= shaft.topY - 2 && rungFeet.y < shaft.topY + 1 &&
      at(ctx, { x: shaft.ladder.x, y: Math.floor(rungFeet.y + 1e-7), z: shaft.ladder.z })?.name === 'minecraft:ladder') {
    // A block over the head (the shaft's top was left covered: dirt at (15318, 103, 11382) over the rung, the body
    // 1.8 tall from 101.51) keeps the ladder from taking the body: LADDER_ORIGIN_UNSUPPORTED (live 2026-12-07 10:04 JST).
    // It is dug first, as the entrance's own ground.
    for (let y = Math.floor(rungFeet.y + 1e-7) + 1; y <= Math.floor(rungFeet.y + 1.8 - 1e-7); y++) {
      const head = { x: shaft.ladder.x, y, z: shaft.ladder.z }
      if (!solid(at(ctx, head))) continue
      const dug = await digCell(ctx, branch, head, 'shaft_head')
      if (!live(ctx, before)) return stopped()
      if (!received(dug)) return dug
    }
    // The third cell over the way out as well, over the landing too (mine-top-headroom.js).
    const roomed = await clearTopHeadroom(ctx, branch, topStand(branch.plan))
    if (!live(ctx, before)) return stopped()
    if (roomed) return roomed
    const off = await climb(ctx, branch, topStand(branch.plan))
    if (!live(ctx, before)) return stopped()
    if (!received(off)) return off
  }
  const noRoute = (detail = '採掘場の入口へ安全な地上路が見つかりません。') => blocked('MINE_ENTRY_UNREACHABLE', detail, 'position_changed')
  // The shaft's top worn away (an old mine: ladder only up to Y74 of topY 77, the approach's floor gone, live
  // 2026-12-07 13:26-13:28 JST at (15358, 11501)): the ladder is mounted from a stand beside its highest rung.
  const low = lowLadderEntry(ctx, shaft)
  if (low && distance(ctx.getFeet()) <= 12) {
    const here = ctx.getFeet()
    if (here && Math.floor(here.x) === low.x && Math.floor(here.z) === low.z && Math.abs(here.y - low.y) < 0.6) {
      if (ctx.shared?.mineEntryFlank) delete ctx.shared.mineEntryFlank
      return { ...results.completed('MINE_LOW_TOP'), serverConfirmed: true }
    }
    const stand = { x: low.x + 0.5, y: low.y, z: low.z + 0.5 }
    if (typeof ctx.hands?.block === 'function') {
      // The stand is often the bay's own column beside the ladder, which the hidden shaft would bar: plain terrain here.
      const build = createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared?.playerHouse, log: ctx.log })
      let route = null
      try {
        route = await build(low, { done: p => p.x === low.x && p.y === low.y && p.z === low.z, aborted: () => !live(ctx, before),
          limits: { allowShaft: false, pad: 7, rise: 5, maxNodes: 9000 } })
      } catch {}
      if (!live(ctx, before)) return stopped()
      const now = ctx.getFeet()
      if (now && Math.floor(now.x) === low.x && Math.floor(now.z) === low.z && Math.abs(now.y - low.y) < 0.6) {
        return walkCell(ctx, branch, stand, 'mine_entry')
      }
      if (!route?.ok) ctx.log?.(`採掘場: はしごの上端 (${low.x}, ${low.y}, ${low.z}) のそばへ行けません（${route?.code ?? '不明'}）`)
    }
  }
  // Below the entrance and outside the mine (a pit the gathering dug, a cave): every way on from here is a surface
  // approach, so the shared way up runs first (the expedition's `climbUp`, dragon-rise.js: own tunnel, a walk to
  // the open sky, or straight up; nothing under the open sky). Live 2026-11-24 16:35:53 JST: from the bottom of
  // the stone pit at (9862, 52, 10245), 14 below the entrance and 15m from it, 「採掘場の入口へ安全な地上路が
  // 見つかりません」 every two seconds and the feet did not move.
  // Live 2026-12-06 15:37-15:58 JST: on an open mountain slope (15311..15312, 78..80, 11384), 22 below the entrance
  // (15319, 101, 11382), `climbUp` ran unconditionally under open sky (spamming 「縦坑の外として地上へ出ます」) and
  // the 12-block height cap refused the build-walk immediately. Only call `climbUp` when under cover, and allow
  // open-sky slope climbs up to MAX_SURFACE_DY (with bounded flanking if a cliff cannot be climbed directly).
  // Inside the enclosed home (the Waterguard's rooms): out by its door first. The walk and the build walk end behind
  // its walls, which they may not dig: 「採掘場の入口への道を作れません（NO_BUILD_ROUTE）」 from beside the furnace
  // for six minutes after the iron pickaxe was made there (live 2026-12-03 11:09-11:15 JST, (15330,79,11514)).
  if (ctx.operations?.interactions && ctx.hands?.walk) {
    let left = true
    try { left = typeof ctx.leaveHome === 'function' ? await ctx.leaveHome() : await require('../house/leave-home').leaveHome(ctx) } catch { left = false }
    if (!live(ctx, before)) return stopped()
    if (!left) return noRoute('家の扉から外へ出られませんでした。')
  }
  const start = ctx.getFeet()
  const reentered = await reenterUnderground(ctx, branch, before, to)
  if (reentered) return reentered
  const deepUnderground = !!start && start.y < to.y - MAX_SURFACE_DY
  if (start && start.y < to.y - 3 && (typeof ctx.climbUp === 'function' || deepUnderground && typeof ctx.rise === 'function') && (typeof ctx.getBlock !== 'function' || covered(start) || deepUnderground)) {
    let riseOut = null
    try {
      if (deepUnderground && typeof ctx.climbUp === 'function') riseOut = await ctx.climbUp({ force: true })
      else if (deepUnderground && !covered(start) && typeof ctx.rise === 'function') riseOut = await ctx.rise({ force: true })
      else if (typeof ctx.climbUp === 'function') riseOut = await ctx.climbUp()
    } catch {}
    if (!live(ctx, before)) return stopped()
    const afterRise = ctx.getFeet()
    const roseStep = !!afterRise && (afterRise.y >= start.y + 2 || Math.hypot(afterRise.x - start.x, afterRise.z - start.z) >= 3)
    if (deepUnderground && roseStep && afterRise.y < to.y - MAX_SURFACE_DY && distance(afterRise) > 24) {
      return results.partial('MINE_UNDERGROUND_RISING', { detail: '地下から地上へ登って採掘場へ向かっています。' })
    }
    if (deepUnderground && !roseStep && ctx.shared) {
      const sig = `${Math.floor(start.x)},${Math.floor(start.y)},${Math.floor(start.z)}:${riseOut?.code ?? riseOut?.reason ?? 'NONE'}`
      if (ctx.shared.mineUndergroundRiseSaid !== sig) {
        ctx.shared.mineUndergroundRiseSaid = sig
        ctx.log?.(`採掘場: 地下 (${Math.floor(start.x)}, ${Math.floor(start.y)}, ${Math.floor(start.z)}) から地上へ登れませんでした（${riseOut?.code ?? riseOut?.reason ?? '変化なし'}）`)
      }
    }
  }
  // Supply work can end well beyond the local approach and build budgets.
  // Travel only to the saved surface entrance, then check its exact arrival.
  let feet = ctx.getFeet()
  // A distant entrance on a cliff can be above the entire walkable
  // valley. Try a received uphill stand before returning to the same
  // pond on the wide route. The entrance itself still needs walkCell.
  if (feet && distance(feet) > 24 && distance(feet) <= 96 &&
      to.y - feet.y > MAX_COVERED_DY && to.y - feet.y <= MAX_SURFACE_DY &&
      typeof ctx.getBlock === 'function' && typeof ctx.hands?.block === 'function' &&
      Math.abs(feet.y - Math.round(feet.y)) < 0.05 &&
      solid(ctx.getBlock(Math.floor(feet.x), Math.round(feet.y) - 1, Math.floor(feet.z))) &&
      open(ctx.getBlock(Math.floor(feet.x), Math.round(feet.y), Math.floor(feet.z)))) {
    const leg = await advanceEntryLeg(ctx, branch, before, to, feet, { uphill: true })
    if (leg && leg !== 'reached') return leg
    if (!live(ctx, before)) return stopped()
    feet = ctx.getFeet()
    if (!feet) return blocked('MINE_POSITION_UNKNOWN', '現在位置を確認します。')
  }
  if (feet && distance(feet) > 24 && typeof ctx.travelTo === 'function') {
    const beforeDist = distance(feet), beforeDy = Math.abs(feet.y - to.y)
    let onSlope = false
    try {
      // A relay can already be in the entrance chunk, but 20 blocks
      // below the ladder. Hand the slope to the local builder on dry
      // ground. This interrupts travel only; walkCell still needs its receipt.
      const nearSlope = () => {
        const p = ctx.getFeet()
        if (!live(ctx, before) || !(distance(p) <= 14) || typeof ctx.getBlock !== 'function' ||
            Math.abs(p.y - to.y) > MAX_SURFACE_DY || Math.abs(p.y - Math.round(p.y)) > 0.03 || covered(p)) return false
        const x = Math.floor(p.x), y = Math.round(p.y), z = Math.floor(p.z)
        return solid(ctx.getBlock(x, y - 1, z)) && open(ctx.getBlock(x, y, z)) && open(ctx.getBlock(x, y + 1, z))
      }
      await ctx.travelTo({ destination: { x: Math.floor(to.x), y: Math.floor(to.y), z: Math.floor(to.z) } }, { aborted: () => !live(ctx, before), until: nearSlope })
      onSlope = !!ctx.lightOnWay && nearSlope()
    } catch (error) {
      return live(ctx, before) ? noRoute(`採掘場への地上移動を開始できません（${error.code ?? error.message}）。`) : stopped()
    }
    if (!live(ctx, before)) return stopped()
    // The last long-distance waypoint can be the only stop within reach
    // of the unlit path. Wait for travel to release movement first.
    if (onSlope && ctx.getFeet()?.y >= shaft.topY) {
      await ctx.lightOnWay()
      if (!live(ctx, before)) return stopped()
    }
    const afterTravel = ctx.getFeet()
    if (!afterTravel || distance(afterTravel) > 24) {
      const afterDist = afterTravel ? distance(afterTravel) : Infinity
      const afterDy = afterTravel ? Math.abs(afterTravel.y - to.y) : Infinity
      if (afterTravel && (afterDist <= beforeDist - 2 || (afterDy <= beforeDy - 2 && afterDist <= beforeDist + 2))) {
        return results.partial('MINE_ENTRY_APPROACHING', { detail: '採掘場の入口へ向かって地上を進んでいます。' })
      }
      const leg = await advanceEntryLeg(ctx, branch, before, to, afterTravel ?? feet)
      if (leg && leg !== 'reached') return leg
      if (leg !== 'reached') {
        const current = ctx.getFeet() ?? afterTravel ?? feet
        if (!covered(current)) {
          const flanked = await tryEntryFlank(ctx, branch, before, to, current)
          if (flanked) return flanked
        }
        return noRoute()
      }
    }
  }
  if (distance(ctx.getFeet()) > 12 && typeof ctx.hands?.approach === 'function') {
    const onHop = async () => {
      if (live(ctx, before) && ctx.getFeet()?.y >= shaft.topY && !covered(ctx.getFeet())) await ctx.lightOnWay()
    }
    await ctx.hands.approach(to, 1, ctx.lightOnWay ? { onHop } : undefined)
    if (!live(ctx, before)) return stopped()
  }
  if (distance(ctx.getFeet()) <= 12) {
    const entrance = { x: Math.floor(to.x), y: to.y, z: Math.floor(to.z) }
    const workstations = ctx.operations?.playerWorkstations
    if (workstations?.recoverAt) {
      const block = at(ctx, entrance)
      if (block?.known === true && ['minecraft:crafting_table', 'minecraft:furnace'].includes(block.name)) {
        await workstations.recoverAt(entrance, { signal: ctx.signal })
        if (!live(ctx, before)) return stopped()
        // The block can be cleared before the inventory pickup is confirmed.
        // Walking only needs the received air; recovery retains its own debt.
        if (!open(at(ctx, entrance))) return noRoute('採掘場の入口にある設備の回収を待ちます。')
      }
    }
    const walked = await walkCell(ctx, branch, to, 'mine_entry')
    if (walked.code !== 'MINE_WALK_REFUSED') {
      if (received(walked) && ctx.shared?.mineEntryFlank) delete ctx.shared.mineEntryFlank
      return walked
    }
  }

  // The nearest walking hop can end at the same edge on every try. Build a
  // bounded approach to the saved entrance, preserving its shaft columns.
  const local = ctx.getFeet()
  const cell = { x: Math.floor(to.x), y: to.y, z: Math.floor(to.z) }
  const under = covered(local)
  const dy = local ? Math.abs(local.y - to.y) : Infinity
  const maxDy = under ? MAX_COVERED_DY : MAX_SURFACE_DY
  if (!local || distance(local) > 24 || typeof ctx.hands?.block !== 'function' ||
      typeof ctx.minePorts?.confirmPosition !== 'function') return noRoute()
  if (dy > maxDy) {
    if (!under) {
      const flanked = await tryEntryFlank(ctx, branch, before, to, local)
      if (flanked) return flanked
    }
    return noRoute()
  }
  const entranceCells = [{ ...cell, y: cell.y - 1 }, cell, { ...cell, y: cell.y + 1 }]
  const unknownEntrance = entranceCells.filter(p => at(ctx, p)?.known !== true)
  if (unknownEntrance.length && typeof ctx.minePorts?.observe === 'function') {
    return observe(ctx, unknownEntrance, '採掘場の入口の床と頭上を受信します。')
  }
  const entranceKnown = () => solid(at(ctx, { ...cell, y: cell.y - 1 })) && open(at(ctx, cell)) && open(at(ctx, { ...cell, y: cell.y + 1 }))
  // The entrance's own floor dug away (a gathering took the stand, the ground under it still solid): it is placed
  // back as the shaft's top landing is. Live 2026-12-07 11:51 JST: (15318, 100, 11384) air over grass, 「採掘場の入口の
  // 床と頭上を再確認します」 every few seconds.
  // A creeper's crater two or three deep under it is filled from its ground up, one cell a pass: with the ground one
  // lower still, nothing was placed and the Bot stood beside it (live 2027-01-01 10:15-10:32 JST, (-2, 103, -10)).
  let floorCell = { ...cell, y: cell.y - 1 }
  for (let down = 0; down < 2 && air(at(ctx, floorCell)) && air(at(ctx, { ...floorCell, y: floorCell.y - 1 })); down++) floorCell = { ...floorCell, y: floorCell.y - 1 }
  if (!entranceKnown() && air(at(ctx, floorCell)) && solid(at(ctx, { ...floorCell, y: floorCell.y - 1 })) &&
      open(at(ctx, cell)) && open(at(ctx, { ...cell, y: cell.y + 1 }))) {
    const reach = feet => feet ? Math.hypot(feet.x - (floorCell.x + 0.5), feet.y + 1.62 - (floorCell.y + 0.5), feet.z - (floorCell.z + 0.5)) : Infinity
    if (reach(ctx.getFeet()) > 4 && typeof ctx.hands?.approach === 'function') {
      await ctx.hands.approach({ x: floorCell.x + 0.5, y: floorCell.y, z: floorCell.z + 0.5 }, 2)
      if (!live(ctx, before)) return stopped()
    }
    if (reach(ctx.getFeet()) <= 4.5) {
      const floored = await fillCell(ctx, branch, floorCell, 'mine_entry_floor')
      if (!live(ctx, before)) return stopped()
      if (!received(floored)) return floored
      if (floorCell.y < cell.y - 1) return results.partial('MINE_ENTRY_FLOOR_RISING', { detail: '採掘場の入口の床の下を埋めています。' })
    } else if (local && typeof ctx.hands?.block === 'function') {
      // Out of reach (33 above it on a floating island's pillar, live 2026-12-07 12:31 JST): the build walk goes to a
      // stand beside the missing floor first; the next pass places it.
      const hands = { ...ctx.hands, block: shaftHiddenBlock(ctx.hands.block, shaft) }
      const build = createBuildWalk({ hands, getHouse: () => ctx.shared?.playerHouse, log: ctx.log })
      const beside = p => Math.abs(p.x - floorCell.x) <= 2 && Math.abs(p.z - floorCell.z) <= 2 && Math.abs(p.y - cell.y) <= 1 &&
        !(p.x === floorCell.x && p.z === floorCell.z)
      const high = local.y > cell.y + MAX_COVERED_DY
      let route = null
      try {
        route = await build(cell, { done: beside, aborted: () => !live(ctx, before),
          limits: { allowShaft: high, pad: Math.min(16, Math.max(7, Math.ceil(dy * 0.6))), rise: 6, maxNodes: 24000, maxMs: 3000, greed: 3 } })
      } catch {}
      if (!live(ctx, before)) return stopped()
      if (reach(ctx.getFeet()) > 4.5) return noRoute(`採掘場の入口の床のそばへ行けません（${route?.code ?? '不明'}）。`)
      return results.partial('MINE_ENTRY_APPROACHING', { detail: '採掘場の入口の床を置き直すため、そばへ来ました。' })
    }
  }
  // The entrance's body filled (dirt over a reused mine's stand: (15360, 96..97, 11460) under a torch, every walk
  // 「No safe route found」, live 2026-12-11 00:23-00:27 JST): the filled cells are dug from beside, head first.
  if (!entranceKnown() && solid(at(ctx, floorCell))) {
    const body = [{ ...cell, y: cell.y + 1 }, cell].filter(p => !open(at(ctx, p)))
    if (body.length && body.every(p => solid(at(ctx, p)))) {
      const reach = (feet, p) => feet ? Math.hypot(feet.x - (p.x + 0.5), feet.y + 1.62 - (p.y + 0.5), feet.z - (p.z + 0.5)) : Infinity
      for (const p of body) {
        if (reach(ctx.getFeet(), p) > 4.5 && typeof ctx.hands?.approach === 'function') {
          await ctx.hands.approach({ x: p.x + 0.5, y: cell.y, z: p.z + 0.5 }, 2)
          if (!live(ctx, before)) return stopped()
        }
        if (reach(ctx.getFeet(), p) > 4.5) return noRoute(`採掘場の入口をふさぐ ${String(at(ctx, p)?.name ?? '').replace('minecraft:', '')} のそばへ行けません。`)
        const name = String(at(ctx, p)?.name ?? '').replace('minecraft:', '')
        const dug = await digCell(ctx, branch, p, 'mine_entry_clear')
        if (!live(ctx, before)) return stopped()
        if (!received(dug)) return dug
        ctx.log?.(`採掘場: 入口の立つ場所 (${p.x}, ${p.y}, ${p.z}) をふさいでいた ${name} を掘りました`)
      }
      if (entranceKnown()) return walkCell(ctx, branch, to, 'mine_entry')
    }
  }
  if (!entranceKnown()) return noRoute('採掘場の入口の床と頭上を再確認します。')
  const hands = { ...ctx.hands, block: shaftHiddenBlock(ctx.hands.block, shaft) }
  const build = createBuildWalk({ hands, getHouse: () => ctx.shared?.playerHouse, log: ctx.log })
  // Well above the entrance (a floating island, a pillar): the own pillar may be dug down (build-route.js 'shaft').
  const limits = dy > MAX_COVERED_DY
    ? { allowShaft: local.y > to.y + MAX_COVERED_DY, pad: Math.min(16, Math.max(10, Math.ceil(dy * 0.6))), rise: 6, maxNodes: 24000, maxMs: 3000, greed: 3 }
    : { allowShaft: false, pad: 7, rise: 5, maxNodes: 9000 }
  const built = await action(ctx, branch, { kind: 'walk', purpose: 'mine_entry', target: { ...to } }, async () => {
    const route = await build(cell, {
      done: p => p.x === cell.x && p.y === cell.y && p.z === cell.z,
      aborted: () => !live(ctx, before),
      limits
    })
    if (!live(ctx, before)) return stopped()
    if (!route.ok) return noRoute(`採掘場の入口への道を作れません（${route.code}）。`)
    if (!feetAt(ctx, to) || !entranceKnown()) return noRoute('採掘場の入口の足場と到着位置を再確認します。')
    return ctx.minePorts.confirmPosition(to)
  }, () => feetAt(ctx, to) && entranceKnown())
  if (received(built)) {
    if (ctx.shared?.mineEntryFlank) delete ctx.shared.mineEntryFlank
    return built
  }
  if (built?.code === 'MINE_ENTRY_UNREACHABLE' && !under && live(ctx, before)) {
    const flanked = await tryEntryFlank(ctx, branch, before, to, ctx.getFeet() ?? local)
    if (flanked) return flanked
  }
  return built
}

// Where the mine is entered from: the approach, or the top landing beside the ladder when the approach's floor is
// received gone and the landing stands. The way down climbs from the top landing either way (reachLayer). Live
// 2026-12-08 05:24 JST: on the top landing (15360.5, 77, 11502.5) after climbing the shaft, the approach
// (15358, 76, 11501) a hole three deep, 「採掘場の入口の床と頭上を再確認します」 with no end.
function entryStand (ctx, plan) {
  const shaft = plan.shaft
  if (typeof ctx.getBlock !== 'function' || !shaft.approach) return shaft.approach
  const stands = p => {
    const x = Math.floor(p.x), z = Math.floor(p.z), y = Math.floor(p.y + 0.01)
    return solid(at(ctx, { x, y: y - 1, z })) && open(at(ctx, { x, y, z })) && open(at(ctx, { x, y: y + 1, z }))
  }
  const approachFloor = at(ctx, { x: Math.floor(shaft.approach.x), y: Math.floor(shaft.approach.y + 0.01) - 1, z: Math.floor(shaft.approach.z) })
  if (approachFloor?.known !== true || solid(approachFloor)) return shaft.approach
  const landing = shaft.topLanding ?? (shaft.columns?.length >= 3 && Number.isFinite(shaft.topY) ? topStand(plan) : null)
  return landing && stands(landing) ? landing : shaft.approach
}

function layerStands(ctx,plan,layer,reentry=null){
  const out=new Map(),y=plan.layers.find(p=>p.id===layer)?.y
  if(y==null)return out
  const add=p=>{
    const floor=at(ctx,{...p,y:y-1})
    if(solid(floor) && open(at(ctx,{...p,y})) && open(at(ctx,{...p,y:y+1})))out.set(`${p.x},${p.z}`,{x:p.x+0.5,y:standY(floor,y),z:p.z+0.5})
  }
  // On reentry, a natural cave can look walkable across dozens of future
  // steps. Only an opened prefix can take us back into the mine. Ordinary
  // construction still needs every stand, including the unfinished step.
  // Walking needs only the floor columns. Expanding every step's torch
  // supports and chest layout here blocked input on large mines.
  const columns = (segment, start, end) => {
    if (y < segment.from.y || y >= segment.from.y + segment.height) return
    for (let i = start; i < end; i++) {
      for (let w = 0; w < segment.width; w++) add(segmentPoint(segment, i, w))
    }
  }
  if (!reentry) {
    for (const s of plan.segments) if (s.layer === layer) columns(s, 0, lineLength(s))
  } else {
    const progress = reentry.progress?.[layer], steps = mineSteps(plan, { layer })
    const segments = new Map(plan.segments.map(s => [s.id, s]))
    for (let i = 0; i < Math.min(steps.length, progress?.cursor ?? 0); i++) {
      if (progress.blocked?.some(span => i >= span.fromCursor && i < span.toCursor)) continue
      const step = steps[i]
      columns(segments.get(step.segmentId), step.offset, step.offset + step.count)
    }
  }
  if (!reentry || reentry.shaft?.landings?.[layer]) {
    for (const c of plan.shaft.columns) add(c)
    if (reentry) for (const p of plan.shaft.landings?.find(row => row.layer === layer)?.clear ?? []) if (p.y === y) add(p)
  }
  return out
}

// The floor cell of a corridor column, received as air with the body above it open and a block beside or under it to
// place against; null otherwise. A pocket under the floor can be deeper than one block (a lapis taken from under a
// branch floor left a hole two deep across it: live 2026-12-05 09:46 and 23:55 JST).
function floorHole (ctx, plan, layer, target) {
  const y = plan.layers.find(p => p.id === layer)?.y
  if (y == null) return null
  const x = Math.floor(target.x), z = Math.floor(target.z)
  if (plan.shaft.columns.some(c => c.x === x && c.z === z)) return null
  const cell = { x, y: y - 1, z }
  const support = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].some(([dx, dy, dz]) => solid(at(ctx, { x: x + dx, y: cell.y + dy, z: z + dz })))
  return air(at(ctx, cell)) && support && open(at(ctx, { x, y, z })) && open(at(ctx, { x, y: y + 1, z })) ? cell : null
}

const DIG_THROUGH = 3
const LIQUID = /water|lava/
// The planned column beside the reached stands whose body cells are received solid with no liquid beside them, and
// past which a stand not yet reached lies: the one nearest the target, as { x, z, cells }, or null.
function digThroughColumn (ctx, plan, layer, nodes, parents, target, finish = null) {
  const y = plan.layers.find(p => p.id === layer)?.y
  if (y == null) return null
  const planned = corridorColumns(plan, layer)
  const sides = [[1, 0], [-1, 0], [0, 1], [0, -1]]
  const dry = cell => [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].every(([dx, dy, dz]) => {
    const b = at(ctx, { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz })
    return b?.known === true && !LIQUID.test(b.name ?? '') && !b.extra?.length
  })
  let best = null
  for (const id of parents.keys()) {
    const p = nodes.get(id), x = Math.floor(p.x), z = Math.floor(p.z)
    for (const [dx, dz] of sides) {
      const cx = x + dx, cz = z + dz, col = `${cx},${cz}`
      if (nodes.has(col) || !planned.has(col) || !solid(at(ctx, { x: cx, y: y - 1, z: cz }))) continue
      const cells = [{ x: cx, y, z: cz }, { x: cx, y: y + 1, z: cz }]
      if (!cells.some(c => solid(at(ctx, c))) || !cells.every(c => solid(at(ctx, c)) || open(at(ctx, c))) || !cells.every(dry)) continue
      // The target column itself needs no stand past it: its own floor is the end of the walk.
      if (col !== finish && !sides.some(([ex, ez]) => { const past = `${cx + ex},${cz + ez}`; return past !== id && nodes.has(past) && !parents.has(past) })) continue
      const d = Math.hypot(cx + 0.5 - target.x, cz + 0.5 - target.z)
      if (!best || d < best.d) best = { x: cx, z: cz, cells, d, from: id }
    }
  }
  return best
}

// The planned target column with a solid floor and a body of received solid or open cells, at least one solid, and no
// liquid next to them: one that digThroughColumn may open.
function targetDiggable (ctx, branch, layer, target) {
  const plan = branch.plan
  const y = plan.layers.find(p => p.id === layer)?.y
  if (y == null) return false
  const x = Math.floor(target.x), z = Math.floor(target.z)
  if (!corridorColumns(plan, layer).has(`${x},${z}`) || !solid(at(ctx, { x, y: y - 1, z }))) return false
  const cells = [{ x, y, z }, { x, y: y + 1, z }]
  const dry = cell => [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].every(([dx, dy, dz]) => {
    const b = at(ctx, { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz })
    return b?.known === true && !LIQUID.test(b.name ?? '') && !b.extra?.length
  })
  if (!cells.some(c => solid(at(ctx, c))) || !cells.every(c => solid(at(ctx, c)) || open(at(ctx, c))) || !cells.every(dry)) return false
  if (cells.some(c => open(at(ctx, c)))) return true
  // Never reopen a closed line to advance it. A temporary seal can
  // instead lie *behind* a worker closing its current section. Require
  // both owned blocks, the previous floor and the actual way back.
  const task = branch.segmentTask, progress = branch.progress?.[layer]
  if (!task?.closingHazard || task.layer !== layer || task.cursor !== progress?.cursor || !branch.temporarySeals?.length) return false
  const step = mineSteps(plan, { layer })[task.cursor]
  if (!step || step.id !== task.stepId || !['branch', 'main'].includes(step.kind)) return false
  const { approach, clear } = stepCells(plan, step), feet = ctx.getFeet()
  if (!feet || Math.hypot(target.x - approach.x, target.y - approach.y, target.z - approach.z) > 0.01 ||
      !clear.some(p => p.x === Math.floor(feet.x) && p.z === Math.floor(feet.z))) return false
  const { bottomSlab, FILL_BLOCKS } = require('./mine-observed')
  const line = plan.segments.find(s => s.id === step.segmentId)
  const past = { x: x - line.forward.x, y, z: z - line.forward.z }
  return bottomSlab(at(ctx, { x, y: y - 1, z })) && bottomSlab(at(ctx, { ...past, y: y - 1 })) &&
    open(at(ctx, past)) && open(at(ctx, { ...past, y: y + 1 })) &&
    cells.every(p => {
      const b = at(ctx, p)
      return FILL_BLOCKS.includes(b.name) && !b.protected && !b.protectionSource &&
        branch.temporarySeals.some(s => key(s) === key(p) && s.name === b.name)
    })
}

// The columns of the layer's planned corridors (a hole is filled only where a corridor runs).
const corridorCache = new WeakMap()
function corridorColumns (plan, layer) {
  let byLayer = corridorCache.get(plan)
  if (!byLayer) corridorCache.set(plan, byLayer = new Map())
  if (byLayer.has(layer)) return byLayer.get(layer)
  const y = plan.layers.find(p => p.id === layer)?.y, out = new Set()
  if (y != null) for (const step of mineSteps(plan, { layer })) for (const p of stepCells(plan, step).clear) if (p.y === y) out.add(`${p.x},${p.z}`)
  byLayer.set(layer, out)
  return out
}

function columnKnown (ctx, plan, layer, target) {
  const y = plan.layers.find(p => p.id === layer)?.y
  if (y == null) return true
  const x = Math.floor(target.x), z = Math.floor(target.z)
  return at(ctx, { x, y: y - 1, z })?.known === true &&
    at(ctx, { x, y, z })?.known === true &&
    at(ctx, { x, y: y + 1, z })?.known === true
}

async function walkPath (ctx, branch, nodes, parents, start, goal) {
  const path = []
  for (let id = goal; id !== start; id = parents.get(id)) path.push(nodes.get(id))
  path.reverse()
  // Keep walks bounded and check every corner against the actual received arrival.
  for (let index = 0; index < path.length;) {
    let end = index
    while (end + 1 < path.length && end - index < 5) {
      const a = path[index], b = path[end + 1]
      if (a.x !== b.x && a.z !== b.z) break
      end++
    }
    const out = await walkCell(ctx, branch, path[end], 'mine_route')
    if (!received(out)) return out
    index = end + 1
  }
  return { ...results.completed('MINE_ROUTE_CONFIRMED'), serverConfirmed: true }
}

// Travel between already excavated branches uses their received floors. The planned future corridors are not
// edges, and a missing edge is not replaced by a new tunnel through nearby rock.
// On a 128x128 mine the far end of an excavated corridor can lie beyond the server's 4-chunk view horizon
// (live 2026-11-25 05:42 JST: shaft x=9797 to upper:main:81 x=9702, 95 blocks away -> MINE_ROUTE_UNKNOWN).
// When the target (or a frontier along the corridor) is unreceived, advance strictly along already-received
// corridor floors toward it so the server streams the intervening chunks, then finish the walk.
// A walk cut short by a server correction or a stalled input timer is walked again from where the Bot stands, up to
// twice: returned at once, the mine step went back up to the shaft and down again for a quarter of an hour (live
// 2026-11-29 04:47-05:03 JST, 「WALK_SHORT:Server correction replayed through sent input」 between landing and store).
const transientWalk = out => /Server correction|input timer stalled|MINE_POSITION_UNCONFIRMED/.test(`${out?.code ?? ''} ${out?.detail ?? ''} ${out?.result?.detail ?? ''}`)

async function walkLayer (ctx, branch, layer, target) {
  const columnKey = p => `${Math.floor(p.x)},${Math.floor(p.z)}`
  // Which of the walk's ends it was is said once for each (the answer alone named neither the target nor the reason, and
  // the Bot stood at a corridor's end under it for 23 minutes: live 2026-12-01 20:21-20:44 JST, (15218, 31.5, 11642)).
  const unknown = (why = '?') => {
    const feet = ctx.getFeet?.(), at = p => p ? [p.x, p.y, p.z].map(v => Number(v).toFixed(1)).join(',') : '?'
    const said = `${why}:${at(target)}:${feet ? Math.floor(feet.x) + ',' + Math.floor(feet.z) : '?'}`
    if (ctx.shared && ctx.shared.mineRouteSaid !== said) { ctx.shared.mineRouteSaid = said; ctx.log?.(`採掘場: 坑道の道順が決まりません（${why}・行先 ${at(target)}・足元 ${at(feet)}・層 ${layer}）`) }
    return blocked('MINE_ROUTE_UNKNOWN', '採掘場の通路と帰路を再確認します。')
  }
  const routeBlocked = why => { unknown(why); return blocked('MINE_ROUTE_BLOCKED', '確認済み坑道だけでは目的の枝へ届きません。', 'position_changed') }
  const finish = columnKey(target)
  const holeFilled = new Set()
  let retried = 0, dug = 0
  for (let hop = 0; hop < 8; hop++) {
    if (!live(ctx)) return stopped()
    if (feetAt(ctx, target)) return walkCell(ctx, branch, target, 'mine_route')
    // A correction may return the body to the rungs after reachLayer.
    // Dismount before looking for a route. Never count a missing origin
    // in the ladder column as a failure of the branch being approached.
    if (onShaft(branch.plan, ctx.getFeet()) && branch.shaft?.landings?.[layer]) {
      const landing = branch.plan.shaft.landings.find(row => row.layer === layer)
      if (!landing) return blocked('MINE_LANDING_UNKNOWN', '採掘層の踊り場を照合します。')
      const moved = await climbRepairing(ctx, branch, layer, landing.stand)
      if (!received(moved)) return moved
      if (onShaft(branch.plan, ctx.getFeet())) return blocked('MINE_POSITION_UNCONFIRMED', 'はしごから踊り場への移動を確認します。', 'position_changed')
      if (feetAt(ctx, target)) return moved
    }
    const nodes = layerStands(ctx, branch.plan, layer)
    const feet = ctx.getFeet()
    if (!feet) return unknown('no feet')
    const targetUnreceived = !nodes.has(finish) && !columnKnown(ctx, branch.plan, layer, target)
    // A corridor cell whose floor was dug out (a vein or ore under it taken, nothing put back) is a hole one block deep:
    // the walk goes to the corridor beside it and the floor is filled, then the walk goes on. The Bot stood at the shaft
    // foot for 18 minutes, 「target received but not a stand」, the next step's approach (15313,-55,11488) on air with
    // its floor block mined and cobbled deepslate one lower (live 2026-12-05 22:17-22:37 JST, lower layer y -55).
    const hole = !nodes.has(finish) && !targetUnreceived ? floorHole(ctx, branch.plan, layer, target) : null
    const side = hole && !holeFilled.has(finish) ? [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => `${hole.x + dx},${hole.z + dz}`).find(id => nodes.has(id)) : null
    // A target column whose floor is received solid and whose body holds a block (a backfill or an ore left in the
    // corridor) is dug through below, beside a reached stand: answered 「target received but not a stand」 the Bot stood
    // one cell short of it at (15325, 15.5, 11530) for nine minutes, the head cell (15325, 17, 11528) solid
    // (live 2026-12-08 14:01-14:10 JST, upper layer).
    if (!nodes.has(finish) && !targetUnreceived && !side && !targetDiggable(ctx, branch, layer, target)) return unknown('target received but not a stand')
    const goal = side ?? finish
    let start = columnKey(feet)
    if (!nodes.has(start)) {
      // After a ladder dismount the received position can be supported at the
      // rim of an adjacent slab, before the body centre is in its column.
      const x = Math.floor(feet.x), z = Math.floor(feet.z)
      const adjacent = [...nodes.values()].filter(p =>
        Math.abs(Math.floor(p.x) - x) + Math.abs(Math.floor(p.z) - z) === 1 &&
        Math.abs(p.y - feet.y) <= 0.12 && Math.hypot(p.x - feet.x, p.z - feet.z) <= 1
      ).sort((a, b) => Math.hypot(a.x - feet.x, a.z - feet.z) - Math.hypot(b.x - feet.x, b.z - feet.z))
      if (!adjacent.length) return unknown('feet not on a corridor stand, none beside')
      const landed = await walkCell(ctx, branch, adjacent[0], 'mine_route_start')
      if (!received(landed)) return landed
      start = columnKey(ctx.getFeet())
      if (!nodes.has(start)) return unknown('still off the corridor after the side step')
    }
    const queue = [start], parents = new Map([[start, null]])
    for (let i = 0; i < queue.length && !parents.has(goal); i++) {
      const from = nodes.get(queue[i]), x = Math.floor(from.x), z = Math.floor(from.z)
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const id = `${x + dx},${z + dz}`, next = nodes.get(id)
        if (next && Math.abs(next.y - from.y) <= 0.5 && !parents.has(id)) { parents.set(id, queue[i]); queue.push(id) }
      }
    }
    if (side && (parents.has(side) || side === start)) {
      const walked = side === start ? { ...results.completed('MINE_ROUTE_CONFIRMED'), serverConfirmed: true } : await walkPath(ctx, branch, nodes, parents, start, side)
      if (!received(walked)) { if (!transientWalk(walked) || ++retried > 2) return walked; continue }
      holeFilled.add(finish)
      ctx.log?.(`採掘場: 坑道の床 (${hole.x}, ${hole.y}, ${hole.z}) が掘られて穴になっているため、ブロックで埋めてから進みます`)
      const filled = await fillCell(ctx, branch, hole, 'corridor_floor')
      if (!received(filled)) return filled
      continue
    }
    if (parents.has(finish)) {
      const walked = await walkPath(ctx, branch, nodes, parents, start, finish)
      if (received(walked) || !transientWalk(walked) || ++retried > 2) return walked
      continue
    }
    // A hole across the corridor between the Bot and the target: its floor is filled from the reached side, then the
    // walk goes on. The Bot stood on the far side of a pocket left open for 12 minutes, every way back cut, nothing
    // said (live 2026-12-05 23:55-00:07 JST, (15307,-55,11525), the pocket at (15307,-57,11518)).
    const corridor = corridorColumns(branch.plan, layer)
    let gap = null
    for (const id of parents.keys()) {
      const p = nodes.get(id), x = Math.floor(p.x), z = Math.floor(p.z)
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const col = `${x + dx},${z + dz}`
        if (nodes.has(col) || !corridor.has(col) || holeFilled.has(col)) continue
        const cell = floorHole(ctx, branch.plan, layer, { x: x + dx, z: z + dz })
        const d = cell && Math.hypot(cell.x + 0.5 - target.x, cell.z + 0.5 - target.z)
        if (cell && (!gap || d < gap.d)) gap = { from: id, cell, col, d }
      }
    }
    if (gap) {
      const walked = gap.from === start ? { ...results.completed('MINE_ROUTE_CONFIRMED'), serverConfirmed: true } : await walkPath(ctx, branch, nodes, parents, start, gap.from)
      if (!received(walked)) { if (!transientWalk(walked) || ++retried > 2) return walked; continue }
      holeFilled.add(gap.col)
      ctx.log?.(`採掘場: 坑道の床 (${gap.cell.x}, ${gap.cell.y}, ${gap.cell.z}) が掘られて穴になっているため、ブロックで埋めてから進みます`)
      const filled = await fillCell(ctx, branch, gap.cell, 'corridor_floor')
      if (!received(filled)) return filled
      continue
    }
    // A planned column filled between the reached stands and a corridor beyond them is dug through: a section closed
    // from inside walled the Bot in a one-cell hole, cobblestone on both sides, the corridor two blocks away (live
    // 2026-12-06 07:01-08:05 JST, (15334,15.5,11505)). Only cells received solid and dry, at most DIG_THROUGH per walk.
    if (dug < DIG_THROUGH) {
      const through = digThroughColumn(ctx, branch.plan, layer, nodes, parents, target, finish)
      if (through) {
        // A reachable cell in the route graph is not the current stand.
        // Approach intermediate obstructions as well as the final one,
        // then recheck the floor, body and dry neighbours at arrival.
        if (through.from !== start) {
          const walked = await walkPath(ctx, branch, nodes, parents, start, through.from)
          if (!received(walked)) { if (!transientWalk(walked) || ++retried > 2) return walked; continue }
          continue
        }
        dug++
        ctx.log?.(`採掘場: 坑道 (${through.x}, ${through.z}) がふさがれていて戻れないため、掘って通ります`)
        for (const cell of through.cells) {
          if (!solid(at(ctx, cell))) continue
          const opened = await digCell(ctx, branch, cell, 'mine_route_through')
          if (!received(opened)) return opened
        }
        continue
      }
    }
    const canStreamFrontier = targetUnreceived || [...parents.keys()].some(id => {
      const p = nodes.get(id), x = Math.floor(p.x), z = Math.floor(p.z)
      return [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => !columnKnown(ctx, branch.plan, layer, { x: x + dx, z: z + dz }))
    })
    if (!canStreamFrontier) return routeBlocked('no received corridor reaches the target')
    const startNode = nodes.get(start)
    const startDist = Math.hypot(startNode.x - target.x, startNode.z - target.z)
    let best = null, bestDist = startDist - 0.5
    for (const id of parents.keys()) {
      if (id === start) continue
      const p = nodes.get(id), d = Math.hypot(p.x - target.x, p.z - target.z)
      if (d < bestDist) { bestDist = d; best = id }
    }
    if (!best) return targetUnreceived ? unknown('target unreceived, no nearer received stand') : routeBlocked('no nearer received stand')
    const stepped = await walkPath(ctx, branch, nodes, parents, start, best)
    if (!received(stepped) && (!transientWalk(stepped) || ++retried > 2)) return stepped
  }
  return unknown('eight hops without arriving')
}

function climbLevel (ctx, shaft, p) {
  const x = Math.floor(p.x), z = Math.floor(p.z)
  if (x === shaft.ladder.x && z === shaft.ladder.z) return Math.floor(p.y + 1e-5)
  const ceilY = Math.ceil(p.y - 1e-5), halfStep = ceilY - p.y
  if (halfStep > 0.001 && halfStep <= 0.55 && solid(at(ctx, { x: shaft.ladder.x, y: ceilY - 1, z: shaft.ladder.z }))) return ceilY
  return p.y
}

function climbRungRange (ctx, shaft, from, to) {
  const a = climbLevel(ctx, shaft, from), b = climbLevel(ctx, shaft, to)
  return { minY: Math.floor(Math.min(a, b) + 1e-5), maxY: Math.ceil(Math.max(a, b) - 1e-5) }
}

// Repair missing rungs along the actual climb range [minY, maxY] between the Bot's current feet and `to`.
// Climbing up from a lower shaft foot whose bottom rungs are air (live 2026-12-06 09:47-12:37 JST at (15359,-55,11501),
// rungs ending at Y-53, heading to upper Y15.5) cannot be mended by ensureShaft(upper), which only checks upper.y..topY.
async function repairLadderRoute (ctx, branch, to, layer = null) {
  const feet = ctx.getFeet(), shaft = branch.plan.shaft
  if (!feet) return blocked('MINE_POSITION_UNKNOWN', '現在位置を確認します。')
  const { minY, maxY } = climbRungRange(ctx, shaft, feet, to)
  const repairMaxY = Math.min(shaft.topY, maxY)
  let missingFrom = null
  for (let y = minY; y <= repairMaxY; y++) {
    if (!rungInstalled(ctx, shaft, y)) { missingFrom = y; break }
  }
  if (missingFrom != null && feet.y <= missingFrom + 0.6) {
    const laddered = await installRungsUpward(ctx, branch, missingFrom, repairMaxY)
    if (!received(laddered)) return laddered
    const inColumn = Math.floor(feet.x) === shaft.ladder.x && Math.floor(feet.z) === shaft.ladder.z
    const floorY = Math.floor(feet.y + 0.001)
    if (inColumn && branch.shaft && Object.isExtensible(branch.shaft) && !Object.isFrozen(branch.shaft) && floorY < (branch.shaft.depth ?? shaft.topY)) branch.shaft.depth = floorY
    return laddered
  }
  if (layer && Object.isExtensible(branch)) return require('./mine-shaft').ensureShaft(ctx, branch, layer)
  return null
}

async function reachLayer(ctx,branch,layer){
  const plan=branch.plan,target=plan.shaft.landings.find(p=>p.layer===layer)
  if(!target || !branch.shaft?.landings?.[layer])return blocked('MINE_LANDING_UNKNOWN','採掘層の踊り場を先に施工します。')
  const feet=ctx.getFeet()
  // A reconnect can put the player on the rung within a few centimetres
  // of a landing's Y. Only a corridor stand can begin a corridor walk.
  const current=!onShaft(plan,feet) && insideMine(ctx,branch) && plan.layers.find(p=>branch.shaft?.landings?.[p.id] && (Math.abs(feet.y-(p.y-0.5))<0.15 || Math.abs(feet.y-p.y)<0.15))
  if(current?.id===layer)return walkCell(ctx,branch,feet,'mine_layer_position')
  if(current){const landing=plan.shaft.landings.find(p=>p.layer===current.id),walked=await walkLayer(ctx,branch,current.id,landing.stand);if(!received(walked))return walked}
  else if(insideMine(ctx,branch)){
    // An interrupted shaft slice is a supported ladder work point, not a
    // surface path. The ladder port rechecks its received rung and floor.
    if(!plan.shaft.columns.some(p=>p.x===Math.floor(feet.x) && p.z===Math.floor(feet.z)))return blocked('MINE_ROUTE_UNKNOWN','縦坑の作業足場と採掘層への帰路を確認します。')
    return climbRepairing(ctx,branch,layer,target.stand)
  }
  else {
    const entered=await enterMine(ctx,branch)
    if(!received(entered))return entered
    const stand=topStand(plan),low=lowLadderEntry(ctx,plan.shaft),f=ctx.getFeet()
    const atLow=low && f && Math.floor(f.x)===low.x && Math.floor(f.z)===low.z && Math.abs(f.y-low.y)<0.6
    if (!atLow && !feetAt(ctx, stand)) {
      const before = scope(ctx)
      const floored = await repairTopFloor(ctx, branch, { fromEntry: true })
      if (!live(ctx, before)) return stopped()
      if (floored && !received(floored)) return floored
      const out = await walkCell(ctx, branch, stand, 'mine_entry')
      if (!received(out)) return out
    }
    // At the top, before the way down: the third cell over the way out (mine-top-headroom.js).
    const roomed=await clearTopHeadroom(ctx,branch,stand)
    if(roomed)return roomed
    // From the top, a ladder broken in the middle (a rung received as air) refuses the climb with no end; the shaft
    // work re-places missing rungs (or asks for ladders), then the climb is tried again (live 2026-11-29 12:52-14:03 JST,
    // the rung at Y65 gone: every supply and stock visit stopped at the entrance with LADDER_CONTINUITY_UNCONFIRMED).
    return climbRepairing(ctx,branch,layer,target.stand)
  }
  return climbRepairing(ctx,branch,layer,target.stand)
}

// A ladder broken in the middle or missing at the foot (a rung received as air) refuses the climb with no end,
// whether heading down from the top or climbing up from a lower shaft foot: repair the missing rungs on the actual
// climb range (or ask for ladders), then try the climb again.
async function climbRepairing(ctx,branch,layer,to){
  const down=await climb(ctx,branch,to)
  if(received(down) || !/CONTINUITY|TARGET_UNSUPPORTED/.test(`${down?.code??''}`))return down
  const fixed=await repairLadderRoute(ctx,branch,to,layer)
  if(!fixed)return down
  const said=`${down?.code}>${fixed?.code}@${Math.floor(Date.now()/300000)}`
  if(ctx.shared && ctx.shared.mineClimbRepairSaid!==said){ctx.shared.mineClimbRepairSaid=said;ctx.log?.(`採掘場: 縦坑のはしご補修 ${said}（${String(fixed?.detail??'').slice(0,80)}）${JSON.stringify({retry:fixed?.retry,intent:branch.intent,pending:branch.pendingAction,evidence:fixed?.evidence}).slice(0,700)}`)}
  if(fixed?.code==='MINE_LADDER_SUPPLY')wantLadders(branch,p=>at(ctx,p))
  if(!received(fixed))return fixed
  return climb(ctx,branch,to)
}

// The top landing's floor dug away (the way out by steps from the rung took it): every climb out answered
// LADDER_TARGET_UNSUPPORTED at the shaft's foot (live 2026-12-07 10:40-10:45 JST, (15319, 100, 11382) stone → air).
// From the rung one below the top, beside that floor cell, the floor is put back first. Null when it is there.
async function repairTopFloor(ctx,branch,{fromEntry=false}={}){
  const shaft=branch.plan.shaft,top=topStand(branch.plan)
  const topFloor={x:Math.floor(top.x),y:Math.round(top.y)-1,z:Math.floor(top.z)}
  if (!shaft.ladder || typeof ctx.getBlock !== 'function') return null
  const floor = at(ctx, topFloor)
  if (fromEntry && floor?.known !== true) return observe(ctx, [topFloor], '縦坑の乗り場の床を受信します。')
  if (!air(floor)) return null
  if (fromEntry) {
    // The mount walk itself needs this landing. Repair from the confirmed approach
    // instead of asking climb() to walk onto the missing floor first.
    const entry = shaft.approach, feet = ctx.getFeet()
    if (!entry || !feet || !feetAt(ctx, entry) ||
        Math.hypot(feet.x - top.x, feet.y + 1.62 - topFloor.y, feet.z - top.z) > 4.5 ||
        !solid(at(ctx, { x: Math.floor(entry.x), y: entry.y - 1, z: Math.floor(entry.z) })) ||
        !shaft.ladder.support || !rungInstalled(ctx, shaft, topFloor.y) || !solid(at(ctx, { ...topFloor, y: topFloor.y - 1 })) ||
        !open(at(ctx, { ...topFloor, y: topFloor.y + 1 })) || !open(at(ctx, { ...topFloor, y: topFloor.y + 2 }))) {
      return blocked('MINE_ENTRY_UNREACHABLE', '縦坑の乗り場の床と頭上、はしごを再確認します。')
    }
    return fillCell(ctx, branch, topFloor, 'shaft_top_floor')
  }
  if (!solid(at(ctx, { ...topFloor, y: topFloor.y - 1 })) || at(ctx, { x: shaft.ladder.x, y: topFloor.y, z: shaft.ladder.z })?.name !== 'minecraft:ladder') return null
  // Placed from the top rung, where a climb up the ladder stops on its own: the floor is beside and under the body
  // there. A stop one rung lower was never held: the body slid on down the shaft to its foot, LADDER_NO_PROGRESS and
  // the climb again, the floor never placed (live 2026-12-07 11:28-11:31 JST, held at 100.83, asked for Y100).
  const feet=ctx.getFeet?.()
  const high=feet && Math.floor(feet.x)===shaft.ladder.x && Math.floor(feet.z)===shaft.ladder.z && feet.y>=shaft.topY-1.5 && feet.y<shaft.topY+1
  if(!high){
    const up=await climb(ctx,branch,{x:shaft.ladder.x+0.5,y:shaft.topY,z:shaft.ladder.z+0.5},{midLadderStop:true})
    if(!received(up))return up
  }
  return fillCell(ctx,branch,topFloor,'shaft_top_floor')
}

// Clinging to the shaft's ladder at its top, which insideMine counts as outside: a surface job's walk starts from no
// floor. Live 2026-12-07 11:06-11:16 JST: feet (15318.7, 100.8, 11382.5) on the top rung, the top landing's floor gone,
// 「golden_boots を準備しています（かまど: サーバーから設置・使用の完了を確認できませんでした。）」 for ten minutes.
function onTopRung(ctx,branch){
  const feet=ctx.getFeet?.(),shaft=branch?.plan?.shaft
  if(!feet || !shaft?.ladder || !Number.isFinite(shaft.topY))return false
  if(Math.floor(feet.x)!==shaft.ladder.x || Math.floor(feet.z)!==shaft.ladder.z || feet.y<shaft.topY-2 || feet.y>=shaft.topY+1)return false
  return at(ctx,{x:shaft.ladder.x,y:Math.floor(feet.y+1e-7),z:shaft.ladder.z})?.name==='minecraft:ladder'
}

async function leaveTopRung(ctx,branch){
  if(!onTopRung(ctx,branch))return null
  // Held on the top rung under a block over the way out (the server's sneaking body went up to it): the third cell is
  // dug from the rung before the climb is asked again (mine-top-headroom.js).
  const roomed=await clearTopHeadroom(ctx,branch,topStand(branch.plan))
  if(roomed)return roomed
  // The top rung itself gone with its wall (ladder up to Y100 of topY 101): no rung can be put back without a stand
  // for the wall (MINE_FINISH_STAND_UNAVAILABLE), and the climb onto the landing is refused LADDER_CONTINUITY_UNCONFIRMED
  // (live 2026-12-07 16:08-17:02 JST, site afb64709, (15318.7, 100.8, 11382.5)). Off sideways onto a stand level with
  // the highest rung, as from a worn shaft top (lowLadderEntry); the surface walk goes on from there.
  const shaft=branch.plan.shaft,y=Math.floor(ctx.getFeet().y+1e-7)
  if(!/ladder$/.test(at(ctx,{x:shaft.ladder.x,y:shaft.topY,z:shaft.ladder.z})?.name??'') && y<shaft.topY){
    const side=[[0,1],[1,0],[-1,0],[0,-1]].map(([dx,dz])=>({x:shaft.ladder.x+dx,y,z:shaft.ladder.z+dz}))
      .find(c=>solid(at(ctx,{...c,y:y-1})) && open(at(ctx,c)) && open(at(ctx,{...c,y:y+1})))
    if(side){
      const out=await climb(ctx,branch,{x:side.x+0.5,y:side.y,z:side.z+0.5})
      return received(out)?{...results.completed('MINE_OUTSIDE'),serverConfirmed:true}:out
    }
  }
  const floored=await repairTopFloor(ctx,branch)
  if(floored && !received(floored))return floored
  // The top rung itself gone (ladder up to Y100 of topY 101, its wall at Y101 air too): the climb onto the landing
  // was refused LADDER_CONTINUITY_UNCONFIRMED with no end (live 2026-12-07 16:32-16:42 JST, site afb64709). The
  // missing rungs are put back first, as on any climb (climbRepairing).
  return climbRepairing(ctx,branch,null,topStand(branch.plan))
}

async function leaveMine(ctx,branch){
  // Not up into the dark: from inside a mine at night the way out waits for the morning (mine-night.js).
  if(insideMine(ctx,branch)){
    const night=require('./mine-night').hold(ctx)
    if(night)return night
    ctx.activity?.('採掘場から地上へ戻るため、縦坑に向かっています。')
  }
  const feet=ctx.getFeet(),plan=branch.plan
  // A worn shaft top (ladder up to Y74 of topY 77): out over the stand beside its highest rung, which is the way in too
  // (lowLadderEntry). The climb to the saved top found no rungs and the Bot hung on the top rung (live 2026-12-07
  // 14:37-14:41 JST, (15360.5, 74.6, 11501.5) with raw_gold taken from the old mine).
  const low=feet && lowLadderEntry(ctx,plan.shaft)
  if(low){
    const atLow=Math.floor(feet.x)===low.x && Math.floor(feet.z)===low.z && Math.abs(feet.y-low.y)<0.6
    if(atLow)return {...results.completed('MINE_OUTSIDE'),serverConfirmed:true}
    const onTop=Math.floor(feet.x)===plan.shaft.ladder.x && Math.floor(feet.z)===plan.shaft.ladder.z && feet.y>=low.y-1.5 && feet.y<low.y+1.2
    if(onTop){
      for(const cell of low.dig??[]){
        if(!solid(at(ctx,cell)))continue
        const dug=await digCell(ctx,branch,cell,'shaft_head')
        if(!received(dug))return dug
      }
      const out=await climb(ctx,branch,{x:low.x+0.5,y:low.y,z:low.z+0.5})
      if(!received(out))return out
      return {...results.completed('MINE_OUTSIDE'),serverConfirmed:true}
    }
    if(insideMine(ctx,branch) && Math.abs(feet.x-(plan.shaft.ladder.x+0.5))<=1.6 && Math.abs(feet.z-(plan.shaft.ladder.z+0.5))<=1.6 && feet.y<low.y-1.5){
      const up=await climbRepairing(ctx,branch,null,{x:plan.shaft.ladder.x+0.5,y:low.y,z:plan.shaft.ladder.z+0.5})
      if(!received(up))return up
      return results.partial('MINE_LOW_TOP_CLIMBED',{detail:'縦坑のはしごの上端から出ます。'})
    }
  }
  // On the ground in a shaft column just under its top (a filled column cell beside a lost top rung), not on the
  // ladder: the climb asked for the lost rung with no stand to put it from, and the build walk read the column's floor
  // as unknown (shaftHiddenBlock), so nothing moved (live 2026-12-07 17:05-17:15 JST, (15318.5, 100, 11383.5), the
  // entrance's approach one step up and one south). Out by a plain walk to the approach.
  const feetY=feet?Math.floor(feet.y+1e-7):null
  if(feet && !(Math.floor(feet.x)===plan.shaft.ladder.x && Math.floor(feet.z)===plan.shaft.ladder.z) && feet.y>=plan.shaft.topY-1.5 && feet.y<plan.shaft.topY-0.2 && plan.shaft.approach &&
    plan.shaft.columns.some(p=>p.x===Math.floor(feet.x) && p.z===Math.floor(feet.z)) && solid(at(ctx,{x:Math.floor(feet.x),y:feetY-1,z:Math.floor(feet.z)}))){
    const out=await walkCell(ctx,branch,entryStand(ctx,plan),'mine_exit')
    return received(out)?{...results.completed('MINE_OUTSIDE'),serverConfirmed:true}:out
  }
  if(!insideMine(ctx,branch)){
    const atShaftTop=branch.shaft && feet && Math.abs(feet.y-plan.shaft.topY)<=0.6 &&
      plan.shaft.columns.some(p=>p.x===Math.floor(feet.x) && p.z===Math.floor(feet.z))
    // A final ladder correction may report surface height while the body is
    // still in the opening. Verify the supported exit waypoint in that case.
    return atShaftTop ? walkCell(ctx,branch,entryStand(ctx,plan),'mine_exit') : {...results.completed('MINE_OUTSIDE'),serverConfirmed:true}
  }
  const inLadderColumn=onShaft(plan,feet)
  const current=!inLadderColumn && plan.layers.find(p=>branch.shaft?.landings?.[p.id] && (Math.abs(feet.y-(p.y-0.5))<0.15 || Math.abs(feet.y-p.y)<0.15))
  if(current){const landing=plan.shaft.landings.find(p=>p.layer===current.id),out=await walkLayer(ctx,branch,current.id,landing.stand);if(!received(out))return out}
  else if(feet.y>=plan.shaft.topY-0.2)return {...results.completed('MINE_OUTSIDE'),serverConfirmed:true}
  // If exiting mid-descent or with missing rungs anywhere along the climb out (including bottom rungs at the shaft
  // foot), repair missing rungs upward from the lowest missing rung on the climb range before climbing to the surface.
  const nowFeet=ctx.getFeet(), shaft=plan.shaft, top=topStand(plan)
  const besideColumn=nowFeet && Math.abs(nowFeet.x-(shaft.ladder.x+0.5))<=1.6 && Math.abs(nowFeet.z-(shaft.ladder.z+0.5))<=1.6
  if(besideColumn){
    const repaired=await repairLadderRoute(ctx,branch,top)
    if(repaired && !received(repaired))return repaired
  }
  const floored=await repairTopFloor(ctx,branch)
  if(floored && !received(floored))return floored
  const out=await climbRepairing(ctx,branch,null,top)
  if(!received(out))return out
  // Out on the landing: the third cell over the way out, for the next climb (mine-top-headroom.js).
  const roomed=await clearTopHeadroom(ctx,branch,top)
  if(roomed)return roomed
  return walkCell(ctx,branch,entryStand(ctx,plan),'mine_exit')
}

module.exports={layerStands,walkLayer,reachLayer,leaveMine,leaveTopRung,enterMine,shaftHiddenBlock}
