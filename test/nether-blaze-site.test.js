'use strict'

// A blaze seen from inside the rock does not end the tunnel to the fortress (src/modes/nether/blaze-site.js,
// dragon-nether-route.js `survey`). Live 2026-12-10 00:38:42 JST: on its stairs down at (1965, 71, 2077), thirty
// metres short of the bricks at (1976, 69, 2105), the Bot saw a blaze at (1965, 64, 2107); the stair became "the
// blazes' place", the tunnel was dug no further, and the walk by sectors led it out under two ghasts.
const test = require('node:test')
const assert = require('node:assert/strict')
const { seen, site, inSight, IN_SIGHT_MS } = require('../src/modes/nether/blaze-site')
const { nearestDug } = require('../src/modes/nether/tunnel-way')
const { survey, returnAlongRoute } = require('../src/modes/dragon-nether-route')

const rock = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }

test('the place is the blaze\'s own cell, taken again at each sight; one inside the Bot\'s own tunnel is no place', () => {
  const nether = { fortressTunnel: { dug: ['1965,71,2077', '1965,72,2077'] }, blazeSite: { x: 1965, y: 71, z: 2077 } }
  assert.equal(site(nether), null, 'the record of the older rule: the Bot\'s own stair')
  assert.deepEqual(seen(nether, { position: { x: 1965.77, y: 64, z: 2107.5 } }, 1000), { x: 1965, y: 64, z: 2107, at: 1000 })
  assert.deepEqual(site(nether), { x: 1965, y: 64, z: 2107, at: 1000 })
  seen(nether, { position: { x: 1970.2, y: 66.5, z: 2101.9 } }, 2000)
  assert.deepEqual(nether.blazeSite, { x: 1970, y: 66, z: 2101, at: 2000 })
  assert.equal(seen(nether, { position: { x: NaN, y: 1, z: 1 } }, 3000), null)
  assert.deepEqual(nether.blazeSite, { x: 1970, y: 66, z: 2101, at: 2000 }, 'a position not received changes nothing')
  assert.equal(site({}), null)
  // In sight for fifteen seconds after it was seen; a place kept from an earlier trip has no time and is not.
  assert.equal(inSight(nether, 2000 + IN_SIGHT_MS - 1), true)
  assert.equal(inSight(nether, 2000 + IN_SIGHT_MS), false)
  assert.equal(inSight({ blazeSite: { x: 1, y: 2, z: 3 } }, 5000), false)
})

// A tunnel along x at feet Y70 from x -20 to x 0, in rock; the bricks seen thirty blocks on.
function tunnelScene () {
  const open = new Set(), dug = []
  for (let x = -20; x <= 0; x++) for (const y of [70, 71]) { open.add(`${x},${y},0`); dug.push(`${x},${y},0`) }
  const getBlock = (x, y, z) => open.has(`${x},${y},${z}`) ? air : rock
  let feet = { x: 0.5, y: 70, z: 0.5 }
  const mined = [], walks = []
  const ctx = {
    getBlock,
    getFeet: () => feet,
    where: () => ({ x: feet.x, y: feet.y + 1.62, z: feet.z }),
    log () {},
    runtime: { host: () => ({ world: { revision: () => null }, meta: { startGame: { seed: null } } }) },
    hands: {
      canMine: () => true,
      pick: async () => true,
      mine: async p => { mined.push(p); open.add(`${p.x},${p.y},${p.z}`); return true },
      walk: async p => { walks.push(p); feet = { x: Math.floor(p.x) + 0.5, y: p.y, z: Math.floor(p.z) + 0.5 }; return true }
    }
  }
  return { ctx, dug, mined, walks, feet: () => feet }
}

test('with a blaze seen through the rock, the tunnel is dug on to the fortress', async () => {
  const s = tunnelScene()
  const nether = {
    gate: { x: -600, y: 73, z: 0 }, route: [],
    fortress: { x: 30, y: 70, z: 0 },
    blazeSite: { x: 0, y: 70, z: 0 }, // the Bot's own cell, as the older rule left it
    fortressTunnel: { v: 4, goal: { x: 30, z: 0 }, dug: s.dug }
  }
  const first = await survey(s.ctx, nether)
  assert.match(first.reason, /地下通路/, first.reason)
  assert.ok(s.mined.length >= 1 && s.mined.every(p => p.x >= 1), 'the rock ahead is opened: ' + JSON.stringify(s.mined))
  for (let i = 0; i < 12; i++) await survey(s.ctx, nether)
  assert.ok(s.feet().x >= 10, `twelve steps on the Bot stands at x ${s.feet().x}`)
  assert.ok(s.walks.every(p => p.x >= 1), 'no walk back along the tunnel')

  // A blaze's place out in the open leaves the tunnel its own end too: the fortress, not the blaze.
  const far = tunnelScene()
  const other = { gate: { x: -600, y: 73, z: 0 }, route: [], fortress: { x: 30, y: 70, z: 0 }, blazeSite: { x: 12, y: 80, z: -25 }, fortressTunnel: { v: 4, goal: { x: 30, z: 0 }, dug: far.dug } }
  assert.match((await survey(far.ctx, other)).reason, /地下通路/)
  assert.deepEqual(other.fortressTunnel.goal, { x: 30, z: 0 })
})

test('once the tunnel has ended by the fortress, the walk goes to where the blaze was seen', async () => {
  // Open ground at feet Y70 east of the tunnel's end.
  const getBlock = (x, y, z) => y <= 69 ? rock : air
  let feet = { x: 0.5, y: 70, z: 0.5 }
  const walks = []
  const ctx = { getBlock, getFeet: () => feet, where: () => ({ x: feet.x, y: feet.y + 1.62, z: feet.z }), log () {},
    runtime: { host: () => ({ world: { revision: () => 3 }, meta: { startGame: { seed: null } } }) },
    hands: { canMine: () => true, pick: async () => true, mine: async () => true, walk: async p => { walks.push(p); return true } } }
  const nether = { gate: { x: -600, y: 73, z: 0 }, route: [], fortress: { x: 30, y: 70, z: 0 }, blazeSite: { x: 0, y: 70, z: 30, at: Date.now() },
    fortressTunnel: { v: 4, goal: { x: 30, z: 0 }, done: true, dug: ['-1,70,0', '-1,71,0'] } }
  const out = await survey(ctx, nether)
  assert.equal(out.reason, '退路を記録しながら要塞へ近づきます')
  assert.equal(walks.length, 1)
  assert.ok(walks[0].z > 3 && Math.abs(walks[0].x) < walks[0].z, 'toward the blaze\'s place to the south, not the bricks to the east: ' + JSON.stringify(walks[0]))

  // A blaze seen on an earlier walk is not where this one goes: the bricks are (live 2026-12-10: the last blaze's
  // place lay 75 m west of the fortress, by the fire the Bot died in).
  walks.length = 0
  const later = { ...nether, route: [], visits: {}, blazeSite: { x: 0, y: 70, z: 30, at: Date.now() - 60000 } }
  await survey(ctx, later)
  assert.ok(walks[0].x > 3 && Math.abs(walks[0].z) < walks[0].x, 'toward the bricks to the east: ' + JSON.stringify(walks[0]))
  // With no bricks seen, the old place is still better than the seed's guess.
  walks.length = 0
  const bare = { gate: { x: -600, y: 73, z: 0 }, route: [], blazeSite: { x: 0, y: 70, z: 30 }, fortressTunnel: { v: 4, goal: { x: 30, z: 0 }, done: true, dug: ['-1,70,0', '-1,71,0'] } }
  await survey(ctx, bare)
  assert.ok(walks[0].z > 3, 'south, to the old place: ' + JSON.stringify(walks[0]))
})

// Live 2026-12-10 00:42:43 JST: 「帰路の記録がないため、受信済みの安全なマスをたどってゲートへ戻ります」 at (1966, 85, 2092),
// fifteen metres from its own stairs and 650 m from the gate.
test('with no crumb to join, the walk back goes to the Bot\'s own tunnel before the open ground toward the gate', async () => {
  const getBlock = (x, y, z) => y <= 72 ? rock : air
  const feet = { x: 1966.5, y: 73, z: 2092.5 }
  const scene = nether => {
    const walked = []
    const ctx = { shared: {}, getFeet: () => feet, where: () => ({ x: feet.x, y: feet.y + 1.62, z: feet.z }), getBlock, cancelled: () => false,
      hands: { walk: async p => { walked.push(p); return true } },
      runtime: { raw: () => ({ health: 7.8, dimension: 'nether' }), host: () => ({ world: { revision: () => 7 } }) } }
    return { ctx, walked, nether }
  }
  // The stairs lie to the south, the gate 650 m to the north.
  const dug = []
  for (let z = 2104; z <= 2112; z++) dug.push(`1966,73,${z}`, `1966,74,${z}`)
  const withTunnel = scene({ gate: { x: 1932, y: 73, z: 1456 }, route: [], fortressTunnel: { dug } })
  assert.deepEqual(nearestDug(withTunnel.nether, { x: 1966, y: 73, z: 2092 }), { x: 1966, y: 73, z: 2104 })
  const out = await returnAlongRoute(withTunnel.ctx, withTunnel.nether)
  assert.equal(out.reason, 'ゲートへ戻るため、近くの自分で掘った地下通路（1966, 73, 2104）へ戻ります')
  assert.ok(withTunnel.walked[0].z > 2093, 'south, to the tunnel: ' + JSON.stringify(withTunnel.walked[0]))

  const bare = scene({ gate: { x: 1932, y: 73, z: 1456 }, route: [] })
  assert.match((await returnAlongRoute(bare.ctx, bare.nether)).reason, /ゲートへ戻ります/)
  assert.ok(bare.walked[0].z < 2092, 'north, toward the gate, as before')

  // Standing in the tunnel, the way is the gate's: the tunnel's cells toward it are the received safe cells.
  const inside = scene({ gate: { x: 1932, y: 73, z: 1456 }, route: [], fortressTunnel: { dug: ['1966,73,2092', '1966,74,2092', '1966,73,2093'] } })
  assert.match((await returnAlongRoute(inside.ctx, inside.nether)).reason, /ゲートへ戻ります/)
  // A tunnel farther than the walk back looks (48 m) is not walked to.
  assert.equal(nearestDug({ fortressTunnel: { dug: ['1966,73,2200'] } }, { x: 1966, y: 73, z: 2092 }), null)
})

// Live 2026-12-10 00:56:26-00:56:32 JST: six seconds on 「記録済みの退路をゲートまで戻ります」 without a step, then death.
test('a walk back that is refused says why, once in ten seconds', async () => {
  const getBlock = (x, y, z) => y <= 72 ? rock : air
  const feet = { x: 1910.5, y: 73, z: 2122.5 }
  const said = []
  const ctx = { shared: {}, getFeet: () => feet, where: () => ({ x: feet.x, y: feet.y + 1.62, z: feet.z }), getBlock, cancelled: () => false, log: line => said.push(line),
    hands: { walk: async () => false, why: () => 'The current footprint has no known safe support' },
    runtime: { raw: () => ({ health: 9, dimension: 'nether' }), host: () => ({ world: { revision: () => 7 } }) } }
  const nether = { gate: { x: 1932, y: 73, z: 1456 }, route: [{ x: 1912, y: 73, z: 2118 }] }
  for (let i = 0; i < 3; i++) assert.equal((await returnAlongRoute(ctx, nether)).reason, '記録済みの退路をゲートまで戻ります')
  assert.equal(said.length, 1)
  assert.match(said[0], /記録済みの退路（1912, 73, 2118）へ歩けませんでした（足 1910, 73, 2122・The current footprint has no known safe support）/)
  assert.equal(nether.route.length, 1, 'the crumb is kept')
})
