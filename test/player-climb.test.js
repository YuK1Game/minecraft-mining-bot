'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { climbOut } = require('../src/modes/player-climb')

// A column of stone from the floor up to `surface`, air above; the Bot stands at feet y `feetY` in a two-high gap.
function world ({ feetY, surface, extra = {} }) {
  const cells = new Map(Object.entries(extra))
  const at = { x: 0.5, y: feetY, z: 0.5 }
  let dirt = 10
  const calls = []
  const block = (x, y, z) => {
    const key = `${x},${y},${z}`
    if (cells.has(key)) return cells.get(key)
    if (x !== 0 || z !== 0) return { known: true, name: 'minecraft:stone', boundingBox: 'block' }
    if (y > surface || y === feetY || y === feetY + 1) return { known: true, name: 'minecraft:air', boundingBox: 'empty' }
    return { known: true, name: 'minecraft:stone', boundingBox: 'block' }
  }
  const ports = {
    feet: () => ({ ...at }), block, dirt: () => dirt, walk: async () => true, why: () => null,
    canMine: cell => !/gravel|water/.test(block(cell.x, cell.y, cell.z).name),
    mine: async cell => { calls.push(`mine ${cell.y}`); cells.set(`${cell.x},${cell.y},${cell.z}`, { known: true, name: 'minecraft:air', boundingBox: 'empty' }); return true },
    pillar: async (column, y) => { calls.push(`pillar ${y}`); cells.set(`0,${y},0`, { known: true, name: 'minecraft:dirt', boundingBox: 'block' }); cells.set(`0,${y + 1},0`, { known: true, name: 'minecraft:air', boundingBox: 'empty' }); cells.set(`0,${y + 2},0`, { known: true, name: 'minecraft:air', boundingBox: 'empty' }); at.y = y + 1; dirt--; return { ok: true } }
  }
  return { ports, calls, at, dirt: () => dirt }
}

test('a recovery pit in a tunnel ends at its own floor and leaves the ceiling intact', async () => {
  const air = { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  const w = world({ feetY: -4, surface: 96, extra: { '0,-1,0': air, '0,0,0': air, '0,1,0': air } })
  const ctx = { shared: { travelNight: { owner: 'dragon', reason: 'rest', cover: { x: 0, y: -2, z: 0 } } },
    getFeet: w.ports.feet, getBlock: w.ports.block, cancelled: () => false }
  let result
  const rest = require('../src/modes/dragon-rest-pit').createRest({ ctx,
    climb: async opts => { result = await climbOut({ ...opts, ports: w.ports, sleep: async () => {} }) } })
  await rest.leave('unfed')
  assert.equal(result.ok, true)
  assert.equal(w.at.y, -1)
  assert.deepEqual(w.calls, ['mine -2', 'pillar -4', 'pillar -3', 'pillar -2'])
})

test('full inventory can still clear the travel shaft without collecting the soil', async () => {
  const sim = world({ feetY: 62, surface: 66 })
  const allowed = sim.ports.canMine
  sim.ports.canMine = cell => cell.travelStep === true && allowed(cell)
  const result = await climbOut({ ports: sim.ports, sleep: async () => {} })
  assert.equal(result.ok, true)
  assert.equal(sim.at.y, 67)
})

test('mines the blocks above the head and pillars up until the feet are level with the ground', async () => {
  const sim = world({ feetY: 62, surface: 66 })
  const result = await climbOut({ ports: sim.ports, sleep: async () => {} })
  assert.equal(result.ok, true)
  assert.equal(sim.at.y, 67) // on top of the dirt at y 66, level with the ground around
  assert.equal(result.steps, 5)
  assert.equal(sim.dirt(), 5)
  assert.deepEqual(sim.calls.slice(0, 4), ['mine 64', 'mine 65', 'pillar 62', 'mine 66'])
})

test('stops below gravel, leaves and unreceived terrain, and without dirt', async () => {
  const gravel = world({ feetY: 62, surface: 66, extra: { '0,65,0': { known: true, name: 'minecraft:gravel', boundingBox: 'block' } } })
  assert.equal((await climbOut({ ports: gravel.ports, sleep: async () => {} })).reason, 'CANNOT_MINE')
  assert.equal(gravel.at.y, 62)
  const unknown = world({ feetY: 62, surface: 66, extra: { '0,65,0': { known: false } } })
  assert.equal((await climbOut({ ports: unknown.ports, sleep: async () => {} })).ok, false)
  const leaves = world({ feetY: 62, surface: 63, extra: { '0,65,0': { known: true, name: 'minecraft:oak_leaves', boundingBox: 'block' }, '0,64,0': { known: true, name: 'minecraft:stone', boundingBox: 'block' } } })
  const out = await climbOut({ ports: leaves.ports, sleep: async () => {} })
  assert.equal(out.reason, 'LEAVES_ABOVE')
  assert.ok(!leaves.calls.some(call => call === 'mine 65'))
  const poor = world({ feetY: 62, surface: 66 })
  poor.ports.dirt = () => 0
  assert.equal((await climbOut({ ports: poor.ports, sleep: async () => {} })).reason, 'NO_DIRT')
})

test('does nothing under the open sky', async () => {
  const sim = world({ feetY: 70, surface: 69 })
  const result = await climbOut({ ports: sim.ports, sleep: async () => {} })
  assert.equal(result.reason, 'NOT_UNDER_COVER')
  assert.deepEqual(sim.calls, [])
})

test('takes the pickaxe into the hand when the preview refuses with another item held', async () => {
  const sim = world({ feetY: 62, surface: 64 })
  let held = 'sword', picked = 0
  const can = sim.ports.canMine, pillar = sim.ports.pillar
  sim.ports.canMine = cell => held === 'pickaxe' && can(cell)
  sim.ports.pick = async () => { picked++; held = 'pickaxe'; return true }
  sim.ports.pillar = async (...args) => { held = 'dirt'; return pillar(...args) } // the step leaves dirt in the hand
  const result = await climbOut({ ports: sim.ports, sleep: async () => {} })
  assert.equal(result.ok, true)
  assert.equal(sim.at.y, 65)
  assert.equal(picked, 1) // only the first round has blocks to mine: 64 and nothing above
})

test('goes on with the cobblestone it holds when the dirt is used up', async () => {
  const sim = world({ feetY: 62, surface: 66 })
  let stone = 5
  const pillar = sim.ports.pillar
  sim.ports.dirt = () => 0
  sim.ports.fill = () => stone
  sim.ports.pillar = async (column, y, options) => { assert.equal(options?.any, true); stone--; return pillar(column, y) }
  const result = await climbOut({ ports: sim.ports, sleep: async () => {} })
  assert.equal(result.ok, true)
  assert.equal(stone, 0)
})

test('digs plain rock by hand when no pickaxe can be used', async () => {
  const sim = world({ feetY: 62, surface: 64 })
  const dug = []
  sim.ports.canMine = () => false
  sim.ports.pick = async () => false
  sim.ports.canDig = () => true
  sim.ports.dig = async cell => { dug.push(cell.y); return sim.ports.mine(cell) }
  const result = await climbOut({ ports: sim.ports, sleep: async () => {} })
  assert.equal(result.ok, true)
  assert.deepEqual(dug, [64])
})

test('off the centre of its block: one step to a free block beside and back before the first pillar step', async () => {
  const open = { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  const sim = world({ feetY: 62, surface: 66, extra: { '-1,62,0': open, '-1,63,0': open } })
  sim.at.z = 0.36
  const walks = []
  sim.ports.walk = async target => { walks.push(`${target.x},${target.z}`); if (Math.hypot(target.x - sim.at.x, target.z - sim.at.z) > 0.3) { sim.at.x = target.x; sim.at.z = target.z } return true }
  const result = await climbOut({ ports: sim.ports, sleep: async () => {} })
  assert.deepEqual(walks, ['0.5,0.5', '-0.5,0.5', '0.5,0.5'])
  assert.equal(result.ok, true)
  const centred = world({ feetY: 62, surface: 66, extra: { '-1,62,0': open, '-1,63,0': open } })
  const calm = []
  centred.ports.walk = async target => { calm.push(target.x); return true }
  await climbOut({ ports: centred.ports, sleep: async () => {} })
  assert.equal(calm.length, 1)
})

test('off centre in a stair with no level block beside: steps up the stair and back, or mines one side', async () => {
  const open = { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  // South (z+1): stone at the feet, air above it (a step up).
  const stair = world({ feetY: 62, surface: 70, extra: { '0,64,0': open, '0,63,1': open, '0,64,1': open } })
  stair.at.z = 0.355
  const walks = []
  stair.ports.walk = async target => { walks.push(`${target.x},${target.y},${target.z}`); if (Math.hypot(target.x - stair.at.x, target.z - stair.at.z) > 0.3) { stair.at.x = target.x; stair.at.z = target.z } return true }
  await climbOut({ ports: stair.ports, sleep: async () => {}, maxSteps: 1 })
  assert.deepEqual(walks, ['0.5,62,0.5', '0.5,63,1.5', '0.5,62,0.5'])
  const shut = world({ feetY: 62, surface: 70 })
  shut.at.z = 0.355
  const moves = []
  shut.ports.walk = async target => { moves.push(`${target.x},${target.z}`); if (Math.hypot(target.x - shut.at.x, target.z - shut.at.z) > 0.3) { shut.at.x = target.x; shut.at.z = target.z } return true }
  await climbOut({ ports: shut.ports, sleep: async () => {}, maxSteps: 1 })
  assert.deepEqual(shut.calls.slice(0, 2), ['mine 63', 'mine 62'])
  assert.deepEqual(moves, ['0.5,0.5', '1.5,0.5', '0.5,0.5'])
})

test('the shaft cells are marked so that the floor of its own tunnel may be passed through', async () => {
  const sim = world({ feetY: 62, surface: 66 })
  const marks = []
  const mine = sim.ports.mine
  sim.ports.mine = async cell => { marks.push(cell.climbShaft); return mine(cell) }
  await climbOut({ ports: sim.ports, sleep: async () => {} })
  assert.ok(marks.length > 0 && marks.every(mark => mark === true))
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'runtime', 'runtime-operations.js'), 'utf8')
  assert.match(source, /point\.climbShaft !== true && floors\.some/)
})
