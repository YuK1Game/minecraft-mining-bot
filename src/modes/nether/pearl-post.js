'use strict'

// A hole of the Bot's own in the warped forest, to draw endermen to and strike them from.
//
// An enderman is three blocks tall and does not come under a roof two high; from two cells inside, the sword still
// reaches one that stands at the opening. The first hunt had no such place: the look was given from the ledge the
// tunnel came out on and from its stairs (three high, as every stair of the tunnel is), three endermen were struck
// once or twice and none was killed, and one blow of theirs is a quarter of the Bot's health in what armour was left
// (live 2026-12-10 06:19-07:19 JST, 0 pearls in 60 minutes). An enderman has 40 health and the stone sword takes 6:
// seven swings each, some thirty endermen for fourteen pearls. That is only done from where they cannot answer.
//
// `site`: a cell a walk reaches with room for an enderman (three high: the mouth), and from it DEPTH cells straight
// into rock: rock to open at the feet and the head, rock over them, under them, on both sides and behind. One way
// in. `step` digs it (the cell's head first, from the mouth, then from inside), and then, on every step of the hunt:
// an enderman in the sword's reach is struck from wherever the Bot stands; with one nearer than IN_M the Bot is at
// the hole's end; one farther off is looked at, from the end when its head is seen from there, else from the mouth,
// and the Bot goes in when it comes. With none to draw the Bot watches from the mouth (at the end with low health
// or a ghast about: out of its sight).
// The swings are the fight's (`runtime.expeditionStrike`); `shared.netherPearlPost.inside` says the Bot is at the end.
// A site whose dig or walk fails TRIES times is left out, and with no site within SEARCH_M the hunt goes on in the
// open as before (enderman-lure.js) and looks again after REST_MS.
const { walkableCells } = require('../player-drops')
const { clearLine } = require('../house/house-steps')
const { cell, center, live } = require('../dragon-nether-portal')
const { checkStep, isAir } = require('./tunnel-cells')
const shelter = require('./pearl-shelter')

const DEPTH = 2
const SEARCH_M = 10
const IN_M = 10
const DRAW_MS = 6000 // a look draws for this long; then one still walking by is looked at again
const RANGE = 60 // the game looks for the player's look within 64
const WALK_M = 16 // nearer than this an enderman walks to its target; from farther it jumps to it
const LEVEL_GAP = 4
const ANGRY_MS = 25000
const BURST = 4
const HURT_TIME_MS = 550
const HURT_MS = 5 * 60000
const REACH = 2.9
const HIDDEN_SAY_MS = 5000
const HEAD = 2.55
const TRIES = 4
const REST_MS = 60000
const LOW_HEALTH = 12
const GHAST_M = 48
const ARCHER_M = 24
const SHOT_HOLD_MS = 8000
const CLOSE_M = 8 // under fire, one this near the mouth is still looked at from it
const BLIND_MS = 60000
const VIEW_M = 12
const VIEW_RAYS = 2
const GROUND_M = 40
const GROUND_DY = 10
const GROUND_RAYS = 3
const GROUND_TRIES = 3
const GROUND_HOLD_MS = 3 * 60000 // after a move to the endermen's level, no walk to open ground
const HOLES = 8
const HOLE_BACK_M = 32
const FRESH_BACK_M = 12 // just after a level move, a hole gone back to is this near the arrival
const FRESH_BACK_DY = 3
const OUT_M = 6
const EARLY_HEALTH = 16 // a look before the hole is dug only at this health and over
const NEAR_HOLD_M = 16 // shut in, one this near is looked at before the walk to open ground
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]]

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const same = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z
const solid = b => b?.known === true && b.boundingBox === 'block' && !/lava|fire|magma/.test(b.name ?? '') && !b.extra?.length
const text = p => `${p.x}, ${p.y}, ${p.z}`

// The nearest place for a hole, or null. `skip`: keys of places left out.
// The directions, of eight on the flat at eye height, in which the view from a mouth runs VIEW_M through air. Live
// 2026-12-11 01:44-01:49 JST the hole was dug in the wall of the Bot's own tunnel at (1928, 72, 1850), rock all
// round, and from it no enderman could be seen or look back: a mouth that sees no open ground is no place.
function openRays (getBlock, mouth, length = VIEW_M) {
  let n = 0
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    let run = 0
    for (let i = 1; i <= length; i++) {
      const b = getBlock(mouth.x + dx * i, mouth.y + 1, mouth.z + dz * i)
      if (!isAir(b)) break
      run = i
    }
    if (run >= length) n++
  }
  return n
}

// The nearest received cell within GROUND_M to stand on with GROUND_RAYS directions open (openRays). Live 2026-12-11
// 02:52 JST none with four within 24 m of the tunnel's exit; the floor the kill was made from lay 35 m off.
function openGround (getBlock, at, bad = [], local = false) {
  const skip = new Set(bad)
  const radius = local ? 12 : GROUND_M, rise = local ? 5 : GROUND_DY
  let best = null
  for (let dx = -radius; dx <= radius; dx++) for (let dz = -radius; dz <= radius; dz++) for (let dy = -rise; dy <= rise; dy++) {
    const d = Math.hypot(dx, dy, dz)
    if (d > radius || best && d >= best.d) continue
    const p = { x: at.x + dx, y: at.y + dy, z: at.z + dz }
    if (skip.has(`${p.x},${p.y},${p.z}`)) continue
    if (!isAir(getBlock(p.x, p.y, p.z)) || !isAir(getBlock(p.x, p.y + 1, p.z)) || !solid(getBlock(p.x, p.y - 1, p.z))) continue
    if (local && (!isAir(getBlock(p.x, p.y + 2, p.z)) || !/^minecraft:(?:warped_nylium|netherrack)$/.test(getBlock(p.x, p.y - 1, p.z)?.name))) continue
    if (openRays(getBlock, p, local ? 6 : VIEW_M) < (local ? 2 : GROUND_RAYS)) continue
    best = { ...p, d }
  }
  return best ? { x: best.x, y: best.y, z: best.z } : null
}

function site (getBlock, feet, { skip = [], mobs = null } = {}) {
  const mouths = [...walkableCells({ ...feet, y: feet.y + 1.62 }, getBlock).values()].filter(p => far(center(p), feet) <= SEARCH_M)
  let best = null
  for (const mouth of mouths) {
    if (!isAir(getBlock(mouth.x, mouth.y + 2, mouth.z))) continue
    if (openRays(getBlock, mouth) < VIEW_RAYS) continue
    for (const [dx, dz] of DIRS) {
      const key = `${mouth.x},${mouth.y},${mouth.z},${dx},${dz}`
      if (skip.includes(key)) continue
      const cells = []
      let from = mouth, ok = true
      for (let i = 1; i <= DEPTH + 1 && ok; i++) {
        const c = { x: mouth.x + dx * i, y: mouth.y, z: mouth.z + dz * i }
        const rock = solid(getBlock(c.x, c.y, c.z)) && solid(getBlock(c.x, c.y + 1, c.z))
        // The cell behind the end stays shut.
        if (i > DEPTH) { ok = rock; break }
        ok = rock && solid(getBlock(c.x, c.y + 2, c.z)) && checkStep(getBlock, from, c).ok &&
          [[dz, dx], [-dz, -dx]].every(([sx, sz]) => solid(getBlock(c.x + sx, c.y, c.z + sz)) && solid(getBlock(c.x + sx, c.y + 1, c.z + sz)))
        cells.push(c)
        from = c
      }
      if (!ok) continue
      const d = far(center(mouth), feet)
      const cost = mobs?.length ? shelter.view(getBlock, mouth, cells[0], mobs).cost : 0
      if (!best || d + cost < best.d + best.cost) best = { mouth, cells, key, d, cost }
    }
  }
  return best
}

// A cell within OUT_M of the hole's mouth to stand on that has a clear line to one of `order`, nearest the mouth
// first; `bad` cells (a walk there failed) are left out.
function lookout (getBlock, post, order, sees, bad = []) {
  const m = post.mouth, skip = new Set(bad), found = []
  for (let dx = -OUT_M; dx <= OUT_M; dx++) for (let dz = -OUT_M; dz <= OUT_M; dz++) for (let dy = -2; dy <= 2; dy++) {
    const p = { x: m.x + dx, y: m.y + dy, z: m.z + dz }
    const d = Math.hypot(dx, dy, dz)
    if (d > OUT_M || d < 1 || skip.has(`${p.x},${p.y},${p.z}`)) continue
    if (post.cells.some(c => same(c, p))) continue
    if (!isAir(getBlock(p.x, p.y, p.z)) || !isAir(getBlock(p.x, p.y + 1, p.z)) || !solid(getBlock(p.x, p.y - 1, p.z))) continue
    found.push({ ...p, d })
  }
  found.sort((a, b) => a.d - b.d)
  for (const p of found) if (order.some(mob => sees(p, mob))) return { x: p.x, y: p.y, z: p.z }
  return null
}

// Whether the hole stands as it was dug: open, roofed, its end shut.
function stands (getBlock, post) {
  return post.cells.every(c => isAir(getBlock(c.x, c.y, c.z)) && isAir(getBlock(c.x, c.y + 1, c.z)) && solid(getBlock(c.x, c.y + 2, c.z)) && solid(getBlock(c.x, c.y - 1, c.z)))
}

function endermen (ctx, feet) {
  let actors = []
  try { actors = ctx.runtime.host().entities.snapshot({ kind: 'all' }) } catch { actors = [] }
  return actors.filter(a => a.entityType === 'minecraft:enderman' && a.alive && a.position && a.dimension === 'nether')
    .sort((a, b) => far(a.position, feet) - far(b.position, feet))
}

async function look (ctx, at) {
  const input = ctx.runtime.dragonItems.input()
  if (input.stats().target) return false
  const started = !input.stats().running
  input.lookAt(at)
  if (started) input.start()
  try { for (let i = 0; i < 12 && live(ctx); i++) await sleep(70) } finally { if (started && live(ctx)) input.stop() }
  return true
}

// From a built shelter the nearest mob is often behind the back or side
// wall. Use the combat port's exact ray, including the edges crossed
// between samples. The actual swing still checks the current pose again.
function visibleStrike (get, feet, actor) {
  if (!feet || !actor?.position || actor.positionKnown === false || far(actor.position, feet) > REACH) return false
  const eye = { ...feet, y: feet.y + 1.62 }
  const { bodyAim, visibleAim } = require('../../combat/melee-combat')
  const aim = bodyAim(actor)
  if (far(eye, aim) > REACH) return false
  try { visibleAim({ getBlock: get }, eye, actor, REACH); return true } catch (error) {
    if (error?.code === 'LOS_BLOCKED') return false
    throw error
  }
}

// A piglin's crossbow is the same: with no gold worn every piglin shoots, and at the mouth four bolts took the
// health from 16.4 to 6.4 in ten seconds, piglins 4-6 m off (live 2026-12-10 23:59:13-23:59:23 JST).
// Measured from the mouth, wherever the Bot stands, and held SHOT_HOLD_MS after the last one in range: measured from
// the feet, a piglin 24 m off was in range at the mouth and out of it at the end, and the Bot went in and out about
// once a second (live 2026-12-11 00:42 JST, 「入口へ出ます」 23 times in a minute).
function shooterNear (ctx, post, state, now) {
  let near = false
  // A piglin leaves a gold-shod player alone (live 2026-12-11 01:01-01:05 JST, golden boots worn: half the hunt was
  // spent hidden from piglins that did not shoot); while the armour is not received the piglins count.
  const armour = ctx.runtime.armor?.()
  const shod = armour?.known === true && (armour.worn ?? []).some(p => /^minecraft:golden_/.test(p?.name ?? ''))
  const archer = a => a.entityType === 'minecraft:skeleton' || !shod && a.entityType === 'minecraft:piglin'
  try { near = ctx.runtime.host().entities.snapshot({ kind: 'all' }).some(a => a.alive && a.position && (a.entityType === 'minecraft:ghast' && far(a.position, post.mouth) <= GHAST_M || archer(a) && far(a.position, post.mouth) <= ARCHER_M)) } catch { near = false }
  if (near) state.shotAt = now
  return now - (state.shotAt ?? -Infinity) < SHOT_HOLD_MS
}

function ghastSees (ctx, post, sees) {
  try {
    return ctx.runtime.host().entities.snapshot({ kind: 'all' }).some(a => a.entityType === 'minecraft:ghast' && a.alive !== false && a.position &&
      far(a.position, post.mouth) <= GHAST_M && [post.mouth, ...post.cells].some(p => sees(p, a)))
  } catch { return false }
}

// The return can start on a supply check without another hunt step.
async function prepareReturn (ctx, n, at, now = Date.now()) {
  const post = n.pearlPost, state = ctx.shared?.netherPearlPost
  const inside = !!post?.ready && post.cells.some(p => same(p, at))
  if (state) state.inside = inside
  if (!inside) {
    if (post?.ready && far(at, post.mouth) > OUT_M) leave(n)
    return null
  }
  if (!post.sealed) return null
  return require('./hole-heal').unseal(ctx, post, { shot: shooterNear(ctx, post, state ?? {}, now), now })
}

function usableHole (get, h, covered) {
  return !!h?.mouth && Array.isArray(h.cells) && stands(get, h) && (!covered || (shelter.enclosed(get, h) &&
    solid(get(h.mouth.x, h.mouth.y - 1, h.mouth.z)) &&
    [0, 1, 2].every(dy => isAir(get(h.mouth.x, h.mouth.y + dy, h.mouth.z))) && checkStep(get, h.cells[0], h.mouth).ok)) &&
    openRays(get, h.mouth) >= VIEW_RAYS
}

const pickups = (hunt, h) => (hunt.spots ?? []).filter(p => far(p, h.mouth) <= 2).length

// One revisit per stay to a productive post, only when the forest at its
// level is occupied again. A fresh view of the walls and floor is required.
function provenHole (ctx, n, hunt, at, mobs) {
  const state = ctx.shared.netherPearlPost ?? {}, level = require('./hunt-level')
  if (!hunt.arrived || hunt.arrived.revisited || !shelter.required(ctx) || typeof ctx.getBlock !== 'function' ||
      !Array.isArray(n.pearlHoles) || !(ctx.runtime.raw?.()?.health >= 18) || hunt.bare ||
      (n.pearlPost && (!n.pearlPost.ready || n.pearlPost.sealed || !n.pearlPost.mouth || pickups(hunt, n.pearlPost) >= 2)) ||
      level.ghastNear(ctx, at) || level.herdNear(ctx, at)) return null
  const bag = ctx.runtime.inventory?.()
  if (!bag?.known || bag.uncertain || ctx.shared.inventoryUncertain) return null
  const supply = require('./shelter-blocks').available(ctx)
  const spots = n.pearlHoles.filter(h => h?.mouth && far(h.mouth, at) >= 10 && far(h.mouth, at) <= HOLE_BACK_M &&
    h.mouth.y - at.y <= supply && !state.skip?.includes(h.key) && !state.groundBad?.includes([h.mouth.x, h.mouth.y, h.mouth.z].join()) &&
    pickups(hunt, h) >= 2 && usableHole(ctx.getBlock, h, true) &&
    !level.herdNear(ctx, h.mouth) && !level.ghastNear(ctx, h.mouth) &&
    mobs.filter(m => m.positionKnown !== false && Math.abs(m.position.y - h.mouth.y) <= 2 && far(m.position, h.mouth) <= 18).length >= 2)
  return spots.sort((a, b) => pickups(hunt, b) - pickups(hunt, a) || far(a.mouth, at) - far(b.mouth, at))[0] ?? null
}

// → a pending result while the hole is the hunt's step, null when there is no place for one (the hunt in the open).
async function step (ctx, n, at, { pending, hunt = {}, now = Date.now() }) {
  const state = ctx.shared ? ctx.shared.netherPearlPost ??= {} : {}
  const covered = shelter.required(ctx)
  const feet = ctx.getFeet(), getBlock = ctx.getBlock
  const walk = p => live(ctx) && ctx.hands.walk(center(p))
  const mobs = endermen(ctx, feet).filter(a => far(a.position, feet) <= RANGE)
  const mob = covered ? mobs.find(m => (!state.focus || state.focus.until <= now || state.focus.id === m.runtimeId) &&
    visibleStrike(getBlock, feet, m)) : mobs[0] ?? null
  const off = mob ? far(mob.position, feet) : Infinity
  // Which one stood in the sword's reach unseen, and where: from the log of 2027-01-01 14:29:44 JST (LOS_BLOCKED at 1.8 m)
  // nobody could tell a mob behind the side wall from one at the mouth.
  const hidden = covered && !mob ? mobs.find(m => far(m.position, feet) <= REACH) : null
  if (hidden && !(now - state.hiddenSaidAt < HIDDEN_SAY_MS)) {
    state.hiddenSaidAt = now
    const say = p => [p.x, p.y, p.z].map(v => Number(v).toFixed(1)).join(', ')
    ctx.log?.(`横穴: 剣の届く所のエンダーマン (${say(hidden.position)}) が遮られて見えません（足 ${say(feet)}・入口 ${n.pearlPost?.mouth ? say(n.pearlPost.mouth) : '-'}）`)
  }
  state.inside = Boolean(n.pearlPost?.ready && (same(at, n.pearlPost.cells.at(-1)) || covered && same(at, n.pearlPost.cells[0])))
  if (mob && off <= REACH && (!covered || (state.inside && shelter.enclosed(getBlock, n.pearlPost)))) {
    // The swing is refused while the fight itself holds the sword, or at ten health and under: counted, with the reason.
    // An enderman struck jumps away after a hit or two (live 10:41:14, 10:42:46, 10:43:31 JST: the same one, four
    // hits in three visits), so while it stays in reach it is struck again at once, BURST times a step.
    const hurt = state.hurt ??= {}
    // In reach: the place gives, whoever swings (the fight's own swings are not counted here).
    if (!covered) hunt.contactAt = now
    // A mob struck is immune for half a second (the game's hurt time): a blow inside it does nothing and wears the
    // sword. Live 2026-12-10 11:53:36-37 JST seven strikes 106-144 ms apart, the enderman gone after them.
    let last = -Infinity
    for (let i = 0; i < BURST && live(ctx); i++) {
      const wait = HURT_TIME_MS - (Date.now() - last)
      if (wait > 0) await (ctx.pause ?? sleep)(wait)
      if (!live(ctx)) break
      const here = i === 0 ? mob : endermen(ctx, ctx.getFeet()).find(a => a.runtimeId === mob.runtimeId)
      if (!here || far(here.position, ctx.getFeet()) > REACH || covered && !visibleStrike(getBlock, ctx.getFeet(), here)) break
      last = Date.now()
      try {
        await ctx.runtime.expeditionStrike(here, 'melee', { signal: ctx.signal })
        if (covered) {
          state.focus = { id: mob.runtimeId, until: now + ANGRY_MS }
          hunt.contactAt = now
        }
        hunt.swings = (hunt.swings ?? 0) + 1
        hurt[mob.runtimeId] = now
      } catch (error) {
        hunt.misses = (hunt.misses ?? 0) + 1
        hunt.missWhy = String(error?.message ?? error).slice(0, 40)
        break
      }
    }
    return pending(state.inside ? '横穴の奥から、入口に来たエンダーマンを剣で狙います' : '近づいたエンダーマンを剣で狙います')
  }
  const drawnAt = state.drawnAt ??= {}
  for (const id of Object.keys(drawnAt)) if (now - drawnAt[id] > ANGRY_MS) delete drawnAt[id]
  const comes = m => far(m.position, feet) > WALK_M || Math.abs(m.position.y - feet.y) < LEVEL_GAP
  const headOf = m => ({ ...m.position, y: m.position.y + HEAD })
  // Every look is noted for hunt-level (`hunt.lookAt`): a move right after one leaves the one drawn behind.
  const looked = async p => { const ok = await look(ctx, p); if (ok) hunt.lookAt = now; return ok }
  const sees = (p, m) => { const head = headOf(m); return clearLine(getBlock, { x: p.x + 0.5, y: p.y + 1.62, z: p.z + 0.5 }, head, cell(head)) }
  // One already struck is first among its kind: forty health is seven swings of a stone sword, and it is the same
  // enderman's that count.
  const hurt = state.hurt ??= {}
  for (const id of Object.keys(hurt)) if (now - hurt[id] > HURT_MS) delete hurt[id]
  const struck = list => [...list.filter(m => hurt[m.runtimeId]), ...list.filter(m => !hurt[m.runtimeId])]
  const order = [...struck(mobs.filter(comes)), ...struck(mobs.filter(m => !comes(m)))].filter(m => now - (drawnAt[m.runtimeId] ?? -Infinity) >= DRAW_MS)
  // A comer seen from where the Bot stands is looked at before anything is dug. Live 2026-12-10 11:16:44 JST: two
  // endermen stood 7 m off on the Bot's level, the four seconds of digging came first and both had jumped away;
  // 11:18:59 the look came 4 s after arriving beside one, it walked in and the fight killed it in 3.5 s (the first
  // pearl). The hole is dug between the looks.
  // Not with no armour worn but gold, or with health under EARLY_HEALTH: then the hole comes first. Live 2026-12-11
  // 11:16:04 JST, golden boots only, the look came before the hole, the enderman hit 4.46 five times in 6.6 s and
  // teleported between the swings, and the Bot died 25 s after it arrived.
  const armour = ctx.runtime.armor?.()
  const bare = armour?.known === true && !(armour.worn ?? []).some(p => /_(?:helmet|chestplate|leggings|boots)$/.test(p?.name ?? '') && !/golden_/.test(p?.name ?? ''))
  const early = !covered && !bare && !(Number(ctx.runtime.raw?.()?.health) < EARLY_HEALTH)
  if (!n.pearlPost?.ready && early) {
    const first = order.find(m => comes(m) && sees(at, m)) ?? null
    if (first && await looked(headOf(first))) {
      hunt.looks = (hunt.looks ?? 0) + 1
      hunt.draws = (hunt.draws ?? 0) + 1
      drawnAt[first.runtimeId] = now
      return pending('見えているエンダーマンを先に見つめて誘います（横穴はそのあいまに掘ります）')
    }
  }
  let post = n.pearlPost
  if (post?.ready && !stands(getBlock, post)) { ctx.log?.(`プレイヤーモード: エンダーマンを待つ横穴（${text(post.cells.at(-1))}）が崩れたため、場所を選び直します`); 
    post = null; delete n.pearlPost
    // Broken by a ghast that is still about: under a lid here, not out to another wall in its sight (ghast-pit.js).
    const lidded = covered ? await require('./ghast-pit').enter(ctx, n, { now }) : null
    if (lidded) return pending(lidded)
  }
  // A hole dug before the view was asked of its mouth (or whose view was shut since) is chosen again.
  if (post?.ready && !post.sealed && openRays(getBlock, post.mouth) < VIEW_RAYS) { ctx.log?.(`プレイヤーモード: エンダーマンを待つ横穴（入口 ${text(post.mouth)}）からは開けた所が見えないため、場所を選び直します`); state.skip = [...(state.skip ?? []), post.key].slice(-20); post = null; delete n.pearlPost }
  if (!post) {
    if (state.ground && hunt.arrived?.revisited) {
      const prior = n.pearlHoles?.find(h => h.key === hunt.arrived.revisited && same(h.mouth, state.ground))
      const level = require('./hunt-level')
      if (prior && (!usableHole(getBlock, prior, true) || level.herdNear(ctx, prior.mouth) || level.ghastNear(ctx, prior.mouth))) {
        delete state.ground
        delete state.groundTries
        return pending('横穴の状態か周囲の敵が変わったため、手前で待ち伏せ場所を探し直します')
      }
    }
    // On the way to open ground (below): there the hole is looked for again.
    if (state.ground) {
      // Reached only on the cell itself, whose view was what chose it: live 2026-12-11 03:29:02-03:29:19 JST the Bot
      // stood 1 m from the floor it was sent to, still shut in, and the same floor was chosen again 47 times in 17 s.
      if (same(at, state.ground)) { delete state.ground; delete state.groundTries; delete state.restUntil }
      else if (far(center(state.ground), feet) <= 2.5) {
        state.groundTries = (state.groundTries ?? 0) + 1
        if (state.groundTries <= GROUND_TRIES && await walk(state.ground)) return pending(`横穴を掘れる、開けた所（${text(state.ground)}）へ移ります`)
        state.groundBad = [...(state.groundBad ?? []), `${state.ground.x},${state.ground.y},${state.ground.z}`].slice(-20)
        delete state.ground
        delete state.groundTries
      } else {
        const hop = await require('./place-approach').approach(ctx, at, state.ground, { name: '開けた森の床', alive: () => live(ctx), now, upTo: 2 })
        if (hop !== null) return pending(`横穴を掘れる、開けた所（${text(state.ground)}）へ移ります`)
        state.groundBad = [...(state.groundBad ?? []), `${state.ground.x},${state.ground.y},${state.ground.z}`].slice(-20)
        delete state.ground
        delete state.groundTries
      }
    }
    if (state.restUntil > now) return null
    // A hole made before, standing and seeing out, is used again from its mouth (`nether.pearlHoles`).
    const skipped = new Set(state.skip ?? [])
    const holes = (Array.isArray(n.pearlHoles) ? n.pearlHoles : []).filter(h => h?.mouth && Array.isArray(h.cells) && !skipped.has(h.key))
    const usable = h => usableHole(getBlock, h, covered)
    const kept = holes.find(h => far(center(h.mouth), feet) <= 2.5 && usable(h))
    const found = kept ? null : site(getBlock, feet, { skip: state.skip ?? [], mobs: covered ? mobs : null }) ??
      (covered && !require('./hunt-level').ghastNear(ctx, feet) && !require('./hunt-level').herdNear(ctx, feet)
        ? shelter.plan(ctx, n, mobs, state.skip ?? [], openRays) : null)
    if (kept) {
      post = n.pearlPost = { mouth: kept.mouth, cells: kept.cells, key: kept.key, ready: true }
      ctx.log?.(`プレイヤーモード: 前に掘った横穴（奥 ${text(kept.cells.at(-1))}）をもう一度使って、エンダーマンを待ちます`)
    } else if (!found) {
      // Back to a hole of an earlier wait within HOLE_BACK_M before open ground: live 2026-12-11 13:17-13:26 JST the
      // Bot waited at (1932, 64, 1838) with no wall within 10 m, 10 m from the hole that had given the fifth pearl.
      const level = require('./hunt-level')
      // Just after a move to the endermen's level only a hole by the arrival is gone back to: live 2026-12-11
      // 15:01:37-15:01:38 JST the Bot came down 32 levels to one walking 16 m off, and went at once to a hole 31 m off
      // and 8 higher.
      const fresh = now - (hunt?.level?.arrivedAt ?? -Infinity) < GROUND_HOLD_MS
      const nearBy = h => !fresh || (far(center(h.mouth), feet) <= FRESH_BACK_M && Math.abs(h.mouth.y - feet.y) <= FRESH_BACK_DY)
      // Give a small detour to a verified pickup site. Only credit the
      // recent inventory-backed spots, never sightings or attempted hits.
      const cost = h => {
        const gains = covered ? pickups(hunt, h) : 0
        return far(center(h.mouth), feet) - Math.min(gains, 2) * 4
      }
      const back = holes.filter(h => far(center(h.mouth), feet) <= HOLE_BACK_M && nearBy(h) && !(state.groundBad ?? []).includes(`${h.mouth.x},${h.mouth.y},${h.mouth.z}`) && usable(h) && !level.herdNear(ctx, h.mouth) && !level.ghastNear(ctx, h.mouth))
        .sort((a, b) => cost(a) - cost(b))[0]
      if (back) {
        state.ground = { ...back.mouth }
        ctx.log?.(`プレイヤーモード: 前に掘った横穴（入口 ${text(back.mouth)}・${Math.round(far(center(back.mouth), feet))}m）へ戻って待ちます`)
        return pending(`前に掘った横穴（${text(back.mouth)}）へ戻ります`)
      }
      // Shut in (the tunnel's mouth, live 2026-12-11 01:57-02:01 JST: no direction open 12 m from the exit), the Bot
      // goes to the nearest received floor with a wide view before it waits in the open.
      const shut = openRays(getBlock, at) < VIEW_RAYS
      // One that can come close by is looked at first, from a cell near the feet that sees it: live 2026-12-11
      // 03:24:34 JST the Bot came out at (1918, 85, 1867) with three endermen about (the nearest 9 m off, 3 below), and
      // walked 18 m off to open ground a second later; by 03:26 the nearest was 24-36 m off and none was drawn.
      const close = shut && early ? order.filter(m => comes(m) && far(m.position, feet) <= NEAR_HOLD_M) : []
      if (close.length) {
        const spot = lookout(getBlock, { mouth: at, cells: [] }, close, sees, state.badSpots ?? [])
        if (spot) {
          if (await walk(spot)) return pending(`近くのエンダーマンが見える所（${text(spot)}）へ出て見つめます`)
          state.badSpots = [...(state.badSpots ?? []), `${spot.x},${spot.y},${spot.z}`].slice(-30)
        }
      }
      // Not just after hunt-level brought the Bot to the endermen's level: that walk is undone by this one (live
      // 2026-12-11 13:21:43 JST, 0.5 s after the arrival at (1913, 95, 1867), back to the floor just waited on).
      const justMoved = now - (hunt?.level?.arrivedAt ?? -Infinity) < GROUND_HOLD_MS
      // A previous arrival may still be inside the staircase. Finish
      // its short exit without undoing the move to this forest level.
      const blind = covered && openRays(getBlock, at, 4) < 2
      let ground = shut && (!justMoved || blind) ? openGround(getBlock, at, state.groundBad ?? [], justMoved) : null
      if (ground && require('./hunt-level').ghastNear(ctx, ground)) ground = null
      // Not into a herd of hoglins: live 2026-12-11 12:59:53-13:00:03 JST the walk to open ground (1887, 56, 1869) met
      // three, health 19.25 → 2.63 in 9.4 s.
      if (ground && require('./hunt-level').herdNear(ctx, ground)) {
        state.groundBad = [...(state.groundBad ?? []), `${ground.x},${ground.y},${ground.z}`].slice(-20)
        ctx.log?.(`プレイヤーモード: 見通しのよい森の床（${text(ground)}）の近くにホグリンの群れがいるため、そこへは移りません`)
        ground = null
      }
      if (ground) {
        state.ground = ground
        ctx.log?.(`プレイヤーモード: ここ（${text(at)}）からは開けた所が見えないため、見通しのよい森の床（${text(ground)}・${Math.round(far(center(ground), feet))}m）へ移ります`)
        return pending(`横穴を掘れる、開けた所（${text(ground)}）へ移ります`)
      }
      state.restUntil = now + REST_MS
      ctx.log?.(covered ? 'プレイヤーモード: 安全な横穴をまだ作れないため、森の床と周囲の壁を調べます' : `プレイヤーモード: エンダーマンを待つ横穴を掘れる壁が ${SEARCH_M}m 以内にないため、開けた所で誘います（足 ${text(at)}）`)
      return null
    }
    if (!kept) post = n.pearlPost = found.build ? found : { mouth: found.mouth, cells: found.cells, key: found.key, ready: false }
    if (!kept) ctx.log?.(`プレイヤーモード: エンダーマンを待つ横穴を${post.build ? '囲って作ります' : '掘ります'}（入口 ${text(post.mouth)}・奥 ${text(post.cells.at(-1))}・高さ 2・奥行き ${DEPTH}）`)
  }
  // A ready hole in use is kept among the holes too (one made before the list was kept is added here).
  if (post.ready && !(n.pearlHoles ?? []).some(h => h.key === post.key)) n.pearlHoles = [...(Array.isArray(n.pearlHoles) ? n.pearlHoles : []), { mouth: post.mouth, cells: post.cells, key: post.key }].slice(-HOLES)
  const end = post.cells.at(-1)
  const failed = (why, abandon = false) => {
    post.tries = (post.tries ?? 0) + 1
    if (!abandon && post.tries < TRIES) return pending('エンダーマンを待つ横穴の作業をやり直します')
    state.skip = [...(state.skip ?? []), post.key].slice(-20)
    delete n.pearlPost
    ctx.log?.(`プレイヤーモード: エンダーマンを待つ横穴（入口 ${text(post.mouth)}）を${abandon ? '離れて' : ' ' + TRIES + ' 回作れなかったため'}、別の壁を探します（${why}）`)
    return pending('エンダーマンを待つ横穴の場所を選び直します')
  }
  if (!post.ready) {
    if (post.build) {
      const part = await shelter.build(ctx, n, post, at, { walk, failed, pending })
      if (part) return part
    }
    for (let i = 0; i < post.cells.length; i++) {
      const c = post.cells[i]
      for (const p of [{ ...c, y: c.y + 1 }, c]) {
        if (isAir(getBlock(p.x, p.y, p.z))) continue
        const from = i === 0 ? post.mouth : post.cells[i - 1]
        if (!same(at, from)) return await walk(from) ? pending('エンダーマンを待つ横穴を掘る場所へ行きます') : failed(String(ctx.hands.why?.() ?? '歩けません').slice(0, 60))
        if (ctx.hands.canMine && !ctx.hands.canMine(p) && !(await ctx.hands.pick(p) && ctx.hands.canMine(p))) return failed(String(ctx.hands.reason?.(p) ?? '掘れません').slice(0, 60))
        if (!await ctx.hands.pick(p) || !await ctx.hands.mine(p)) return failed(String(ctx.hands.why?.() ?? ctx.hands.reason?.(p) ?? '掘れません').slice(0, 60))
        return pending('エンダーマンを待つ横穴を掘ります')
      }
    }
    if (covered && !shelter.enclosed(getBlock, post)) return failed('壁と屋根の受信を待ちます')
    post.ready = true
    delete post.tries
    n.pearlHoles = [...(Array.isArray(n.pearlHoles) ? n.pearlHoles : []).filter(h => h.key !== post.key), { mouth: post.mouth, cells: post.cells, key: post.key }].slice(-HOLES)
    ctx.log?.(`プレイヤーモード: エンダーマンを待つ横穴ができました（奥 ${text(end)}）。ここから誘って、入口に来た個体を剣で倒します`)
  }
  const inside = same(at, end)
  const goIn = async why => {
    if (!inside) return await walk(end) ? pending('エンダーマンを待つ横穴の奥へ入ります') : failed(String(ctx.hands.why?.() ?? '歩けません').slice(0, 60))
    return pending(why)
  }
  // The watch is kept at the mouth, where the view is wide: from the hole's end only what stands straight before it
  // is seen. Live 2026-12-10 11:13-11:22 JST endermen were about (21 sightings in five minutes) and from the end
  // none was in sight for three minutes at a time; the one kill came from a look given outside. The end is for the
  // moments after a look, for an enderman near by, for low health and for a ghast about.
  const shooter = () => shooterNear(ctx, post, state, now)
  // A mouth laid shut for a heal (hole-heal.js) is opened again first.
  const opening = post.sealed ? await require('./hole-heal').unseal(ctx, post, { shot: shooter(), now }) : null
  if (opening) return pending(opening)
  // The hole's cells, for the cover (player-cover.js): shot at in them, the Bot lays a wall and does not walk out.
  state.cells = post.cells
  if (covered) {
    // A ghast with a clear line to the hole: the mouth is shut before it fires.
    if (!post.sealed && same(at, end) && ghastSees(ctx, post, sees)) {
      const shut = await require('./hole-heal').shutFromGhast(ctx, post, at)
      if (shut) return pending(shut)
    }
    state.inside = post.cells.some(c => same(c, at))
    return shelter.watch(ctx, post, state, at, { now, hunt, order, comes, sees, headOf, looked, walk, goIn, pending, shot: shooter(), failed })
  }
  const watch = async (out, into) => {
    const health = ctx.runtime.raw?.()?.health
    if (Number.isFinite(health) && health <= LOW_HEALTH || shooter()) return goIn(into)
    if (!same(at, post.mouth)) return await walk(post.mouth) ? pending('エンダーマンを見張るため横穴の入口へ出ます') : goIn(into)
    return pending(out)
  }
  if (!mob) return watch('横穴の入口で、エンダーマンが現れるのを見張ります', '横穴の奥で、エンダーマンが現れるのを待ちます')
  // Which one the look is for. An enderman looked at takes the Bot for its target for 25 seconds: within WALK_M it
  // walks to it, and from farther it jumps to it (the game's own data: follow range 32, teleport to a target beyond
  // 16, look radius 64). So one far off comes whatever its level, and one near comes only if it is on the Bot's
  // level: live 2026-12-10 10:01-10:03 JST all four looks went to the nearest, 11 m off and 9 below the ledge, and
  // none came, while others stood 23 to 43 m off. Those that can come are first, nearest first; each is looked at
  // once in DRAW_MS. The look is given from the end when its head is seen from there, else from the mouth, and
  // after a look from the mouth the Bot is at the end for DRAW_MS (the one drawn may land beside the mouth).
  const fromEnd = order.find(m => sees(end, m)) ?? null
  const resting = now - (state.lookedAt ?? -Infinity) < DRAW_MS
  // On watch at the mouth the look is given from there, to the first in order that is seen.
  const fromMouth = resting ? null : order.find(m => sees(post.mouth, m)) ?? null
  // Under fire only the end's view is used: nothing is looked at from the mouth.
  const shot = shooter()
  const onWatch = !shot && same(at, post.mouth) && fromMouth
  // Under fire an enderman close to the mouth on the Bot's level is still looked at from the mouth, a step out and
  // back: it walks in, and the fight is at the hole. Live 2026-12-11 03:05:36-03:07:00 JST the Bot hid at the end
  // from two ghasts while an enderman came to 4 m of it on its level; it was in the end's view for 0.1 s and walked
  // off (43 m by 03:06:56).
  const health = ctx.runtime.raw?.()?.health
  const close = shot && !fromEnd && !resting && !(Number.isFinite(health) && health <= LOW_HEALTH)
    ? order.find(m => far(m.position, center(post.mouth)) <= CLOSE_M && Math.abs(m.position.y - post.mouth.y) < LEVEL_GAP && sees(post.mouth, m)) ?? null
    : null
  const target = onWatch ? fromMouth : fromEnd ?? (shot ? close : fromMouth)
  if (!target && shot) return goIn('横穴の奥で、撃ってくる相手から隠れてエンダーマンを待ちます')
  // Endermen about, none on a clear line from the hole for BLIND_MS: a look from a cell near the mouth that sees one,
  // and back into the hole. Live 2026-12-11 01:31-01:39 JST one to three endermen stood 14-41 m off in 21 of 23
  // tallies and none was looked at (the look count stood at 89): the hole in the wall sees a narrow cone.
  if (!target && order.length && !resting) {
    state.blindSince ??= now
    const here = order.find(m => sees(at, m))
    if (here && !same(at, end) && !same(at, post.mouth)) {
      if (await looked(headOf(here))) { hunt.looks = (hunt.looks ?? 0) + 1; if (comes(here)) hunt.draws = (hunt.draws ?? 0) + 1; drawnAt[here.runtimeId] = now; state.lookedAt = now }
      delete state.blindSince
      return pending('横穴の外から見えるエンダーマンを見つめて誘います（来たら横穴の奥へ入ります）')
    }
    if (now - state.blindSince >= BLIND_MS) {
      const spot = lookout(getBlock, post, order, sees, state.badSpots ?? [])
      if (spot) {
        if (await walk(spot)) return pending(`エンダーマンが見える所（${text(spot)}）へ出て見つめます`)
        state.badSpots = [...(state.badSpots ?? []), `${spot.x},${spot.y},${spot.z}`].slice(-30)
      }
      state.blindSince = now
    }
  } else if (target || !order.length) delete state.blindSince
  if (!target) {
    // Measured from the mouth, as the shooters are: from the feet one 10 m off was in and out with each step.
    const offMouth = mob ? far(mob.position, center(post.mouth)) : Infinity
    if (offMouth <= IN_M || resting) return goIn(offMouth <= IN_M ? '横穴の奥で、エンダーマンが入口へ来るのを待ちます' : '横穴の奥で、見つめたエンダーマンが来るのを待ちます')
    return watch('横穴の入口で、見通せる所へエンダーマンが来るのを見張ります', '横穴の奥で、見通せる所へエンダーマンが来るのを待ちます')
  }
  const stand = !onWatch && fromEnd ? end : post.mouth
  if (!same(at, stand)) { await walk(stand); return pending('エンダーマンを見通せる所へ出ます') }
  if (await looked(headOf(target))) {
    hunt.looks = (hunt.looks ?? 0) + 1
    if (comes(target)) hunt.draws = (hunt.draws ?? 0) + 1
    drawnAt[target.runtimeId] = now
    if (stand !== end) state.lookedAt = now
  }
  return pending('エンダーマンを見つめて誘います（来たら横穴の奥へ入ります）')
}

// The hole is let go (a move elsewhere): a ready one is kept among the holes first. Live 2026-12-11 13:39:38-13:40:03
// JST hunt-level let the hole (1924, 78, 1838) go before the step that would have kept it ran.
function leave (n) {
  const post = n?.pearlPost
  if (post?.ready && post.mouth && Array.isArray(post.cells) && !(n.pearlHoles ?? []).some(h => h.key === post.key)) n.pearlHoles = [...(Array.isArray(n.pearlHoles) ? n.pearlHoles : []), { mouth: post.mouth, cells: post.cells, key: post.key }].slice(-HOLES)
  if (n) delete n.pearlPost
}

module.exports = { leave, prepareReturn, provenHole, step, site, stands, openRays, openGround, CLOSE_M, DEPTH, SEARCH_M, IN_M, DRAW_MS, WALK_M, RANGE, REACH, BURST, TRIES, REST_MS }
