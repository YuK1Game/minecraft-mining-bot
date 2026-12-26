'use strict'

const { walkableCells } = require('./player-drops')
const { cell, center, distance, floor, air, live, pending } = require('./dragon-nether-portal')
const { wrap } = require('../common/work-spans')
const { predictedFortresses } = require('./nether/fortress-seed')
const { tunnelStep, reopen, FORTRESS_Y } = require('./nether/fortress-tunnel')
const { site: blazePlace, inSight: blazeInSight } = require('./nether/blaze-site')
const blazeSpawner = require('./nether/blaze-spawner')
const { approach } = require('./nether/place-approach')
const { tunnelBack } = require('./nether/tunnel-return')
const { wanted: dropWanted } = require('./nether/drop-wait')

const sectors = p => [Math.floor(p.x / 8), Math.floor(p.y / 5), Math.floor(p.z / 8)].join(',')
const same = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z
const nearby = (ctx, radius) => ctx.runtime.host().entities.nearby(ctx.where(), { kind: 'all', radius })
  .filter(a => a.dimension === 'nether' && a.alive !== false && a.positionKnown === true && a.position)
const blockAt = (ctx, p) => ctx.getBlock(p.x, p.y, p.z)
const directions = [[1, 0], [0, 1], [-1, 0], [0, -1]]
const isBrick = b => b?.known === true && /^minecraft:nether_bricks?$/.test(b.name)
const danger = b => !b?.known || /lava|fire|magma|gravel/.test(b.name) || b.extra?.length

// Inspect only received block samples. A connected mass of bricks guides
// exploration; it is never counted as a kill or an item acquisition.
const findBricks = wrap('dragon-nether.fortress', (getBlock, from) => {
  let best = null
  for (let x = from.x - 20; x <= from.x + 20; x += 2) for (let z = from.z - 20; z <= from.z + 20; z += 2) for (let y = from.y - 8; y <= from.y + 8; y++) {
    if (!isBrick(getBlock(x, y, z)) || !isBrick(getBlock(x + 1, y, z)) || !isBrick(getBlock(x, y, z + 1))) continue
    const p = { x, y, z }
    if (!best || distance(from, p) < distance(from, best)) best = p
  }
  return best
})

function reachable (ctx) {
  return [...walkableCells(ctx.where(), ctx.getBlock, ctx.runtime.host().world.revision?.()).values()]
}

function recordStep (nether, pos) {
  const route = nether.route ??= []
  const old = route.findIndex(p => same(p, pos))
  if (old >= 0) route.splice(old + 1)
  else if (!route.length || distance(pos, route.at(-1)) >= 3) route.push(pos)
}

// Any distance: the third death came 100 m out, where 32 m did not reach (live 2026-12-07 19:01:45-19:02:03 JST).
const GATE_YIELD_MS = 5000
// The fight gives way only to a walk that can end at the gate, and only while that walk goes. From the blazes'
// spawner, 650 m off, the same yield took the sword away three times: 「体力の回復を先にします」, the walk toward the
// gate refused (「No safe route found」), and a wither skeleton at 1.0 m or a blaze at 1.1 m struck four times in three
// seconds with no swing in answer (live 2026-12-10 05:22:43, 05:42:12 and 05:49:25 JST, health 11.3 → 0 in the last).
// Farther than GATE_YIELD_M the fight keeps its turn; nearer, a walk the hands refuse gives the yield back at once.
const GATE_YIELD_M = 128
const gateYields = (feet, gate) => !!feet && !!gate && Math.hypot(feet.x - gate.x, feet.y - gate.y, feet.z - gate.z) <= GATE_YIELD_M
const DELTA_FLOOR = /^minecraft:(?:basalt|polished_basalt|smooth_basalt|blackstone|magma)$/, DELTA_PENALTY = 24
const VISIT_CAP = 4, VISIT_M = 8 // toward a place: a sector walked before costs at most 32 m of detour
const ROUND_M = 24 // at the place: the round the walk keeps to before it widens

async function walkTo (ctx, p) {
  return live(ctx) && await ctx.hands.walk(center(p))
}

// A walk back that does not move says why the hands refused it, once every STUCK_SAY_MS: burning at (1910, 71, 2122)
// the Bot answered 「記録済みの退路をゲートまで戻ります」 for six seconds without a step and died, with no reason
// in the log (live 2026-12-10 00:56:26-00:56:32 JST).
const STUCK_SAY_MS = 10000
async function walkBack (ctx, p, what) {
  if (await walkTo(ctx, p)) return true
  const shared = ctx.shared
  require('./nether/fight-yield').back(shared)
  if (shared && Date.now() - Number(shared.netherWalkBackSaidAt ?? 0) >= STUCK_SAY_MS) {
    shared.netherWalkBackSaidAt = Date.now()
    const at = cell(ctx.getFeet())
    ctx.log?.(`プレイヤーモード: ${what}（${p.x}, ${p.y}, ${p.z}）へ歩けませんでした（足 ${at.x}, ${at.y}, ${at.z}・${String(ctx.hands?.why?.() ?? '理由不明').slice(0, 120)}）`)
  }
  return false
}

const HOT = /lava|fire|magma/
const HOT_AT = [[0, -2, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [1, -1, 0], [-1, -1, 0], [0, -1, 1], [0, -1, -1]]
const hot = (ctx, p) => HOT_AT.some(([dx, dy, dz]) => HOT.test(ctx.getBlock(p.x + dx, p.y + dy, p.z + dz)?.name ?? ''))

// Walks back refused in a row to the same cell (`nether.backFail`). The cell is taken for shut after BACK_TRIES of
// them over BACK_MS: what holds the input for a few seconds (a fire, a fight, a knock) refuses a walk too, three times
// in a second.
const BACK_TRIES = 3
const BACK_MS = 15000
const cellKey = p => `${p.x},${p.y},${p.z}`
function refused (nether, p, now = Date.now()) {
  const same = nether.backFail?.cell === cellKey(p)
  nether.backFail = { cell: cellKey(p), tries: (same ? nether.backFail.tries : 0) + 1, since: same ? nether.backFail.since : now }
}
const shut = (nether, p, now = Date.now()) => nether.backFail?.cell === cellKey(p) && nether.backFail.tries >= BACK_TRIES && now - nether.backFail.since >= BACK_MS

async function retrieve (ctx, nether, drops, cover = null) {
  if (!drops.length) return null
  const candidates = reachable(ctx)
  for (const drop of drops) {
    const stand = candidates.find(p => Math.abs(p.x + 0.5 - drop.position.x) < 1.2 && Math.abs(p.z + 0.5 - drop.position.z) < 1.2 && Math.abs(p.y - drop.position.y) <= 0.8 &&
      (!cover || cover.pickupStep(p)))
    if (!stand || !dropWanted(ctx, drop)) continue
    if (await walkTo(ctx, cover ? cover.pickupStep(stand) : stand)) recordStep(nether, cell(ctx.getFeet()))
    return pending('足場のあるドロップに近づき、持ち物の受信で回収を確認します')
  }
  return null
}

async function returnAlongRoute (ctx, nether) {
  const at = cell(ctx.getFeet()), route = nether.route ??= []
  while (route.length && distance(route.at(-1), at) < 1.8) route.pop()
  if (distance(at, nether.gate) <= 6) { delete nether.tunnelBack; delete nether.backFail; return null }
  // Hurt on the way back: the fight gives way to the walk back for a few seconds (combat-coordinator.js
  // `yieldToGate`). By the gate's magma cubes the walk waited for each fight and the Bot died 20 m from the portal
  // (live 2026-12-07 18:34:57-18:35:42 JST, 「記録済みの退路をゲートまで戻ります」 six times, health 10.2 → 0).
  const health = ctx.runtime?.raw?.()?.health
  if (ctx.shared && Number.isFinite(health) && health <= 12 && gateYields(at, nether.gate)) require('./nether/fight-yield').give(ctx.shared, GATE_YIELD_MS)
  const choices = reachable(ctx)
  // A crumb is removed only after reaching it. On reconnect or a knockback,
  // reconnect to a received reachable segment nearer the gate.
  for (let i = 0; i < route.length; i++) {
    if (distance(route[i], at) > 13) continue
    if (!choices.some(p => same(p, route[i]))) continue
    const target = route[i]
    if (await walkBack(ctx, target, '記録済みの退路')) { route.splice(i); delete nether.backFail; delete nether.tunnelBack?.join } else {
      // A crumb whose walk stays refused is let go: the next one, or the tunnel's own way below.
      refused(nether, target)
      if (shut(nether, target)) { route.splice(i, 1); delete nether.backFail }
    }
    return pending('記録済みの退路をゲートまで戻ります')
  }
  // No walk, or one the hands refused: the yield is given back (the enemy beside the Bot is the fight's).
  const stood = () => require('./nether/fight-yield').back(ctx.shared)
  // Not a cell beside or over fire or lava: the cell nearest the gate from the forest's ledge, (1934, 70, 1807), stood
  // on one block over a fire, and the Bot had burned to death a block from it (live 2026-12-10 06:22:39 JST).
  const nearer = aim => choices.filter(p => distance(p, aim) < distance(at, aim) - 1 && !hot(ctx, p)).sort((a, b) => distance(a, aim) - distance(b, aim))[0]
  // With no crumb in reach the Bot's own tunnel is the way, by the tunnel's own rule (nether/tunnel-return.js): the
  // dug cells as a graph, not the straight line to the gate.
  const under = await tunnelBack(ctx, nether, at, { pending, walk: p => walkTo(ctx, p), alive: () => live(ctx), nearer })
  if (under) { if (same(cell(ctx.getFeet()), at)) stood(); return under }
  if (route.length && distance(route.at(-1), at) <= 15) { if (await walkTo(ctx, route.at(-1))) return pending('足元と、確認済みの帰路への合流点を照合しています'); stood() }
  // No crumb to join: the received safe cells are walked toward the gate itself. Burning 8 m from the portal, the
  // Bot answered 「足元と、確認済みの帰路への合流点を照合しています」 and stood 14 s until it died (live 2026-12-08
  // 09:52:53-09:53:17 JST, (1940, 74, 1454), gate (1932, 73, 1456); the tunnel steps had left no crumb there).
  const gate = nether.gate
  // Each walk here ends nearer the gate than it began, so this rule alone does not turn back. A cell whose walk
  // stays refused, or no cell nearer at all, and the way is the route that digs, stacks and lays a floor
  // (nether/place-approach.js, user 2026-11-18), which rests by its own count.
  const toward = nearer(gate)
  if (toward && !shut(nether, toward)) {
    if (await walkBack(ctx, toward, 'ゲートへ向かう安全なマス')) { delete nether.backFail; delete nether.tunnelBack?.join } else refused(nether, toward)
    return pending('帰路の記録がないため、受信済みの安全なマスをたどってゲートへ戻ります')
  }
  if (!choices.length && await walkTo(ctx, gate)) return pending('帰路の記録がないため、ゲートへ直接戻ります')
  const hop = await approach(ctx, at, gate, { name: 'ネザーのゲート', alive: () => live(ctx) })
  if (hop === true) delete nether.backFail
  else stood()
  if (hop !== null) return pending('帰路の記録がないため、掘る・積む・足場を置く道でゲートへ近づきます')
  delete nether.backFail
  return pending('足元と、確認済みの帰路への合流点を照合しています')
}

async function retreatFromFlyer (ctx, nether, flyers) {
  if (!flyers?.length || !live(ctx)) return null
  const at = cell(ctx.getFeet()), route = nether.route ?? [], choices = reachable(ctx)
  if (!choices.length) return null
  const minDist = p => Math.min(...flyers.map(f => distance(p, f.position)))
  const hereDist = minDist(at)
  // Prefer stepping back along the recorded safe route; otherwise pick the
  // reachable safe cell that puts a roof or distance between us and the flying
  // shooter. walkableCells already excludes lava, fire, magma and unreceived terrain.
  const back = route.slice().reverse().find(p => distance(p, at) >= 2 && distance(p, at) <= 13 && choices.some(q => same(q, p)) && (minDist(p) >= hereDist - 0.5 || floor(ctx.getBlock(p.x, p.y + 2, p.z))))
  if (back && await walkTo(ctx, back)) {
    const i = route.findIndex(p => same(p, back))
    if (i >= 0) route.splice(i + 1)
    return pending('飛んでいる敵の攻撃を避け、記録した退路へ下がります')
  }
  const safe = choices
    .filter(p => !same(p, at) && distance(p, at) >= 1.5 && distance(p, at) <= 10)
    .map(p => ({ p, gain: minDist(p) - hereDist, roof: floor(ctx.getBlock(p.x, p.y + 2, p.z)) ? 1 : 0 }))
    .filter(c => c.roof > 0 || c.gain >= 1.5)
    .sort((a, b) => b.roof - a.roof || b.gain - a.gain)[0]
  if (safe && await walkTo(ctx, safe.p)) {
    recordStep(nether, cell(ctx.getFeet()))
    return pending('飛んでいる敵の攻撃を避け、安全なマスへ下がります')
  }
  return null
}

async function tunnel (ctx, nether, at) {
  const dirs = directions.slice()
  const goal = nether.fortress ?? nether.fortressGuess ?? nether.heading
  if (goal) dirs.sort(([x, z], [u, v]) => (u - x) * (goal.x - at.x) + (v - z) * (goal.z - at.z))
  for (const [dx, dz] of dirs) {
    const x = at.x + dx, z = at.z + dz
    const low = ctx.getBlock(x, at.y, z), high = ctx.getBlock(x, at.y + 1, z)
    if (danger(low) || danger(high) || !floor(ctx.getBlock(x, at.y - 1, z))) continue
    if (![low, high].every(b => air(b) || b.name === 'minecraft:netherrack')) continue
    const y = high.name === 'minecraft:netherrack' ? at.y + 1 : low.name === 'minecraft:netherrack' ? at.y : null
    if (y === null) continue
    if (directions.some(([sx, sz]) => danger(ctx.getBlock(x + sx, y, z + sz))) || danger(ctx.getBlock(x, y + 1, z))) continue
    if (!live(ctx) || !await ctx.hands.pick({ x, y, z })) break
    if (await ctx.hands.mine({ x, y, z })) nether.tunnelStep = { x, y: at.y, z }
    return pending('足元と溶岩を確認し、ネザーラックに高さ2の退路を掘ります')
  }
  return null
}

function fortressGuess (ctx, nether, at) {
  if (nether.fortress) return null
  const tried = nether.fortressGuessesTried ??= []
  const current = nether.fortressGuess
  // Not while the tunnel under it still climbs toward it (nether/fortress-tunnel.js): the guess is judged from the top.
  const climbing = nether.fortressTunnel && !nether.fortressTunnel.done && current && nether.fortressTunnel.goal.x === current.x && nether.fortressTunnel.goal.z === current.z
  if (current && !climbing && Math.hypot(current.x - at.x, current.z - at.z) <= 24) { tried.push({ x: current.x, z: current.z }); delete nether.fortressGuess }
  if (!nether.fortressGuess) {
    let seed = null
    try { seed = ctx.runtime.host?.()?.meta?.startGame?.seed ?? null } catch { seed = null }
    // Nearest to where the Bot stands when the guess is made; kept until reached.
    const next = predictedFortresses(seed, at, 6).find(p => !tried.some(t => t.x === p.x && t.z === p.z))
    if (!next) return null
    nether.fortressGuess = { x: next.x, y: FORTRESS_Y, z: next.z }
  }
  // Only X/Z come from the prediction. A saved guess may still carry
  // the height of the gateway where it was computed.
  return { ...nether.fortressGuess, y: FORTRESS_Y }
}

async function survey (ctx, nether, objective = 'blaze') {
  const at = cell(ctx.getFeet())
  recordStep(nether, at)
  if (nether.tunnelStep) {
    const p = nether.tunnelStep
    if (distance(p, at) <= 2 && !same(p, at)) {
      const head = { ...p, y: p.y + 1 }
      const wall = [head, p].find(q => blockAt(ctx, q)?.name === 'minecraft:netherrack')
      if (wall && ctx.hands.canMine(wall)) {
        if (live(ctx) && await ctx.hands.pick(wall)) await ctx.hands.mine(wall)
        return pending('足元に床を残し、横穴の残り1マスを掘ります')
      }
      if (air(blockAt(ctx, head)) && air(blockAt(ctx, p)) && floor(ctx.getBlock(p.x, p.y - 1, p.z)) && await walkTo(ctx, p)) {
        recordStep(nether, cell(ctx.getFeet()))
        delete nether.tunnelStep
        return pending('掘り終えた横穴を1歩進みます')
      }
    }
    delete nether.tunnelStep
  }
  const sector = sectors(at), visits = nether.visits ??= {}
  if (!nether.fortress && nether.scanned !== sector) {
    nether.fortress = findBricks(ctx.getBlock, at)
    nether.scanned = sector
  }
  // With no bricks seen yet, the walk goes toward where the seed puts the nearest fortress (nether/fortress-seed.js):
  // the fixed heading two thousand blocks east went away from it (live 2026-12-07 01:34-01:46 JST, the seed's
  // nearest fortress about 650 blocks south). Reached without bricks, the guess is dropped for the next one.
  const guess = fortressGuess(ctx, nether, at)
  // The blazes' spawner, once one is read in what was received, is where the hunt goes and waits (nether/blaze-spawner.js).
  const spawner = objective === 'blaze' && blazeSpawner.look(ctx, nether, at) ? blazeSpawner.place(ctx, nether) : null
  // A blaze in sight comes before the bricks, one seen on an earlier walk after them: blazes follow the Bot far from
  // their fortress, and the last place of one (1901, 64, 2095, by the fire the Bot died in at 00:56 JST on
  // 2026-12-10) lay 75 m west of the bricks at (1976, 69, 2105).
  const blazeNow = objective === 'blaze' && blazeInSight(nether) ? blazePlace(nether) : null
  const goal = objective === 'magma' ? null : objective === 'piglin' ? nether.piglinSite ?? null : objective === 'wart' ? nether.fortress ?? guess : spawner ?? blazeNow ?? nether.fortress ?? blazePlace(nether) ?? guess
  // A blaze in sight and the spawner are walked right up to: the sword reaches three blocks, and from four to seven
  // of a blaze the walk had no place to go to and went on along `heading`.
  const upTo = goal && (goal === spawner || goal === blazeNow) ? 3 : 7
  const target = goal && distance(at, goal) > upTo ? goal : null
  // The fortress is reached under the ground, not across it (nether/fortress-tunnel.js, user 2026-12-07 21:47 JST).
  // The tunnel leads to the fortress (its bricks, or the seed's place) until it ends there, whatever blaze is seen
  // on the way: a blaze seen through the rock ended it thirty metres short, and with a blaze's place known every
  // later trip would have walked the open ground from the gate (nether/blaze-site.js).
  const under = objective === 'blaze' || objective === 'wart' ? nether.fortress ?? guess : null
  if (under && (under === guess || distance(at, under) > 7)) {
    // Back by the gate, a tunnel that ended is taken up again (a new trip); one that found no way from here is not
    // asked again within the minute (nether/fortress-tunnel.js `reopen`).
    if (nether.fortressTunnel?.done && nether.gate && distance(at, nether.gate) < 16) reopen(nether.fortressTunnel)
    const dug = await tunnelStep(ctx, nether, at, under, { pending, walk: p => walkTo(ctx, p), recordStep })
    if (dug) return dug
  }
  if (spawner && blazeSpawner.waiting(ctx, nether, at)) return pending(`ブレイズのスポナー（${spawner.x}, ${spawner.y}, ${spawner.z}）のそばでブレイズが湧くのを待ちます`)
  const heading = nether.heading ??= { x: at.x + 2000, y: at.y, z: at.z }
  const around = reachable(ctx).filter(p => distance(at, p) >= 4 && distance(at, p) <= 10)
  // Basalt deltas are walked round: magma cubes never stop coming there and three trips died in one, 60-100 m from
  // the gate on basalt and blackstone (live 2026-12-07 18:12, 18:35, 19:02 JST, 92 magma cube fights on the last).
  const delta = p => DELTA_FLOOR.test(ctx.getBlock(p.x, p.y - 1, p.z)?.name ?? '') ? DELTA_PENALTY : 0
  // Toward a place the sectors walked before cost a bounded detour: counted without end (and kept on the record from
  // trip to trip) they pushed the walk away from the place it was sent to, 66 m west of the fortress in eighteen
  // minutes (live 2026-12-10 00:38-00:56 JST). At the place, with nothing there, the walk goes round it and wider
  // with each round, not off along `heading` (2,000 blocks east of the first step in the nether).
  const stay = goal && !target ? goal : null
  const walked = p => visits[sectors(p)] ?? 0
  const preferred = p => (target ? Math.min(walked(p), VISIT_CAP) * VISIT_M : walked(p) * 16) + delta(p) +
    (target ? distance(p, target) : stay ? Math.max(0, distance(p, stay) - ROUND_M) * 4 : distance(p, heading)) - distance(p, at) * 0.25
  around.sort((a, b) => preferred(a) - preferred(b))
  // Toward the fortress's places a walk is taken only where it ends nearer, and where no walk does, the way is the
  // route that digs, stacks and lays a floor (nether/place-approach.js). A walk to the best of the cells in reach
  // went back into the tunnel from its mouth, the tunnel led forward again, and so on (live 2026-12-10 03:43 JST).
  const planned = Boolean(target) && (objective === 'blaze' || objective === 'wart')
  const nearer = p => distance(p, target) < distance(at, target) - 1
  for (const p of around.filter(p => sectors(p) !== sector && (!planned || nearer(p))).slice(0, 3)) {
    if (!live(ctx)) return pending('ネザーの探索を中断しました')
    const key = sectors(p)
    visits[key] = (visits[key] ?? 0) + 1
    if (await walkTo(ctx, p)) {
      recordStep(nether, cell(ctx.getFeet()))
      delete nether.dead
      return pending(objective === 'piglin' ? '退路を記録しながら交易できるピグリンを探します' : target === spawner && spawner ? '退路を記録しながらブレイズのスポナーへ近づきます' : target ? '退路を記録しながら要塞へ近づきます' : stay ? objective === 'wart' ? '要塞のまわりを歩いてネザーウォートを探します' : '要塞のまわりを歩いてブレイズを探します' : '往復できる地形をたどってブレイズを探します')
    }
  }
  if (planned) {
    const name = target === spawner ? 'ブレイズのスポナー' : target === blazeNow ? 'ブレイズ' : '要塞'
    const hop = await approach(ctx, at, target, { name, alive: () => live(ctx), build: ctx.createBuildWalk })
    if (hop !== null) {
      if (hop) { recordStep(nether, cell(ctx.getFeet())); delete nether.dead }
      return pending(hop ? `歩ける道がないため、掘る・積む・足場を置く道で${name}へ近づきます` : `${name}へ近づく道を計画し直します`)
    }
  }
  const result = await tunnel(ctx, nether, at)
  if (result) return result
  if (around.length && await walkTo(ctx, around[0])) { recordStep(nether, cell(ctx.getFeet())); delete nether.dead; return pending('崖と溶岩を避けて別の通路を探します') }
  // No way on from here: this pass stood still on a ledge between a cliff and lava for minutes, asked again each
  // time (live 2026-12-07 01:39-01:47 JST, (2037, 84, 1452)). The third time the sectors round here are marked as
  // visited and the Bot walks back along its recorded route to try another way.
  const dead = nether.dead = nether.dead && same(nether.dead.at, at) ? { at, count: nether.dead.count + 1 } : { at, count: 1 }
  if (dead.count >= 3) {
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const key = sectors({ x: at.x + dx * 8, y: at.y, z: at.z + dz * 8 })
      visits[key] = (visits[key] ?? 0) + 4
    }
    const route = nether.route ?? [], choices = reachable(ctx)
    const back = route.slice(0, -1).reverse().find(p => distance(p, at) >= 3 && distance(p, at) <= 13 && choices.some(q => same(q, p)))
    if (back && await walkTo(ctx, back)) {
      const i = route.findIndex(p => same(p, back))
      if (i >= 0) route.splice(i + 1)
      delete nether.dead
      return pending('行き止まりのため、記録した退路を戻って別の道を探します')
    }
    if (route.length >= 2) {
      // Too far for one walk: the crumb before the last, by the same walk as the way home.
      const target = route[Math.max(0, route.length - 3)]
      if (await walkTo(ctx, target)) { route.splice(route.length - 2); delete nether.dead; return pending('行き止まりのため、記録した退路を戻って別の道を探します') }
    }
  }
  return pending('崖と溶岩を避けて別の通路を探します')
}

function findWart (ctx, at) {
  for (let r = 1; r <= 9; r++) for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) {
    if (Math.max(Math.abs(x), Math.abs(z)) !== r) continue
    for (let y = at.y - 2; y <= at.y + 2; y++) {
      const p = { x: at.x + x, y, z: at.z + z }
      if (blockAt(ctx, p)?.name === 'minecraft:nether_wart' && ctx.getBlock(p.x, y - 1, p.z)?.name === 'minecraft:soul_sand') return p
    }
  }
  return null
}

module.exports = { nearby, recordStep, retrieve, returnAlongRoute, retreatFromFlyer, survey, findWart, reachable, sectors, gateYields, GATE_YIELD_M }
