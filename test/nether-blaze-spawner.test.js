'use strict'

// The blazes' spawner is read from what was received and is where the hunt waits (src/modes/nether/blaze-spawner.js,
// dragon-nether-route.js `survey`). Live 2026-12-10 00:38-00:56 JST: eighteen minutes on and round the fortress at
// (1977, 78, 2106), blazes 7 m below and 26 m off, none struck; the walk by sectors ended 66 m west of the bricks.
const test = require('node:test')
const assert = require('node:assert/strict')
const { look, place, waiting, WAIT_MS, REST_MS } = require('../src/modes/nether/blaze-spawner')
const { seen } = require('../src/modes/nether/blaze-site')
const { survey } = require('../src/modes/dragon-nether-route')

const rock = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
const brick = { known: true, name: 'minecraft:nether_brick', boundingBox: 'block', extra: [] }
const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
const spawnerBlock = { known: true, name: 'minecraft:mob_spawner', boundingBox: 'block', extra: [] }
const unknown = { known: false, name: null }

// A floor of bricks at Y69 and below, air above, the Bot's feet at Y70. `blocks` puts single cells; `notReceived`
// names sub-chunks ("x,y,z" in sixteens) that were not sent.
function scene ({ feet = { x: 8.5, y: 70, z: 8.5 }, blocks = {}, notReceived = [], floor = brick } = {}) {
  let at = { ...feet }, reads = 0
  const lines = [], walks = []
  const getBlock = (x, y, z) => {
    reads++
    if (notReceived.includes(`${Math.floor(x / 16)},${Math.floor(y / 16)},${Math.floor(z / 16)}`)) return unknown
    return blocks[`${x},${y},${z}`] ?? (y <= 69 ? floor : air)
  }
  const ctx = { shared: {}, getBlock, getFeet: () => at, where: () => ({ x: at.x, y: at.y + 1.62, z: at.z }), log: line => lines.push(line),
    runtime: { host: () => ({ world: { revision: () => walks.length }, meta: { startGame: { seed: null } } }) },
    hands: { canMine: () => true, pick: async () => true, mine: async () => true, walk: async p => { walks.push(p); at = { x: Math.floor(p.x) + 0.5, y: p.y, z: Math.floor(p.z) + 0.5 }; return true } } }
  return { ctx, lines, walks, feet: () => at, reads: () => reads, cell: () => ({ x: Math.floor(at.x), y: Math.floor(at.y), z: Math.floor(at.z) }) }
}

test('the look reads one received sub-chunk a call, the nearest first, and finds the spawner on its bricks', () => {
  const s = scene({ blocks: { '30,70,8': spawnerBlock } })
  const nether = {}
  // The Bot's own sub-chunk (0,4,0) first: nothing there.
  assert.equal(look(s.ctx, nether, s.cell()), null)
  assert.ok(s.reads() <= 16 * 16 * 16 + 80, 'one sub-chunk of reads: ' + s.reads())
  let found = null
  for (let i = 0; i < 12 && !found; i++) found = look(s.ctx, nether, s.cell())
  assert.deepEqual(found, { x: 30, y: 70, z: 8 })
  assert.deepEqual(nether.blazeSpawner, { x: 30, y: 70, z: 8 })
  assert.equal(s.lines.filter(line => /ブレイズのスポナーを見つけました（30, 70, 8・ここから 22m）/.test(line)).length, 1, s.lines.join('\n'))
  // Known: no more reading than the one cell.
  const before = s.reads()
  assert.deepEqual(look(s.ctx, nether, s.cell()), { x: 30, y: 70, z: 8 })
  assert.equal(s.reads() - before, 1)
})

test('a spawner with no nether bricks round it is not the blazes\'; one not received is read when it comes', () => {
  // A bastion's, on blackstone.
  const blackstone = { known: true, name: 'minecraft:blackstone', boundingBox: 'block', extra: [] }
  const other = scene({ blocks: { '12,70,8': spawnerBlock }, floor: blackstone })
  const none = {}
  for (let i = 0; i < 80; i++) look(other.ctx, none, other.cell())
  assert.equal(none.blazeSpawner, undefined)
  const before = other.reads()
  look(other.ctx, none, other.cell())
  assert.ok(other.reads() - before <= 80, 'every sub-chunk round the Bot is read once: ' + (other.reads() - before))

  const late = scene({ blocks: { '30,70,8': spawnerBlock }, notReceived: ['1,4,0'] })
  const nether = {}
  for (let i = 0; i < 80; i++) look(late.ctx, nether, late.cell())
  assert.equal(nether.blazeSpawner, undefined, 'its sub-chunk was not sent')
  const came = scene({ blocks: { '30,70,8': spawnerBlock } })
  came.ctx.shared = late.ctx.shared
  let found = null
  for (let i = 0; i < 3 && !found; i++) found = look(came.ctx, nether, came.cell())
  assert.deepEqual(found, { x: 30, y: 70, z: 8 }, 'read as soon as it is received')
  // Gone (broken): the record is dropped.
  const gone = scene()
  gone.ctx.shared = came.ctx.shared
  look(gone.ctx, nether, gone.cell())
  assert.equal(nether.blazeSpawner, undefined)
})

test('by the spawner the Bot waits; four minutes with no blaze and the place rests ten', () => {
  const s = scene({ feet: { x: 28.5, y: 70, z: 8.5 } })
  const nether = { blazeSpawner: { x: 30, y: 70, z: 8 } }
  const t0 = 1e9
  assert.equal(waiting(s.ctx, nether, s.cell(), t0), true)
  assert.equal(waiting(s.ctx, nether, s.cell(), t0 + WAIT_MS - 1), true)
  // A blaze seen starts the clock again.
  seen(nether, { position: { x: 31, y: 71, z: 9 } }, t0 + WAIT_MS - 1000)
  assert.equal(waiting(s.ctx, nether, s.cell(), t0 + WAIT_MS + 1000), true)
  assert.equal(waiting(s.ctx, nether, s.cell(), t0 + 2 * WAIT_MS), false)
  assert.equal(s.lines.filter(line => /スポナー（30, 70, 8）のそばで 4 分待ってもブレイズが湧かないため、10 分は要塞のほかの場所を探します/.test(line)).length, 1, s.lines.join('\n'))
  assert.equal(place(s.ctx, nether, t0 + 2 * WAIT_MS + 1), null, 'not the hunt\'s place while it rests')
  assert.deepEqual(place(s.ctx, nether, t0 + 2 * WAIT_MS + REST_MS + 1), { x: 30, y: 70, z: 8 })
  // Away from it nothing waits.
  assert.equal(waiting(s.ctx, nether, { x: 8, y: 70, z: 8 }, t0), false)
})

test('the hunt walks to the spawner and stands by it', async () => {
  const s = scene({ feet: { x: 8.5, y: 70, z: 8.5 }, blocks: { '30,70,8': spawnerBlock } })
  const nether = { gate: { x: -600, y: 73, z: 8 }, route: [], fortress: { x: 8, y: 69, z: 8 }, blazeSpawner: { x: 30, y: 70, z: 8 }, fortressTunnel: { v: 4, goal: { x: 8, z: 8 }, done: true, dug: [] } }
  const reasons = []
  for (let i = 0; i < 8; i++) reasons.push((await survey(s.ctx, nether)).reason)
  assert.equal(reasons[0], '退路を記録しながらブレイズのスポナーへ近づきます')
  assert.match(reasons.at(-1), /ブレイズのスポナー（30, 70, 8）のそばでブレイズが湧くのを待ちます/, reasons.join(' / '))
  assert.ok(Math.hypot(s.feet().x - 30.5, s.feet().z - 8.5) <= 5, 'stands within five of it: ' + JSON.stringify(s.feet()))
  const walked = s.walks.length
  await survey(s.ctx, nether)
  assert.equal(s.walks.length, walked, 'no step while it waits')
})

test('toward a place the sectors walked before cost a bounded detour; at the place the walk goes round it', async () => {
  // The fortress forty blocks east; every sector between was walked many times on earlier trips.
  const s = scene({ feet: { x: 8.5, y: 70, z: 8.5 } })
  const visits = {}
  for (let x = 1; x <= 8; x++) for (let z = -2; z <= 3; z++) visits[`${x},14,${z}`] = 30
  const nether = { gate: { x: -600, y: 73, z: 8 }, route: [], visits, fortress: { x: 48, y: 69, z: 8 }, blazeSpawner: undefined, fortressTunnel: { v: 4, goal: { x: 48, z: 8 }, done: true, dug: [] } }
  // Counted without end (30 walks × 16 m) no step went east; bounded, the sectors behind fill to the same cost
  // within a few steps and the distance left decides.
  for (let i = 0; i < 16; i++) await survey(s.ctx, nether)
  assert.ok(s.feet().x >= 36, 'sixteen steps and the Bot is by the bricks: x ' + s.feet().x)

  // At the bricks with no blaze and no spawner in what was received: thirty steps stay round them.
  const at = scene({ feet: { x: 8.5, y: 70, z: 8.5 } })
  const home = { gate: { x: -600, y: 73, z: 8 }, route: [], fortress: { x: 8, y: 69, z: 8 }, heading: { x: 2008, y: 70, z: 8 }, fortressTunnel: { v: 4, goal: { x: 8, z: 8 }, done: true, dug: [] } }
  let far = 0
  for (let i = 0; i < 30; i++) {
    const out = await survey(at.ctx, home)
    if (i === 0) assert.equal(out.reason, '要塞のまわりを歩いてブレイズを探します')
    far = Math.max(far, Math.hypot(at.feet().x - 8.5, at.feet().z - 8.5))
  }
  assert.ok(at.walks.length >= 20, 'it keeps walking: ' + at.walks.length)
  assert.ok(far <= 48, `no farther than 48 m from the bricks in thirty steps (was ${Math.round(far)})`)
})

test('a blaze in sight five blocks off is walked up to', async () => {
  const s = scene({ feet: { x: 8.5, y: 70, z: 8.5 } })
  const nether = { gate: { x: -600, y: 73, z: 8 }, route: [], fortress: { x: 8, y: 69, z: 8 }, fortressTunnel: { v: 4, goal: { x: 8, z: 8 }, done: true, dug: [] } }
  seen(nether, { position: { x: 8.5, y: 70, z: 14.5 } })
  const out = await survey(s.ctx, nether)
  assert.equal(out.reason, '退路を記録しながら要塞へ近づきます')
  assert.ok(s.walks[0].z >= 11, 'south, to the blaze: ' + JSON.stringify(s.walks[0]))
})
