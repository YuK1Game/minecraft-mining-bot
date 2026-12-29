'use strict'

// Player mode: to a place no walk leads to, by a route that digs and stacks
// (movement/build-route.js plans it over received terrain; this carries it
// out). User 2026-11-18: 「移動場所ルートが見つからないときは、『ブロックを積み上げて
// 移動できるか』『掘って移動できるか』も計算してください。永遠にルート探す仕様は
// 辞めてください。」
// - Each step is the ordinary thing: a walk, the ordinary mining of the
//   blocks in the way, the pillar descent of the own block under the feet,
//   one pillar step up. A step counts by received data only (received air, the
//   feet at the cell, the received block and one block less).
// - A block the mining check refuses, or a step that did not get the Bot to
//   its cell, is left out of the next plan. The plan is made again from where
//   the Bot stands, at most ROUNDS times; then the answer is the reason.
// - No plan: the answer is NO_BUILD_ROUTE (or the search limit) at once.
// ports: the scaffold's hands (player-scaffold-ports.js): feet, block, walk,
// canMine, mine, canDig, dig, pick, descend, pillar, bridge, fill, reason, footing.
const { planBuildRouteAsync, keyOf, SAFE_FALL, MAX_FALL } = require('../movement/build-route')
const { createHouseProtection } = require('../safety/house-protection')
const { centreOnColumn } = require('./pillar-centre')
const { snowStance, deepSnow, clearableLayer } = require('../movement/snow-stance')
const { createMemo, failureRecord, sameFailure, transientFailure } = require('./build-walk-memo')

const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const LAVA = /^(?:minecraft:)?(?:flowing_)?lava$/
const LAVA_SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const LAVA_DIAGONALS = [[1, 1], [1, -1], [-1, 1], [-1, -1]]
const isLavaCell = (block, x, y, z) => {
  const b = block(x, y, z)
  return b?.known === true && (LAVA.test(b.name ?? '') || (Array.isArray(b.extra) && b.extra.some(l => LAVA.test(l?.name ?? ''))))
}
const lavaBodyOrFloorCell = (block, p) => !p || isLavaCell(block, p.x, p.y - 1, p.z) || isLavaCell(block, p.x, p.y, p.z) || isLavaCell(block, p.x, p.y + 1, p.z)
const lavaSafeCell = (block, p) => {
  if (!p) return false
  if (isLavaCell(block, p.x, p.y - 2, p.z) || lavaBodyOrFloorCell(block, p)) return false
  for (const dy of [-1, 0, 1]) {
    for (const [dx, dz] of LAVA_SIDES) if (isLavaCell(block, p.x + dx, p.y + dy, p.z + dz)) return false
  }
  for (const dy of [0, 1]) {
    for (const [dx, dz] of LAVA_DIAGONALS) if (isLavaCell(block, p.x + dx, p.y + dy, p.z + dz)) return false
  }
  return true
}
const ROUNDS = 6
// A jump down a ledge deeper than three costs one health a block: only what leaves KEEP_HEALTH (build-route.js `maxFall`).
const KEEP_HEALTH = 10
const fallFor = health => Number.isFinite(health) ? Math.min(MAX_FALL, Math.max(SAFE_FALL, SAFE_FALL + Math.floor(health - KEEP_HEALTH))) : SAFE_FALL
const RUN = 4 // short plain-walk fallback
const LONG_RUN = 12 // longer continuous walk within navigation's 16-block search box
// What one walk learned (a block the mining check refused, a step that did not carry the Bot) is kept for the next
// walks: every caller starts a new walk, and each new walk planned the same route through the same refused block
// (live 2026-11-19 16:14-16:16 JST: fifteen plans a minute, 39 times stopped at the same unseen face of (-4913,63,-4990)).
const sharedMemo = createMemo()

// `done(cell)` says whether a cell of the plan is the place to arrive at: the search asks it of every cell it reaches.
// A `done` that takes no cell (「am I there now?」, read from the Bot's own feet) is false for every cell of a plan, so
// the search ran to its limit and no way was ever found: both of the Waterguard's walks out of a pit asked that way,
// and the Bot stood in the pocket its cobblestone gathering left, ten below the plot, for half an hour (live
// 2026-11-30 01:01-01:35 JST: 「掘る・積む道もありません（BUILD_ROUTE_SEARCH_LIMIT）」 93 times; the same search over the
// received blocks with a cell to arrive at took 266 cells). Such a `done` is read as 「at the target's cell」 for the
// plan, and as itself for where the Bot stands.
const cellOf = at => at && [at.x, at.y, at.z].every(Number.isFinite) ? { x: Math.floor(at.x), y: Math.floor(at.y + 0.001), z: Math.floor(at.z) } : null
function arrival (done, target) {
  const goal = cellOf(target)
  if (typeof done === 'function' && done.length > 0) return done
  if (!goal) return done
  return at => (at && at.x === goal.x && at.y === goal.y && at.z === goal.z) || (typeof done === 'function' && done() === true)
}

const AIRBORNE_WAITS = 20
async function buildWalk ({ ports, target, done: asked, log = () => {}, aborted = () => false, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), rounds = ROUNDS, plan = planBuildRouteAsync, limits = {}, memo = null }) {
  const { feet, block, walk } = ports
  const done = arrival(asked, target)
  const cell = () => { const at = feet(); return at && [at.x, at.y, at.z].every(Number.isFinite) ? { x: Math.floor(at.x), y: Math.floor(at.y + 0.001), z: Math.floor(at.z) } : null }
  const centre = at => ({ x: at.x + 0.5, y: at.y, z: at.z + 0.5 })
  const there = at => { const now = cell(); return !!now && now.x === at.x && now.y === at.y && now.z === at.z }
  const isAir = at => { const found = block(at.x, at.y, at.z); return found?.known === true && !deepSnow(found) && (AIR.test(found.name ?? '') || found.boundingBox !== 'block') }
  // In the air: the feet off the half-block grid, or nothing solid under them.
  const airborne = () => {
    const at = feet()
    if (!at || ![at.x, at.y, at.z].every(Number.isFinite)) return false
    if (snowStance(block, at.y, at.x, at.z) != null) return false
    if (Math.abs(at.y * 2 - Math.round(at.y * 2)) > 0.02) return true
    const under = block(Math.floor(at.x), Math.ceil(at.y - 0.01) - 1, Math.floor(at.z))
    return under?.known === true && under.boundingBox !== 'block'
  }
  const valid = record => sameFailure(ports, record)
  const refused = new Set(memo?.live('refused', valid)), barred = new Set(memo?.live('barred', valid))
  const remember = (kind, key, points, reason) => {
    if (!memo || aborted() || transientFailure(reason)) return
    const record = failureRecord(ports, points, kind, reason)
    if (record) memo.note(kind, key, record)
  }
  const refuse = (at, reason) => { const key = keyOf(at.x, at.y, at.z); refused.add(key); remember('refused', key, [at], reason) }
  const bar = (a, b, reason) => { const key = `${keyOf(a.x, a.y, a.z)}>${keyOf(b.x, b.y, b.z)}`; barred.add(key); remember('barred', key, [a, b], reason) }
  const say = text => log(`プレイヤーモード: ${text}`)
  let moved = 0, mined = 0, stacked = 0, bridged = 0, why = null
  let sideSteps = limits.sideSteps === true && typeof ports.placeStep === 'function'

  // The blocks in the way of one step: mined by the ordinary mining, by hand where no pickaxe may be used.
  async function clear (cells) {
    for (const position of cells) {
      const at = { ...position, travelStep: true }
      if (aborted()) return false
      if (isAir(at)) continue
      const seen = block(at.x, at.y, at.z)
      const cut = seen?.known && seen.name === 'minecraft:snow' && Number.isSafeInteger(seen.runtimeId)
        ? { ...at, accessPreparation: 'travel_snow', expectedName: seen.name, expectedRuntimeId: seen.runtimeId } : at
      let tool = ports.canMine(cut)
      const here = cell()
      if (!tool && here && at.y === here.y - 1 && Math.abs(here.x - at.x) + Math.abs(here.z - at.z) === 1 &&
          seen?.known === true && seen.boundingBox === 'block' && seen.natural !== false && !seen.extra?.length &&
          !seen.protected && !seen.protectionSource && Number.isSafeInteger(seen.runtimeId)) {
        const over = { x: at.x, y: at.y + 1, z: at.z, travelStep: true }
        const cover = block(over.x, over.y, over.z)
        if (clearableLayer(cover) && cover.properties.height === 0 && !aborted() && ports.canMine(over)) {
          const name = seen.name, id = seen.runtimeId
          const ok = await ports.mine(over)
          const top = block(over.x, over.y, over.z), below = block(at.x, at.y, at.z)
          if (!ok || aborted() || top?.known !== true || top.extra?.length || !AIR.test(top.name) ||
              below?.known !== true || below.name !== name || below.runtimeId !== id || below.protected ||
              below.protectionSource || below.natural === false || below.extra?.length) {
            why = 'SNOW_CLEARANCE_CHANGED'
            return false
          }
          mined++
          tool = ports.canMine(cut)
        }
      }
      tool ||= cut === at && await ports.pick?.(at) && ports.canMine(at)
      if (aborted()) return false
      if (!tool && (cut !== at || !ports.canDig?.(at))) { why = ports.reason?.(cut) ?? 'CANNOT_MINE'; refuse(at, why); return false }
      if (!await (tool ? ports.mine(cut) : ports.dig(at))) { why = ports.why?.() ?? 'MINE_FAILED'; refuse(at, why); return false }
      mined++
    }
    return true
  }

  for (let round = 0; round < rounds && !aborted(); round++) {
    // On the rim of a block the own cell has no floor and no route starts from it: onto a full stand first (ledge-footing.js).
    // Leaves over the Bot's own feet are cut before a plan is made from that cell (player-scaffold-ports.js `freeBody`).
    // A plan starts from where the Bot stands, not from where a jump that placed nothing has it for a moment. After a
    // pillar step whose block was refused the next plan was made mid-air, one cell up: it asked for the next pillar
    // step from a place with nothing under it, and the walk spent its six plans on that (ASCENT_SUPPORT_UNCONFIRMED and
    // ASCENT_POSITION_UNCONFIRMED after every ASCENT_PLACEMENT_UNCONFIRMED: live 2026-12-01 07:52 JST, on the base's floor).
    for (let wait = 0; wait < AIRBORNE_WAITS && !aborted() && airborne(); wait++) await sleep(100)
    // Still in the air after the waits: nothing is moving the Bot (a jump that failed mid-air stops the input stream),
    // so it is let fall first; a plan from mid-air has no floor (「NO_BUILD_ROUTE・調べたマス 2」 74 times, live
    // 2026-12-02 16:49-16:53 JST).
    if (!aborted() && airborne() && typeof ports.land === 'function') { try { await ports.land() } catch {} }
    await ports.freeBody?.()
    // Held up by snow (height 1+): the snow under the body is dug first (the own cell last) and the feet come down to
    // the floor; no plan starts from a stand off the half grid (live 2026-12-12 02:11 JST, (16771, 65.125, 12742)).
    { const at = feet()
      if (at && snowStance(block, at.y, at.x, at.z) != null) {
        const y = Math.floor(at.y + 0.001), own = { x: Math.floor(at.x), y, z: Math.floor(at.z) }, under = []
        for (let x = Math.floor(at.x - 0.3); x <= Math.floor(at.x + 0.3); x++) for (let z = Math.floor(at.z - 0.3); z <= Math.floor(at.z + 0.3); z++) if ((x !== own.x || z !== own.z) && deepSnow(block(x, y, z))) under.push({ x, y, z })
        if (!await clear([...under, own])) return { ok: false, code: why ?? 'SNOW_UNDERFOOT', moved, mined, stacked }
        for (let wait = 0; wait < AIRBORNE_WAITS && !aborted() && airborne(); wait++) await sleep(100)
        if (!aborted() && airborne() && typeof ports.land === 'function') { try { await ports.land() } catch {} }
      } }
    if (await ports.footing?.(target)) {
      say('ブロックの縁に立っていたため、先に床のあるマスへ移りました')
      refused.clear()
      barred.clear()
      for (const k of memo?.live('refused', valid) ?? []) refused.add(k)
      for (const k of memo?.live('barred', valid) ?? []) barred.add(k)
    }
    if (aborted()) return { ok: false, code: 'INTERRUPTED', moved, mined, stacked }
    const start = cell()
    if (!start) return { ok: false, code: 'NO_POSITION', moved, mined, stacked }
    if (done(start)) return { ok: true, code: 'BUILD_ROUTE_DONE', moved, mined, stacked }
    const carried = ports.fill?.() ?? 0
    let route = await plan({ getBlock: block, start, target, done, blocks: carried, refused, barred, ...limits, sideSteps, cancelled: aborted })
    if (aborted()) return { ok: false, code: 'INTERRUPTED', moved, mined, stacked }
    // No way by walking, digging and stacking: once more with floor blocks placed over gaps.
    // Also off an edge two or three down (nothing carried is needed for that).
    const mayBridge = carried > 0 && typeof ports.bridge === 'function', mayDrop = typeof ports.drop === 'function'
    if (!route.ok && (mayBridge || mayDrop) && !aborted()) {
      const wider = await plan({ getBlock: block, start, target, done, blocks: carried, refused, barred, ...limits, sideSteps, allowBridge: mayBridge, allowDrop: mayDrop, maxFall: fallFor(ports.health?.()), cancelled: aborted })
      if (aborted()) return { ok: false, code: 'INTERRUPTED', moved, mined, stacked }
      if (wider.ok) route = wider; else route = { ...route, expanded: route.expanded + wider.expanded }
    }
    if (!route.ok) {
      say(`掘る・積む道もありません（${route.code}・調べたマス ${route.expanded}${why ? `・${String(why).slice(0, 60)}` : ''}）`)
      return { ok: false, code: route.code, moved, mined, stacked, expanded: route.expanded }
    }
    say(`歩ける道がないため、掘る・積む道で進みます（${route.steps.length} 歩・掘る ${route.dig} 個・自分の柱を下りる ${route.shaft} 段・積む ${route.stack} 段${route.bridge ? `・足場を置く ${route.bridge} 個` : ''}${route.hurt ? `・高い縁から飛び下りる（落下で体力 ${route.hurt} を使います）` : ''}${round ? `・${round + 1} 回目の計画` : ''}）`)
    let at = start, failed = false
    for (let i = 0; i < route.steps.length && !failed; i++) {
      if (aborted()) return { ok: false, code: 'INTERRUPTED', moved, mined, stacked }
      const step = route.steps[i]
      if (lavaBodyOrFloorCell(block, step.to) || (lavaSafeCell(block, at) && !lavaSafeCell(block, step.to))) { why = 'LAVA_ADJACENT'; bar(at, step.to, why); failed = true; continue }
      if (step.kind === 'walk' && !step.dig.length) {
        // Plain steps in a row are one continuous walk (up to LONG_RUN within navigation's search box), falling back to
        // RUN and then one step. If a walk stopped partway on a later step of the run, advance to it instead of walking back.
        const spanEnd = maxSteps => {
          let last = i
          while (last + 1 < route.steps.length && last - i < maxSteps - 1 && route.steps[last + 1].kind === 'walk' && !route.steps[last + 1].dig.length) {
            const next = route.steps[last + 1].to
            if (!lavaSafeCell(block, next)) break
            if (Math.hypot(next.x - at.x, next.z - at.z) > 12 || Math.abs(next.y - at.y) > 6) break
            last++
          }
          return last
        }
        const landedOn = (from, to) => {
          const now = cell()
          if (!now) return -1
          for (let k = to; k >= from; k--) {
            const p = route.steps[k].to
            if (now.x === p.x && now.y === p.y && now.z === p.z) return k
          }
          return -1
        }
        const longLast = spanEnd(LONG_RUN), shortLast = spanEnd(RUN)
        let advanced = -1
        for (const end of longLast > shortLast ? [longLast, shortLast] : shortLast > i ? [shortLast] : []) {
          if (await walk(centre(route.steps[end].to)) && there(route.steps[end].to)) { advanced = end; break }
          if (aborted()) return { ok: false, code: 'INTERRUPTED', moved, mined, stacked }
          const partial = landedOn(i, end)
          if (partial >= i) { advanced = partial; break }
        }
        if (advanced >= i) { moved += advanced - i + 1; at = route.steps[advanced].to; i = advanced; continue }
        if (there(step.to) || await walk(centre(step.to)) && there(step.to)) { moved++; at = step.to; continue }
        why = ports.why?.() ?? 'WALK_FAILED'; bar(at, step.to, why); failed = true
        continue
      }
      if (!await clear(step.dig)) { failed = true; continue }
      if (aborted()) return { ok: false, code: 'INTERRUPTED', moved, mined, stacked }
      if (step.kind === 'walk') {
        if (await walk(centre(step.to)) && there(step.to)) { moved++; at = step.to; continue }
        why = ports.why?.() ?? 'WALK_FAILED'; bar(at, step.to, why); failed = true
      } else if (step.kind === 'sideStep') {
        const p = step.place, b = block(p.x, p.y, p.z)
        const placed = there(at) && b?.known && !b.protected && !b.protectionSource && AIR.test(b.name) &&
          !b.extra?.length && await ports.placeStep(p)
        if (aborted()) return { ok: false, code: 'INTERRUPTED', moved, mined, stacked }
        if (placed && await walk(centre(step.to)) && there(step.to)) { moved++; stacked++; at = step.to; continue }
        why = placed ? 'WALK_FAILED' : 'STEP_PLACEMENT_FAILED'; bar(at, step.to, why); failed = true
      } else if (step.kind === 'bridge') {
        // A floor block over the gap first (received), then the step onto it.
        const floor = () => { const found = block(step.place.x, step.place.y, step.place.z); return found?.known === true && found.boundingBox === 'block' }
        const laid = floor() || (typeof ports.bridge === 'function' && await ports.bridge(step.place, at) && floor())
        if (aborted()) return { ok: false, code: 'INTERRUPTED', moved, mined, stacked }
        if (laid && await walk(centre(step.to)) && there(step.to)) { moved++; bridged++; at = step.to; continue }
        why = laid ? ports.why?.() ?? 'WALK_FAILED' : ports.why?.() ?? 'BRIDGE_FAILED'; bar(at, step.to, why); failed = true
      } else if (step.kind === 'drop') {
        // Centred on the edge cell first, then the predicted drop; the feet at the lower cell count.
        // A jump that costs health is taken only with the health the plan counted on still there.
        if (step.fall > SAFE_FALL && step.fall > fallFor(ports.health?.())) { why = 'DROP_TOO_DEEP_FOR_HEALTH'; bar(at, step.to, why); failed = true; continue }
        await walk(centre(at))
        if (aborted()) return { ok: false, code: 'INTERRUPTED', moved, mined, stacked }
        if (await ports.drop(centre(step.to), step.fall) && there(step.to)) { moved++; at = step.to; continue }
        why = ports.why?.() ?? 'DROP_FAILED'; bar(at, step.to, why); failed = true
      } else if (step.kind === 'shaft') {
        if (await ports.descend({ x: at.x, y: at.y - 1, z: at.z }) && there(step.to)) { moved++; mined++; at = step.to; continue }
        why = ports.why?.() ?? 'DESCEND_FAILED'; bar(at, step.to, why); failed = true
      } else {
        await walk(centre(at))
        if (aborted()) return { ok: false, code: 'INTERRUPTED', moved, mined, stacked }
        await centreOnColumn({ column: at, base: at.y, feet, block, walk, aborted })
        if (aborted()) return { ok: false, code: 'INTERRUPTED', moved, mined, stacked }
        let up = await ports.pillar({ x: at.x, z: at.z }, at.y, { any: true })
        // The feet at the top of a jump are "in the cell above" for a moment: a step whose block was not placed counted
        // as stacked, and the walk asked for the next step from the air (live 2026-12-01 08:37 JST). Judged on landing.
        for (let wait = 0; wait < AIRBORNE_WAITS && !aborted() && airborne(); wait++) await sleep(100)
        // The step before may still be ending (the mining that just finished).
        if (!up?.ok && !aborted() && !there(step.to)) { await sleep(1500); if (aborted()) return { ok: false, code: 'INTERRUPTED', moved, mined, stacked }; up = there(step.to) ? { ok: true } : await ports.pillar({ x: at.x, z: at.z }, at.y, { any: true }); for (let wait = 0; wait < AIRBORNE_WAITS && !aborted() && airborne(); wait++) await sleep(100) }
        if ((up?.ok || there(step.to)) && there(step.to)) { moved++; stacked++; at = step.to; continue }
        why = up?.reason ?? ports.why?.() ?? 'PILLAR_FAILED'; bar(at, step.to, why); failed = true
        if (why === 'ASCENT_POSITION_UNCONFIRMED' && typeof ports.placeStep === 'function') sideSteps = true
      }
    }
    const now = cell()
    if (!failed && now && done(now)) { say(`掘る・積む道で着きました（${moved} 歩・掘った ${mined} 個・積んだ ${stacked} 段${bridged ? `・置いた足場 ${bridged} 個` : ''}）`); return { ok: true, code: 'BUILD_ROUTE_DONE', moved, mined, stacked } }
    if (failed) say(`掘る・積む道の途中で進めなくなりました（${moved} 歩目のあと・${String(why ?? '不明').slice(0, 80)}）。そこを外して計画し直します`)
  }
  if (aborted()) return { ok: false, code: 'INTERRUPTED', moved, mined, stacked }
  say(`掘る・積む道を ${rounds} 回計画しても着けませんでした（${moved} 歩・${String(why ?? '不明').slice(0, 80)}）`)
  return { ok: false, code: 'BUILD_ROUTE_FAILED', moved, mined, stacked, detail: why }
}

// The port the jobs use: the hands, with the starter house read as built
// (safety/house-protection.js), so its floor and walls are never part of a route.
function createBuildWalk ({ hands, getHouse = () => null, log = () => {}, memo = sharedMemo, sleep = undefined }) {
  const overlay = createHouseProtection(getHouse)
  const ports = { ...hands, block: (x, y, z) => overlay(hands.block(x, y, z), x, y, z) }
  return (target, { done, aborted = () => false, limits = {} } = {}) => buildWalk({ ports, target, done, log, aborted, limits, memo, ...(sleep ? { sleep } : {}) })
}

module.exports = { buildWalk, createBuildWalk, createMemo, arrival, ROUNDS }
