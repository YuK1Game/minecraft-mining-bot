'use strict'

// By the blazes' spawner the Bot has a pit of its own: where it waits for the blazes, and where it waits for health.
//
// Live 2026-12-10 JST at the spawner (1995, 67, 2117), standing on the open platform as the hunt asked:
// - 03:56:47-03:56:58 one blaze struck twice, then three blazes at 3-6 m had the Bot in sight at once: four fireballs
//   of 2.7 and a point a second of burning took the health from 19.4 to 0 in eleven seconds.
// - 04:09:32-04:10:13 three blazes killed and the first rod taken; at health 11.8 the wait for health chose the walk
//   back to the gate 650 m away, two walks were refused, the Bot drifted 15 m east into skeletons and died at 04:10:25.
// The fight on the platform kills blazes; what was missing is a place two seconds away where nothing sees the Bot.
// - The pit: a column within RING cells of the spawner (three blocks down, walls and floor received solid:
//   travel/night-stop.js `planPit`), dug one block at a time under the feet (`down`: the mining rule of the long
//   trip's covered pit, actions/mining.js `travel_down`; the hands' own `descend` takes dirt and cobblestone alone,
//   and the platform is nether brick), then a lid. The long trip's pit itself waits 35 s for a cell whatever became
//   of the mining; here the wait ends when the mining ends, a dig a fight cut short goes on from the depth reached,
//   and a dig that gets no deeper counts against the column once in MISS_GAP_MS, DIG_TRIES times.
//   From its bottom a stair of three mined blocks leads up to the platform (`stairOf`), so the
//   way in and out is a walk. The stair's lowest cell is the door. A step up or down needs three cells of height
//   in the pit's column, so the lid is mined for the walk and laid again once the Bot stands at the bottom: while it
//   waits there the lid is on and the door open (seen into only along the stair), shut means both.
//   Where no stair can be cut the pit is left by the pillar step (which fills it) and the lid is its door.
// - First time near the spawner (NEAR_M) the Bot digs in at once. Later: with blazes about (ABOUT_M) and the health
//   above LID_AT the hunt goes on as before, on the platform; with none about it waits in the pit, the door open.
// - In the pit: at health LID_AT or less the door is shut (and from the wait for health, `heal`, a meal is eaten);
//   it opens again at OPEN_AT. Hit with no blaze at the sword, it is shut for LID_HOLD_MS. A blaze that comes to the
//   door is at the sword (the regular fight strikes it); blazes about that do not come for TRAP_MS: out to them.
// - A rod lying outside, with no blaze at the sword: out, the hunt's own walk to the drop. One rod holds the Bot
//   outside for ROD_MS at most.
// - No blaze received for the spawner's own wait (blaze-spawner.js `waiting`): out, and the hunt looks elsewhere.
// - The pit is walked to and dug only in a lull (no blaze within ABOUT_M): with blazes shooting the hand is the
//   fight's and the feet are thrown about, and every dig was refused (live 2026-12-10 05:07:37-05:07:54 JST,
//   「適切なツルハシの装備を確認できません」 and 「通常の地面に静止していることを確認できません」 on four columns while the
//   post held the hunt's step: no blaze struck, death at 05:07:55; the fight on the platform alone had killed three
//   in forty seconds at 04:09). While it digs, and on the walk into a standing pit for health, the fight yields
//   (`shared.gateRetreat`, as for the tunnel's refuge).
// - The way to the pit: a walk; where no walk leads (the approach comes in on its own floor three above the platform:
//   live 2026-12-10 05:05:44 JST, 「No safe route found」 from (1991, 70, 2114) to the top (1994, 67, 2117), two columns
//   passed over in one second and the wait for health sent toward the gate), the route that digs, stacks and drops
//   (player-build-walk.js, REACH_MS at most).
// - A miss (a way or a dig that fails) is counted once in MISS_GAP_MS. A way that fails rests the post APPROACH_MS
//   (the hunt fights meanwhile); a column whose way fails COLUMN_TRIES times (its dig DIG_TRIES times) is passed over
//   for SKIP_MS, and one passed over for its way rests the post REST_MS: the next column has the same way. None left
//   rests the post REST_MS too (the hunt as it was).
// The record `nether.blazePost` is the top cell (the feet before the dig) with the stair's direction.
// `ctx.shared.netherBlazePost.inside` tells the standstill watch that the Bot stands still on purpose.
const { planPit } = require('../../travel/night-stop')
const { placeCover } = require('../cover-place')
const { waiting } = require('./blaze-spawner')

const NEAR_M = 12 // one walk plans at most 16 blocks (player-scaffold-ports.js)
const ABOUT_M = 16 // a blaze this near shoots (its attack radius)
const RING = 2
const DEPTH = 3
const LID_AT = 12
const OPEN_AT = 16
const SWORD_M = 4.5 // from the pit's bottom to a blaze at its door or rim
const TRAP_MS = 20000
const HIT_MS = 3000
const LID_HOLD_MS = 15000
const ROD_MS = 15000
const REST_MS = 60000
const APPROACH_MS = 8000
const COLUMN_TRIES = 2
const DIG_TRIES = 4
const MISS_GAP_MS = 3000
const REACH_MS = 12000 // the route that digs, stacks and drops, to the pit's top or its stair
const YIELD_MS = 6000 // the fight's stand-down for a dig or the walk in (combat-coordinator.js `yieldToGate`)
const SKIP_MS = 10 * 60000
const DOWN_MS = 40000 // the long trip's own allowance for one block under the feet (runtime/long-travel-runtime.js)
const FALL_MS = 5000
const LEAVE_TRIES = 3
const CUT_TRIES = 3
const SAY_MS = 60000
const REGEN = 18

const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const key = p => `${p.x},${p.y},${p.z}`
const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const mid = p => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 })
const pending = reason => ({ done: false, reason })
const airAt = (getBlock, p) => { const b = getBlock(p.x, p.y, p.z); return b?.known === true && AIR.test(b.name ?? '') && !b.extra?.length }
const solidAt = (getBlock, p) => { const b = getBlock(p.x, p.y, p.z); return b?.known === true && b.boundingBox === 'block' }
const rock = (getBlock, p) => { const b = getBlock(p.x, p.y, p.z); return b?.known === true && b.boundingBox === 'block' && !b.extra?.length && !/spawner|lava|fire|magma|chest|bedrock|obsidian|fence|wall|slab|stairs/.test(b.name ?? '') }
const up = (p, n = 1) => ({ x: p.x, y: p.y + n, z: p.z })

// The top cell of a pit next to the spawner, the nearest to the Bot, or null. skip: columns 'x,z' passed over.
function site (getBlock, spawner, at, skip = []) {
  let best = null
  for (let dx = -RING; dx <= RING; dx++) for (let dz = -RING; dz <= RING; dz++) {
    if (!dx && !dz) continue
    const x = spawner.x + dx, z = spawner.z + dz
    if (skip.includes(`${x},${z}`)) continue
    for (let y = spawner.y + 2; y >= spawner.y - 1; y--) {
      if (!airAt(getBlock, { x, y, z }) || !airAt(getBlock, { x, y: y + 1, z })) continue
      if (planPit(getBlock, { x: x + 0.5, y, z: z + 0.5 }).ready !== true) continue
      const cost = far({ x, y, z }, at) + 0.25 * Math.hypot(dx, dz)
      if (!best || cost < best.cost) best = { x, y, z, cost }
      break
    }
  }
  return best ? { x: best.x, y: best.y, z: best.z } : null
}

// Why no column of the ring is a place, for the one line that says so: each column's reason (the lowest standing
// room's), counted. 'NO_STAND' = no two cells of air over a floor there.
function siteWhy (getBlock, spawner, skip = []) {
  const tally = new Map()
  for (let dx = -RING; dx <= RING; dx++) for (let dz = -RING; dz <= RING; dz++) {
    if (!dx && !dz) continue
    const x = spawner.x + dx, z = spawner.z + dz
    let why = skip.includes(`${x},${z}`) ? 'PASSED_OVER' : 'NO_STAND'
    if (why === 'NO_STAND') {
      for (let y = spawner.y + 2; y >= spawner.y - 1; y--) {
        if (!airAt(getBlock, { x, y, z }) || !airAt(getBlock, { x, y: y + 1, z })) continue
        const plan = planPit(getBlock, { x: x + 0.5, y, z: z + 0.5 })
        why = plan.ready === true ? 'READY' : `${plan.reason}${plan.name ? ':' + String(plan.name).replace('minecraft:', '') : ''}`
        if (plan.ready === true) break
      }
    }
    tally.set(why, (tally.get(why) ?? 0) + 1)
  }
  return [...tally].sort((a, b) => b[1] - a[1]).map(([why, n]) => `${why} ${n}`).join('、')
}

// The stair out of the pit toward [dx, dz]: `door` beside the Bot's head, `over` above it, `lip` one out and one up,
// `exit` the platform cell the stair comes out on.
function stairOf (post, dir = post.dir) {
  const [dx, dz] = dir
  return {
    door: { x: post.x + dx, y: post.y - 2, z: post.z + dz },
    over: { x: post.x + dx, y: post.y - 1, z: post.z + dz },
    lip: { x: post.x + 2 * dx, y: post.y - 1, z: post.z + 2 * dz },
    exit: { x: post.x + 3 * dx, y: post.y, z: post.z + 3 * dz }
  }
}

// A direction the stair can be cut in, the one whose exit is nearest the spawner (the blazes come down it), or null.
function stairDir (getBlock, post, spawner) {
  const fits = dir => {
    const s = stairOf(post, dir)
    if (![s.door, s.over, s.lip].every(p => rock(getBlock, p))) return false
    // Floors under the steps and under the exit, and open air over the platform along the stair.
    if (!solidAt(getBlock, up(s.lip, -1)) || !solidAt(getBlock, up(s.exit, -1))) return false
    return [up(s.over), up(s.over, 2), up(s.lip), up(s.lip, 2), s.exit, up(s.exit)].every(p => airAt(getBlock, p))
  }
  return SIDES.filter(fits).sort((a, b) => far(stairOf(post, a).exit, spawner) - far(stairOf(post, b).exit, spawner))[0] ?? null
}

const bottomOf = post => ({ x: post.x, y: post.y - DEPTH, z: post.z })
const lidOf = post => ({ x: post.x, y: post.y - 1, z: post.z })
const inColumn = (post, at) => Boolean(post && at) && at.x === post.x && at.z === post.z && at.y < post.y && at.y >= post.y - DEPTH
const atBottom = (post, at) => inColumn(post, at) && at.y === post.y - DEPTH
const states = ctx => (ctx.shared ??= {}).netherBlazePost ??= { skip: [], tries: {}, rods: {} }
const cellOf = feet => ({ x: Math.floor(feet.x), y: Math.floor(feet.y + 0.001), z: Math.floor(feet.z) })
// Something feeds the wait: a meal now, or a hunger that regenerates.
const fed = ctx => { try { const food = ctx.operations?.food; return food?.preview?.().ready === true || Number(food?.snapshot?.()?.hunger ?? ctx.runtime?.raw?.()?.hunger) >= REGEN } catch { return false } }
const eat = async ctx => { try { const food = ctx.operations?.food; if (food?.preview?.().ready === true) await food.eat() } catch { /* the wait goes on */ } }
const mine = async (ctx, p) => { try { return Boolean(await ctx.hands.mine(p)) } catch { return false } }
const walk = async (ctx, p) => { try { return Boolean(await ctx.hands.walk(mid(p), { sprint: true })) } catch { return false } }
// To a cell by a walk, else by the route that digs, stacks and drops off an edge. True when the feet are there.
async function reach (ctx, p) {
  if (await walk(ctx, p)) return true
  const there = c => !!c && c.x === p.x && c.y === p.y && c.z === p.z
  const end = Date.now() + REACH_MS
  try {
    const build = (ctx.buildWalk ?? require('../player-build-walk').createBuildWalk)({ hands: ctx.hands, getHouse: () => ctx.shared?.playerHouse, log: ctx.log })
    await build({ x: p.x, y: p.y, z: p.z }, { done: there, aborted: () => ctx.cancelled?.() === true || Date.now() > end, limits: { pad: 8, rise: 6 } })
  } catch { /* judged by where the feet are */ }
  const feet = ctx.getFeet?.()
  return !!feet && there(cellOf(feet))
}

// The rods that still hold the Bot outside. start: the Bot is outside (a rod's time begins).
function wantedRods (state, rods, now, start) {
  const keys = Object.keys(state.rods)
  if (keys.length > 32) for (const old of keys.slice(0, keys.length - 32)) delete state.rods[old]
  return rods.filter(rod => {
    const id = String(rod.runtimeId ?? rod.uniqueId ?? key(cellOf(rod.position)))
    if (start) state.rods[id] ??= now
    return now - (state.rods[id] ?? now) < ROD_MS
  })
}

function posted (ctx, nether) {
  const spawner = nether?.blazeSpawner, post = nether?.blazePost
  if (!spawner || !post) return null
  if (post.spawner !== key(spawner)) { delete nether.blazePost; return null }
  return post
}

// The pit with its stair as it should stand: bottom and stair open (the door may be shut).
const stands = (getBlock, post) => Array.isArray(post.dir) && [bottomOf(post), up(bottomOf(post))].every(p => airAt(getBlock, p)) &&
  (s => airAt(getBlock, s.over) && airAt(getBlock, s.lip))(stairOf(post))

// True while the Bot stands in its pit.
const inside = (ctx, nether, at) => inColumn(posted(ctx, nether), at)

// Columns passed over, as 'x,z'. An entry ends after SKIP_MS: what stopped a walk or a dig there (a fight, a block
// in the way) is seldom the column's own.
const skipped = (state, now) => (state.skip = (state.skip ?? []).filter(entry => entry?.until > now)).map(entry => entry.column)

const yields = ctx => require('./fight-yield').give(ctx.shared, YIELD_MS)
const aboutOf = (blazes, at) => (blazes ?? []).filter(b => b?.position && far(b.position, at) <= ABOUT_M)

// A way or a dig that failed, counted against the column once in MISS_GAP_MS. True when the column was passed over.
function missed (ctx, nether, post, why, { limit = COLUMN_TRIES, now = Date.now(), what = '行けません' } = {}) {
  const state = states(ctx), column = `${post.x},${post.z}`
  // Refused, the walk or the dig no longer needs the fight's turn (fight-yield.js).
  require('./fight-yield').back(ctx.shared)
  if (now - (state.missAt ?? -Infinity) < MISS_GAP_MS) return false
  state.missAt = now
  const n = state.tries[column] = (state.tries[column] ?? 0) + 1
  const reason = String(why ?? '理由不明').slice(0, 100)
  if (n < limit) {
    ctx.log?.(`プレイヤーモード: ブレイズのスポナー横の穴の場所（${post.x}, ${post.y}, ${post.z}）${what}（${n}/${limit} 回目・${reason}）`)
    return false
  }
  delete state.tries[column]
  state.skip = [...(state.skip ?? []).filter(entry => entry?.column && entry.column !== column), { column, until: now + SKIP_MS }]
  delete nether.blazePost
  ctx.log?.(`プレイヤーモード: ブレイズのスポナー横の穴の場所（${post.x}, ${post.y}, ${post.z}）は ${n} 回使えなかったため、${SKIP_MS / 60000} 分は別の場所にします（${reason}）`)
  return true
}

// A way to the pit that failed: the post rests (the hunt's own fight and approach go on), longer once the column is
// passed over for it.
function wayMissed (ctx, nether, post, now) {
  const state = states(ctx)
  const passed = missed(ctx, nether, post, ctx.hands.why?.() ?? 'WALK', { now, what: 'へ行けません' })
  state.restUntil = now + (passed ? REST_MS : APPROACH_MS)
}

// Outside and near: into the pit. Text of the step, or null (no place: the hunt as before).
// `hurt`: asked by the wait for health; the fight stands down for the walk in.
async function enter (ctx, nether, at, { now = Date.now(), hurt = false } = {}) {
  const spawner = nether.blazeSpawner, state = states(ctx), getBlock = ctx.getBlock
  if (now < (state.restUntil ?? 0) || typeof ctx.hands?.walk !== 'function') return null
  let post = posted(ctx, nether)
  if (post?.dir && stands(getBlock, post)) {
    if (hurt) yields(ctx)
    // The pit stands: a walk down its stair. A door or a lid left on (the Bot died behind them) is mined from the
    // stair's upper step first: under the lid there is no room to step down into the pit.
    const stair = stairOf(post), lid = lidOf(post)
    if (solidAt(getBlock, stair.door) || solidAt(getBlock, lid)) {
      if (!(at.x === stair.lip.x && at.y === stair.lip.y && at.z === stair.lip.z) && !await walk(ctx, stair.lip)) {
        // No walk to the stair's upper step: onto the platform at the stair's head first, by the route that drops.
        if (!(at.x === stair.exit.x && at.y === stair.exit.y && at.z === stair.exit.z) && await reach(ctx, stair.exit)) return 'ブレイズのスポナーの横の穴の入口へ行きます'
        wayMissed(ctx, nether, post, now)
        return 'ブレイズのスポナーの横の穴の入口へ行きます'
      }
      for (const p of [lid, stair.door]) if (solidAt(getBlock, p)) await mine(ctx, p)
      return 'ブレイズのスポナーの横の穴の入口を開けます'
    }
    if (await walk(ctx, bottomOf(post))) { Object.assign(state, { openSince: now, shutAt: null, engagedAt: now }); await placeCover(ctx.hands, lid) }
    // The stair is walked from its head: there first where no walk leads into the pit (the pit's own cells are not dug at).
    else if ((at.x === stair.exit.x && at.y === stair.exit.y && at.z === stair.exit.z) || !await reach(ctx, stair.exit)) wayMissed(ctx, nether, post, now)
    return `ブレイズのスポナーの横の穴（${post.x}, ${post.y - DEPTH}, ${post.z}）へ入ります`
  }
  if (typeof ctx.hands.mine !== 'function') return null
  // A pit that no longer stands, or one left open with no stair, is no place to dig a pit: another column.
  if (post && !(at.x === post.x && at.z === post.z && at.y === post.y) && planPit(getBlock, mid(post)).ready !== true) { delete nether.blazePost; post = null }
  if (!post) {
    const passed = skipped(state, now), found = site(getBlock, spawner, at, passed)
    if (!found) {
      state.restUntil = now + REST_MS
      if (now - (state.saidAt ?? -Infinity) >= SAY_MS) { state.saidAt = now; ctx.log?.(`プレイヤーモード: ブレイズのスポナー（${spawner.x}, ${spawner.y}, ${spawner.z}）の横に、深さ 3 の穴を掘れる場所がありません（調べた列 ${(2 * RING + 1) ** 2 - 1}・${siteWhy(getBlock, spawner, passed).slice(0, 120)}）。${REST_MS / 1000} 秒はこれまでどおりスポナーのそばで待ちます`) }
      return null
    }
    post = nether.blazePost = { ...found, spawner: key(spawner) }
  }
  delete post.dir
  if (at.x !== post.x || at.z !== post.z || at.y !== post.y) {
    if (!await reach(ctx, post)) wayMissed(ctx, nether, post, now)
    return `ブレイズのスポナーの横の、穴を掘れる場所（${post.x}, ${post.y}, ${post.z}）へ行きます`
  }
  return sink(ctx, nether, post, at, now)
}

// One block down in the pit's column: the block right under the feet, by the mining rule of the long trip's covered
// pit (`travel_down`, allowed while `shared.travelDownUntil` runs). The fall is one block, onto received solid ground
// between received dry walls; the pit's own stair is the one opening a wall may have. null once the feet are
// received one lower, else the reason.
async function down (ctx, post, cell) {
  const getBlock = ctx.getBlock
  const under = getBlock(cell.x, cell.y - 1, cell.z)
  if (under?.known !== true || under.boundingBox !== 'block' || /lava|magma|fire/.test(under.name ?? '')) return 'NO_FLOOR'
  const stair = Array.isArray(post.dir) ? stairOf(post) : null
  for (const [dx, dz] of SIDES) {
    const side = { x: cell.x + dx, y: cell.y, z: cell.z + dz }, found = getBlock(side.x, side.y, side.z)
    if (found?.known !== true || /water|lava|fire|magma/.test(found.name ?? '') || found.extra?.length) return 'WET_WALL'
    if (found.boundingBox !== 'block' && !(stair && [stair.door, stair.over].some(p => key(p) === key(side)))) return 'OPEN_WALL'
  }
  if (!airAt(getBlock, cell)) {
    if (!rock(getBlock, cell)) return 'NOT_DIGGABLE'
    if (ctx.shared) ctx.shared.travelDownUntil = Date.now() + DOWN_MS
    if (!await mine(ctx, { x: cell.x, y: cell.y, z: cell.z, accessPreparation: 'travel_down' })) return String(ctx.hands.why?.() ?? 'MINE')
  }
  const landed = () => { const feet = ctx.getFeet?.(); return !!feet && Math.floor(feet.x) === cell.x && Math.floor(feet.z) === cell.z && feet.y <= cell.y + 0.05 }
  for (const end = Date.now() + FALL_MS; !landed() && Date.now() < end && ctx.cancelled?.() !== true;) await new Promise(resolve => setTimeout(resolve, 50))
  return landed() ? null : 'FALL_UNCONFIRMED'
}

// Down from where the Bot stands in the pit's column to its bottom, then the lid. Text of the step.
async function sink (ctx, nether, post, at, now) {
  const spawner = nether.blazeSpawner, state = states(ctx)
  let reason = null
  for (let y = Math.min(at.y, post.y) - 1; y >= post.y - DEPTH && !reason; y--) {
    yields(ctx) // the pickaxe stays in the hand
    reason = await down(ctx, post, { x: post.x, y, z: post.z })
  }
  const feet = ctx.getFeet?.(), here = feet ? cellOf(feet) : at
  if (atBottom(post, here)) {
    const laid = await placeCover(ctx.hands, lidOf(post))
    Object.assign(state, { openSince: null, shutAt: null, engagedAt: now })
    delete state.tries[`${post.x},${post.z}`]
    ctx.log?.(`プレイヤーモード: ブレイズのスポナー（${spawner.x}, ${spawner.y}, ${spawner.z}）の横（${post.x}, ${post.y}, ${post.z}）に深さ 3 の穴を掘って入りました${laid ? '（ふたあり）' : '（ふたは置けていません）'}。体力 ${OPEN_AT} 以上で出入口を開け、剣の届くところへ来るブレイズを待ちます`)
    return 'ブレイズのスポナーの横に掘った穴に入りました'
  }
  // Deeper than before: the dig goes on at the next step.
  if (here.y < at.y) return 'ブレイズのスポナーの横の穴を掘っています'
  // No deeper: counted against the column (once in MISS_GAP_MS: a fight takes the hand for seconds at a time);
  // DIG_TRIES times and the column is passed over, the Bot first up and out of what it dug.
  if (now - (state.missAt ?? -Infinity) >= MISS_GAP_MS) {
    if ((state.tries[`${post.x},${post.z}`] ?? 0) + 1 >= DIG_TRIES) await leave(ctx, nether, here, '穴を掘り進められないため')
    missed(ctx, nether, post, reason ?? 'DIG', { limit: DIG_TRIES, now, what: `を足元 Y${here.y} から掘り進められません` })
  }
  return 'ブレイズのスポナーの横の穴を掘り直します'
}

// The stair cut from the pit's bottom, once. True when it stands.
async function cut (ctx, nether, post) {
  const state = states(ctx)
  // A stair half cut is finished in the direction it was begun.
  const dir = state.cutting?.post === key(post) ? state.cutting.dir : stairDir(ctx.getBlock, post, nether.blazeSpawner)
  const none = why => { post.dir = null; delete state.cutting; ctx.log?.(`プレイヤーモード: ブレイズのスポナー横の穴（${post.x}, ${post.y}, ${post.z}）から上がる階段を掘れないため（${why}）、ふたを出入口にします（出るときは柱を積みます）`); return false }
  if (!dir) return none('掘れる向きがありません')
  const cutting = state.cutting = { post: key(post), dir, tries: (state.cutting?.tries ?? 0) + 1 }
  const stair = stairOf(post, dir)
  yields(ctx) // the pickaxe stays in the hand
  for (const p of [stair.door, stair.over, stair.lip]) if (!await mine(ctx, p)) return cutting.tries >= CUT_TRIES ? none(`${cutting.tries} 回掘れませんでした・${String(ctx.hands.why?.() ?? '理由不明').slice(0, 60)}`) : false
  post.dir = dir
  delete state.cutting
  ctx.log?.(`プレイヤーモード: ブレイズのスポナー横の穴の底から、足場（${stair.exit.x}, ${stair.exit.y}, ${stair.exit.z}）へ上がる 3 段の階段を掘りました。出入りは階段で歩き、底で待つあいだはふたをします`)
  return true
}

// Out of the pit: by its stair, else (no stair, or the stair's walk refused twice) the lid mined and the pillar step
// to the rim. null when not in the pit.
async function leave (ctx, nether, at, why = '') {
  const post = posted(ctx, nether)
  if (!inColumn(post, at)) return null
  const state = states(ctx), lid = lidOf(post), getBlock = ctx.getBlock
  if (state.leftSaid !== why) { state.leftSaid = why; ctx.log?.(`プレイヤーモード: ${why || '穴を出るため'}、ブレイズのスポナー横の穴（${post.x}, ${post.y}, ${post.z}）から上がります`) }
  const done = () => { for (const name of ['leftSaid', 'pillarSaid', 'inside', 'leaveFails', 'stairFails']) delete state[name]; return true }
  if (Array.isArray(post.dir) && atBottom(post, at) && (state.stairFails ?? 0) < 2) {
    const stair = stairOf(post)
    for (const p of [stair.door, lid]) if (solidAt(getBlock, p) && !await mine(ctx, p)) return false
    if (await walk(ctx, stair.exit)) return done()
    state.stairFails = (state.stairFails ?? 0) + 1
    return false
  }
  if (at.y < lid.y && solidAt(getBlock, lid) && !await mine(ctx, lid)) return false
  for (let y = at.y; y < post.y; y++) {
    let step = null
    try { step = await ctx.hands.pillar({ x: post.x, z: post.z }, y, { any: true }) } catch (error) { step = { ok: false, reason: error?.message ?? error } }
    if (step?.ok !== true) {
      if (state.pillarSaid !== String(step?.reason)) { state.pillarSaid = String(step?.reason); ctx.log?.(`プレイヤーモード: ブレイズのスポナー横の穴から上がる柱を積めませんでした（足 ${post.x}, ${y}, ${post.z}・${String(step?.reason ?? '理由不明').slice(0, 100)}）`) }
      // The pit is no longer this module's after LEAVE_TRIES: the ordinary ways out of a hole take over.
      if ((state.leaveFails = (state.leaveFails ?? 0) + 1) >= LEAVE_TRIES) { delete nether.blazePost; delete state.inside; delete state.leaveFails }
      return false
    }
  }
  // The pillar filled the pit: its stair leads nowhere now.
  delete post.dir
  return done()
}

// The pit's openings shut: the lid, and the door when a stair stands.
async function shut (ctx, post) {
  const lid = lidOf(post), getBlock = ctx.getBlock
  let ok = true
  if (!solidAt(getBlock, lid)) ok = await placeCover(ctx.hands, lid) && ok
  if (Array.isArray(post.dir) && !solidAt(getBlock, stairOf(post).door)) ok = await placeCover(ctx.hands, stairOf(post).door) && ok
  return ok
}
const isShut = (getBlock, post) => solidAt(getBlock, lidOf(post)) && (!Array.isArray(post.dir) || solidAt(getBlock, stairOf(post).door))

// One step of the hunt by the spawner, or null (the hunt as before).
// blazes: the blazes received (with position). rods: blaze rods lying about.
async function step (ctx, nether, at, { now = Date.now(), blazes = [], rods = [], health = ctx.runtime?.raw?.()?.health } = {}) {
  const spawner = nether?.blazeSpawner
  if (!spawner || typeof ctx.getBlock !== 'function' || !ctx.hands) return null
  const state = states(ctx), post = posted(ctx, nether), getBlock = ctx.getBlock
  const resting = Number(ctx.shared?.netherSpawnerWait?.restUntil ?? 0) > now
  if (!inColumn(post, at)) {
    delete state.inside
    if (resting || far(at, spawner) > NEAR_M) return null
    // A rod on the ground first (the hunt's own walk to the drop).
    if (wantedRods(state, rods, now, true).length && health > LID_AT) return null
    // With blazes about the fight on the platform goes on, pit or no pit: a pit is walked to and dug in a lull. Hurt,
    // the wait for health leads into one that stands.
    if (aboutOf(blazes, at).length) return null
    const text = await enter(ctx, nether, at, { now })
    return text ? pending(text) : null
  }
  state.inside = { at: now }
  const eye = { x: at.x + 0.5, y: at.y + 1.62, z: at.z + 0.5 }
  const close = blazes.some(b => b?.position && far(b.position, eye) <= SWORD_M)
  const about = blazes.filter(b => b?.position && far(b.position, eye) <= ABOUT_M)
  if (close || !about.length) state.engagedAt = now
  // Half dug (a fight took the hand): the dig goes on from here.
  if (!atBottom(post, at)) return pending(await sink(ctx, nether, post, at, now))
  const sealed = isShut(getBlock, post)
  // Shut over a pit that stood open: by the rule below, or the lid by the cover from an archer. Its time begins.
  if (sealed && state.openSince != null) Object.assign(state, { shutAt: now, openSince: null })
  if (resting) {
    await leave(ctx, nether, at, 'スポナーのそばを離れるため')
    return pending('ブレイズのスポナーの横の穴から上がります')
  }
  if (Number.isFinite(health) && health <= LID_AT) {
    if (!sealed) await shut(ctx, post)
    return pending('ブレイズのスポナーの横の穴を閉じて、体力の回復を待ちます')
  }
  if (!sealed && !close && now - Number(ctx.shared?.travelLastDamageAt ?? -Infinity) < HIT_MS) {
    if (await shut(ctx, post)) Object.assign(state, { shutAt: now, openSince: null })
    return pending('剣の届かないところから撃たれているため、穴を閉じます')
  }
  if (sealed) {
    // With nothing to feed the wait the pit is opened all the same: the hunt's own food rule sends the Bot home.
    if (!(health >= OPEN_AT) && fed(ctx)) {
      await eat(ctx)
      return pending(`ブレイズのスポナーの横の穴を閉じたまま、体力が ${OPEN_AT} に戻るのを待ちます`)
    }
    if (now - (state.shutAt ?? -Infinity) < LID_HOLD_MS) return pending(`穴を閉じたばかりのため、あと ${Math.ceil((LID_HOLD_MS - (now - state.shutAt)) / 1000)} 秒はそのまま待ちます`)
    // The first opening cuts the stair (the lid stays); after that the door, or with no stair the lid, is mined.
    if (post.dir === undefined && await cut(ctx, nether, post)) { Object.assign(state, { openSince: now, engagedAt: now }); return pending('ブレイズのスポナーの横の穴に階段を掘りました') }
    if (post.dir === undefined) return pending('ブレイズのスポナーの横の穴の階段を掘っています')
    if (await mine(ctx, Array.isArray(post.dir) ? stairOf(post).door : lidOf(post))) Object.assign(state, { openSince: now, engagedAt: now })
    return pending('ブレイズのスポナーの横の穴の出入口を開けて、ブレイズを待ちます')
  }
  state.openSince ??= now
  state.engagedAt ??= now
  // With a stair the lid stays on while the door is open.
  if (Array.isArray(post.dir) && !solidAt(getBlock, lidOf(post))) await placeCover(ctx.hands, lidOf(post))
  // No blaze received for the spawner's wait: its rest begins, and the Bot comes up at the next step.
  if (!waiting(ctx, nether, { x: post.x, y: post.y, z: post.z }, now)) return pending('ブレイズのスポナーの横の穴から上がります')
  if (wantedRods(state, rods, now, false).length && !close) {
    await leave(ctx, nether, at, '落ちているブレイズロッドを拾うため')
    return pending('ブレイズロッドを拾いに、穴から上がります')
  }
  if (about.length && now - state.engagedAt >= TRAP_MS) {
    const nearest = Math.round(Math.min(...about.map(b => far(b.position, eye))))
    await leave(ctx, nether, at, `${TRAP_MS / 1000} 秒待ってもブレイズ（${about.length} 体・いちばん近いもの ${nearest}m）が剣の届くところへ来ないので倒しに行くため`)
    return pending('穴へ来ないブレイズを倒しに、穴から上がります')
  }
  return pending(`ブレイズのスポナー（${spawner.x}, ${spawner.y}, ${spawner.z}）の横の穴の底で、剣の届くところへ来るブレイズを待ちます`)
}

// The wait for health by the spawner (dragon-heal.js, before the walk back to the gate): in the pit, shut.
// null: not by the spawner, nothing feeds the wait, or no pit can be had (the gate, as before).
// `dig: false`: only into a pit that stands (asked first; a pit still to be dug is asked for after the tunnel's refuge,
// which lies away from the blazes: dragon-heal.js).
// `blazes`: the blazes received; with one within ABOUT_M no pit is begun (it cannot be dug under fire).
async function heal (ctx, nether, feet, { now = Date.now(), dig = true, blazes = [] } = {}) {
  const spawner = nether?.blazeSpawner
  if (!spawner || !feet || typeof ctx.getBlock !== 'function' || !ctx.hands) return null
  const at = cellOf(feet), post = posted(ctx, nether), state = states(ctx)
  // With nothing to feed the wait the pit is no place to stay: the walk back for food, as before.
  if (!fed(ctx)) return null
  if (!inColumn(post, at)) {
    if (far(at, spawner) > NEAR_M || Number(ctx.shared?.netherSpawnerWait?.restUntil ?? 0) > now) return null
    if (!(post && Array.isArray(post.dir) && stands(ctx.getBlock, post)) && (!dig || aboutOf(blazes, at).length)) return null
    const text = await enter(ctx, nether, at, { now, hurt: true })
    if (text && nether.returning === 'supplies') nether.returning = null
    return text ? { phase: 'recovering', reason: text } : null
  }
  state.inside = { at: now }
  if (nether.returning === 'supplies') nether.returning = null
  if (!atBottom(post, at)) return { phase: 'recovering', reason: await sink(ctx, nether, post, at, now) }
  if (!isShut(ctx.getBlock, post)) {
    const laid = await shut(ctx, post)
    if (laid) Object.assign(state, { shutAt: now, openSince: null })
    if (laid && state.shutSaid !== true) { state.shutSaid = true; ctx.log?.(`プレイヤーモード: 体力が少ないため、ゲートへは戻らず、ブレイズのスポナー横の穴（${post.x}, ${post.y}, ${post.z}）を閉じて回復を待ちます`) }
  } else delete state.shutSaid
  await eat(ctx)
  return { phase: 'recovering', reason: 'ブレイズのスポナーの横の穴を閉じて、体力の回復を待ちます。' }
}

module.exports = { site, siteWhy, stairOf, stairDir, inside, down, step, heal, leave, NEAR_M, ABOUT_M, RING, DEPTH, LID_AT, OPEN_AT, TRAP_MS, LID_HOLD_MS, HIT_MS, REST_MS, ROD_MS, COLUMN_TRIES, DIG_TRIES, SKIP_MS, APPROACH_MS, LEAVE_TRIES }
