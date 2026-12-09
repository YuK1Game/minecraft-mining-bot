'use strict'

// Hurt in the nether beside its own tunnel, the Bot goes into the tunnel, not back through the gate.
//
// dragon-heal.js took the wait inside the tunnel only for a Bot already standing in it, unseen and not hit
// (tunnel-rest.js); anything else at health 12 or less was the walk back through the gate. Live 2026-12-09 JST the
// Bot came out of the gate (1932, 73, 1456) at 23:48:52 into a crowd of magma cubes, its stairs' mouth 3.6 m away at
// (1934, 73, 1459): 58 fights in thirty seconds took the input from the walk, at 23:49:28 the health stood at 11.3
// and the wait sent it back through the gate. A cube came through with it and brought it to 5.5 on the overworld
// side, the meals of that wait left 4 food of the 8 a trip needs, and the kit sent it 185 m home for food: one bad
// half minute at the gate cost the trip. A tunnel one cell wide and two high lets no large or middle cube in, and what
// does come in comes one at a time from one side.
// So, with something to eat (or a hunger that regenerates), and not standing in a fire it could not step out of
// (burning, or shot at by a ghast, the Bot goes in all the same: live 2026-12-10 00:42:34-00:43:26 JST it burned
// fifteen metres from its stairs and the walk was the one toward the gate):
// - outside the tunnel with one of its roofed cells within REACH_M, the Bot walks into it, the fight giving way for
//   the walk as it does for the walk to the gate (shared.gateRetreat, combat-coordinator.js `yieldToGate`);
// - inside, an enemy within the sword's reach is fought where the Bot stands; hit, or with an enemy within NEAR_M,
//   it walks on to the cell farthest from that enemy; otherwise it eats and waits there.
// A walk that fails MISSES times in a row rests the refuge for REST_MS: the gate is the way again.
const { isAir, LAVA } = require('./tunnel-cells')

const BEGUN = 16
const REACH_M = 12 // one walk plans at most 16 blocks (player-scaffold-ports.js)
const ROOF_UP = 6 // a stair's cells stand three and more high: the rock over them is looked for this far up
const NEAR_M = 8
const SWORD_M = 3
const AWAY_M = 4
const YIELD_MS = 6000
const MISSES = 3
const REST_MS = 60000
const REGEN = 18

const solid = b => b?.known === true && b.boundingBox === 'block' && !LAVA.test(String(b.name ?? ''))
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
// Rock over the head: the first cell above it that is not air, within ROOF_UP.
function roofed (getBlock, x, y, z) {
  for (let up = 2; up < 2 + ROOF_UP; up++) {
    const b = getBlock(x, y + up, z)
    if (!isAir(b)) return solid(b)
  }
  return false
}

// Feet cells of the tunnel the Bot can stand in under a roof, within REACH_M of `at`.
function cellsNear (dug, at, getBlock) {
  const out = []
  for (const text of dug) {
    const [x, y, z] = text.split(',').map(Number)
    if (Math.abs(x - at.x) > REACH_M || Math.abs(z - at.z) > REACH_M || Math.abs(y - at.y) > REACH_M) continue
    const p = { x, y, z }
    if (dist(p, at) > REACH_M) continue
    if (!isAir(getBlock(x, y, z)) || !isAir(getBlock(x, y + 1, z)) || !solid(getBlock(x, y - 1, z)) || !roofed(getBlock, x, y, z)) continue
    out.push(p)
  }
  return out
}

const nearest = (hostiles, feet) => (Array.isArray(hostiles) ? hostiles : [])
  .filter(actor => actor?.position && actor.alive !== false && [actor.position.x, actor.position.y, actor.position.z].every(Number.isFinite))
  .map(actor => ({ at: actor.position, d: dist(actor.position, feet) }))
  .sort((a, b) => a.d - b.d)[0] ?? null

// The cell to walk to, or null: the farthest from the enemy (the nearest one with no enemy about), never down the
// stairs of an older tunnel while one at the Bot's height or above is there.
function choose (cells, at, foe, inside) {
  const level = cells.filter(p => p.y >= at.y - 2)
  const pool = (level.length ? level : cells).filter(p => p.x !== at.x || p.y !== at.y || p.z !== at.z)
  if (!pool.length) return null
  if (!foe) return inside ? null : pool.sort((a, b) => dist(a, at) - dist(b, at))[0]
  const here = inside ? dist(foe.at, at) : -Infinity
  const best = pool.map(p => ({ p, away: dist(foe.at, p) })).sort((a, b) => b.away - a.away || dist(a.p, at) - dist(b.p, at))[0]
  return best.away >= here + AWAY_M ? best.p : null
}

// One step of the wait, or null (the walk to the gate, as before).
async function takeRefuge ({ ctx, nether, feet, shared, hostiles, hazardNow = false, hit = false, hunger = null, now = Date.now() }) {
  const list = nether?.fortressTunnel?.dug
  if (!Array.isArray(list) || list.length < BEGUN || !feet || hazardNow || typeof ctx.getBlock !== 'function') return null
  const state = nether.refuge ??= {}
  if (now < (state.restUntil ?? 0)) return null
  const food = ctx.operations?.food, meal = food?.preview?.()
  if (!(meal?.ready === true || Number.isFinite(hunger) && hunger >= REGEN)) return null
  const at = { x: Math.floor(feet.x), y: Math.floor(feet.y), z: Math.floor(feet.z) }
  const dug = new Set(list)
  const cells = cellsNear(dug, at, ctx.getBlock)
  if (!cells.length) return null
  const inside = cells.some(p => p.x === at.x && p.y === at.y && p.z === at.z)
  const foe = nearest(hostiles, feet)
  const pressed = foe && foe.d <= NEAR_M
  if (inside && foe && foe.d <= SWORD_M) return { phase: 'recovering', reason: '自分で掘った地下通路の中で、剣の届く敵を先に倒します。' }
  const to = !inside || hit || pressed ? choose(cells, at, foe, inside) : null
  if (to && typeof ctx.hands?.walk === 'function') {
    require('./fight-yield').give(shared, YIELD_MS, now)
    if (state.said !== inside) {
      state.said = inside
      ctx.log?.(inside
        ? `プレイヤーモード: 体力が少ないため、自分で掘った地下通路の奥（${to.x}, ${to.y}, ${to.z}）へ下がって回復を待ちます`
        : `プレイヤーモード: 体力が少ないため、ゲートへは戻らず、近くの自分で掘った地下通路（${to.x}, ${to.y}, ${to.z}・ここから ${Math.round(dist(to, at))}m）へ入って回復を待ちます`)
    }
    let walked = false
    try { walked = Boolean(await ctx.hands.walk({ x: to.x + 0.5, y: to.y, z: to.z + 0.5 }, { sprint: true })) } catch { walked = false }
    // A walk that did not go gives the fight its turn back (fight-yield.js).
    if (!walked) require('./fight-yield').back(shared)
    if (walked) state.misses = 0
    else if ((state.misses = (state.misses ?? 0) + 1) >= MISSES) {
      Object.assign(state, { misses: 0, restUntil: now + REST_MS })
      delete state.said
      if (!inside) return null
    }
    if (nether.returning === 'supplies') nether.returning = null
    return { phase: 'recovering', reason: inside ? '自分で掘った地下通路の奥へ下がって、体力の回復を待ちます。' : '近くの自分で掘った地下通路へ入って、体力の回復を待ちます。' }
  }
  if (!inside) return null
  delete state.said
  if (nether.returning === 'supplies') nether.returning = null
  if (meal?.ready === true) await food.eat()
  return { phase: 'recovering', reason: '自分で掘った地下通路の中で食事を取り、体力の回復を待ちます。' }
}

module.exports = { takeRefuge, cellsNear, choose, REACH_M, NEAR_M, SWORD_M, AWAY_M, MISSES, REST_MS }
