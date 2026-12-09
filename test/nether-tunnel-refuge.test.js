'use strict'

// Hurt in the nether beside its own tunnel, the Bot goes into the tunnel, not back through the gate
// (src/modes/nether/tunnel-refuge.js). Live 2026-12-09 23:49 JST: magma cubes at the gate, the stairs' mouth 3.6 m
// away, health 11.3, and the wait walked it back through the gate with a cube behind it.
const test = require('node:test')
const assert = require('node:assert/strict')
const { heal } = require('../src/modes/dragon-heal')
const { REST_MS } = require('../src/modes/nether/tunnel-refuge')

const solid = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
// An open hall (x 0..9, feet Y70, five high) and, from its east wall, a tunnel one wide and two high along x (x 10..40, z 5).
const hall = (x, y, z) => x >= 0 && x <= 9 && z >= 0 && z <= 10 && y >= 70 && y <= 74
const tunnel = (x, y, z) => z === 5 && x >= 10 && x <= 40 && (y === 70 || y === 71)
const getBlock = (x, y, z) => hall(x, y, z) || tunnel(x, y, z) ? air : solid
const dug = []
for (let x = 10; x <= 40; x++) dug.push(`${x},70,5`, `${x},71,5`)

function scene ({ feet = { x: 7.5, y: 70, z: 5.5 }, hostiles = [], mealReady = true, hunger = 16, hitAgo = 60000, walks = () => true, cells = dug, nether = {}, burning = false } = {}) {
  const calls = []
  const record = { nether: { gate: { x: 2, y: 70, z: 5 }, returning: null, fortressTunnel: { dug: cells }, ...nether }, recovery: null }
  const shared = {}
  let now = 1000000
  const inventory = () => ({ known: true, items: [{ name: 'minecraft:cooked_cod', count: 4, slot: 0 }, { name: 'minecraft:stone_sword', count: 1, slot: 1 }] })
  const step = () => {
    shared.travelLastDamageAt = now - hitAgo
    return heal({
      ctx: { getFeet: () => feet, getBlock, log: line => calls.push(`log:${line}`),
        hands: { walk: async (to, how) => { calls.push(`walk:${Math.floor(to.x)},${to.y},${Math.floor(to.z)}${how?.sprint ? ':sprint' : ''}`); return walks(to) } },
        runtime: { inventory, raw: () => ({ health: 9, dimension: 'nether' }) },
        operations: { food: { preview: () => ({ ready: mealReady }), eat: async () => { calls.push('eat') }, snapshot: () => ({ hunger }) } } },
      record, dim: 'nether', shared,
      runtime: { raw: () => ({ health: 9, dimension: 'nether', onFire: burning }), host: () => ({}), inventory, hostiles: () => hostiles },
      threatened: () => hostiles.length > 0, supplies: {}, nether: async () => { calls.push('gate'); return { phase: 'waiting', reason: 'gate' } }, recover: async () => null, now: () => now
    })
  }
  return { step, calls, record, shared, later: ms => { now += ms } }
}
const cube = (x, y, z) => ({ entityType: 'minecraft:magma_cube', alive: true, position: { x, y, z } })

test('hit by magma cubes a few steps from its tunnel, the Bot runs into the tunnel and the fight gives way for the walk', async () => {
  const s = scene({ hostiles: [cube(5.5, 70, 5.5), cube(6.5, 70, 8.5)], hitAgo: 1000 })
  const result = await s.step()
  assert.match(result.reason, /近くの自分で掘った地下通路へ入って/)
  const walks = s.calls.filter(c => c.startsWith('walk:'))
  assert.equal(walks.length, 1)
  const [x, y, z] = walks[0].slice(5).split(':')[0].split(',').map(Number)
  assert.ok(x >= 15 && y === 70 && z === 5, `a cell well inside the tunnel, the farthest in reach from the cube (${walks[0]})`)
  assert.match(walks[0], /:sprint$/)
  assert.ok(s.shared.gateRetreat.until > 1000000, 'the fight yields as it does for the walk to the gate')
  assert.ok(!s.calls.includes('gate'), 'the gate is not walked to')
  assert.equal(s.calls.filter(c => c.startsWith('log:')).length, 1)
  assert.match(s.calls.find(c => c.startsWith('log:')), /ゲートへは戻らず/)
})

test('inside the tunnel: a cube some steps behind is walked away from, one at the sword is fought, none is a meal', async () => {
  const behind = scene({ feet: { x: 12.5, y: 70, z: 5.5 }, hostiles: [cube(7.5, 70, 5.5)] })
  const moved = await behind.step()
  assert.match(moved.reason, /地下通路の奥へ下がって/)
  assert.deepEqual(behind.calls.filter(c => c.startsWith('walk:')), ['walk:24,70,5:sprint'], 'the cell farthest from the cube within one walk')

  const close = scene({ feet: { x: 12.5, y: 70, z: 5.5 }, hostiles: [cube(10.5, 70, 5.5)], hitAgo: 500 })
  const fight = await close.step()
  assert.match(fight.reason, /剣の届く敵を先に倒します/)
  assert.deepEqual(close.calls, [], 'no walk and no gate: the fight has the input')

  const alone = scene({ feet: { x: 20.5, y: 70, z: 5.5 }, nether: { returning: 'supplies' } })
  const meal = await alone.step()
  assert.match(meal.reason, /地下通路の中で食事を取り/)
  assert.deepEqual(alone.calls, ['eat'])
  assert.equal(alone.record.nether.returning, null)

  // Short of the eight a trip needs, the meal is still taken here: the walk home for food comes with the health back.
  const far = scene({ feet: { x: 20.5, y: 70, z: 5.5 }, hostiles: [cube(2.5, 70, 5.5)] })
  await far.step()
  assert.deepEqual(far.calls, ['eat'], 'an enemy too far to matter does not send it to the gate')
})

test('with no tunnel in reach, nothing to eat, or a walk that keeps failing, the gate is the way as before', async () => {
  const none = scene({ feet: { x: 2.5, y: 70, z: 1.5 }, cells: dug.filter(c => Number(c.split(',')[0]) >= 30), hostiles: [cube(3.5, 70, 2.5)] })
  await none.step()
  assert.deepEqual(none.calls, ['gate'])

  const unfed = scene({ hostiles: [cube(5.5, 70, 5.5)], mealReady: false, hunger: 10 })
  await unfed.step()
  assert.deepEqual(unfed.calls, ['gate'])

  const young = scene({ hostiles: [cube(5.5, 70, 5.5)], cells: dug.slice(0, 8) })
  await young.step()
  assert.deepEqual(young.calls, ['gate'], 'a tunnel of a few cells is no refuge')

  const stuck = scene({ hostiles: [cube(5.5, 70, 5.5)], walks: () => false })
  await stuck.step(); await stuck.step()
  assert.ok(!stuck.calls.includes('gate'))
  await stuck.step()
  assert.equal(stuck.calls.filter(c => c === 'gate').length, 1, 'the third miss in a row is the gate')
  await stuck.step()
  assert.equal(stuck.calls.filter(c => c.startsWith('walk:')).length, 3, 'rested: no fourth try')
  stuck.later(REST_MS + 1)
  await stuck.step()
  assert.equal(stuck.calls.filter(c => c.startsWith('walk:')).length, 4, 'tried again after the rest')
})

test('on its stairs, three cells high, the Bot counts as inside', async () => {
  // Stairs up along z from (20, 70, 5): each step one forward and one up, three cells high.
  const steps = []
  for (let i = 1; i <= 12; i++) steps.push([20, 70 + i, 5 + i])
  const open = new Set(steps.flatMap(([x, y, z]) => [`${x},${y},${z}`, `${x},${y + 1},${z}`, `${x},${y + 2},${z}`]))
  const world = (x, y, z) => open.has(`${x},${y},${z}`) ? air : getBlock(x, y, z)
  const calls = []
  const result = await heal({
    ctx: { getFeet: () => ({ x: 20.5, y: 76, z: 11.5 }), getBlock: world, hands: { walk: async () => { calls.push('walk'); return true } },
      runtime: { inventory: () => ({ known: true, items: [] }), raw: () => ({ health: 9, dimension: 'nether' }) },
      operations: { food: { preview: () => ({ ready: true }), eat: async () => { calls.push('eat') }, snapshot: () => ({ hunger: 16 }) } } },
    record: { nether: { gate: { x: 2, y: 70, z: 5 }, fortressTunnel: { dug: [...dug, ...open] } }, recovery: null }, dim: 'nether', shared: { travelLastDamageAt: 0 },
    runtime: { raw: () => ({ health: 9, dimension: 'nether' }), host: () => ({}), inventory: () => ({ known: true, items: [] }), hostiles: () => [] },
    threatened: () => false, supplies: {}, nether: async () => { calls.push('gate'); return null }, recover: async () => null, now: () => 1000000
  })
  assert.deepEqual(calls, ['eat'])
  assert.match(result.reason, /地下通路の中で食事を取り/)
})

// Live 2026-12-10 00:42:34-00:43:26 JST: set alight by a ghast fifteen metres from its stairs, the Bot was walked
// toward the gate over the open ground (「燃えているため、危険な場所から離れて回復します」), the ghast still on it.
test('burning from a ghast\'s fire beside its tunnel, the Bot still goes into the tunnel', async () => {
  const s = scene({ burning: true, hitAgo: 500 })
  const result = await s.step()
  assert.match(result.reason, /近くの自分で掘った地下通路へ入って/)
  assert.equal(s.calls.filter(c => c.startsWith('walk:')).length, 1)
  assert.ok(!s.calls.includes('gate'))
})


// Live 2026-12-10 05:22:37-05:22:43 JST: the refuge walk was refused (「Settling exceeds the bounded horizontal
// displacement」), the yield stayed for its six seconds, and a skeleton at 1.8 m killed the Bot with no swing in answer.
test('a refuge walk the hands refuse gives the fight its turn back; so does a walk for the gate from far off', async () => {
  const refused = scene({ hostiles: [cube(5.5, 70, 5.5)], hitAgo: 1000, walks: () => false })
  await refused.step()
  assert.equal(refused.calls.filter(c => c.startsWith('walk:')).length, 1)
  assert.equal(refused.shared.gateRetreat, undefined)
  // No tunnel cell near and the gate 650 m off: the heal asks the walk back, and the fight keeps its turn.
  const far = scene({ hostiles: [cube(5.5, 70, 5.5)], hitAgo: 1000, cells: [], nether: { gate: { x: 2, y: 76, z: -640 } } })
  await far.step()
  assert.ok(far.calls.includes('gate'))
  assert.equal(far.shared.gateRetreat, undefined)
  // By the gate as before: the walk through the gate's magma cubes is not held by each one.
  const near = scene({ hostiles: [cube(5.5, 70, 5.5)], hitAgo: 1000, cells: [] })
  await near.step()
  assert.ok(near.calls.includes('gate'))
  assert.ok(near.shared.gateRetreat.until > 1000000)
})
