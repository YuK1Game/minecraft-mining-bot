'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { waterguardWorld, received } = require('./helpers/waterguard-world')
const { scaffoldLeftovers, nextLeftover, sweepOnce } = require('../src/modes/house/waterguard-scaffold-sweep')

// User 2026-12-05 01:26 JST: every temporary block of the build is taken down. Live leftovers: dirt in the chest aisle and
// by the roof ladder (15327,79,11511/11512/11514), (15338-15339,79-80,11512).
test('scaffold dirt in the finished plot is found, highest first; blueprint cells and the ground below the floor are not', () => {
  const origin = { x: 15325, y: 78, z: 11505, blueprint: 'waterguard-storage-rooftop', rotation: 0 }
  const f = waterguardWorld({ origin })
  const dirt = [[15327, 79, 11511], [15327, 79, 11512], [15338, 79, 11512], [15338, 80, 11512], [15324, 80, 11510], [15330, 86, 11510]]
  for (const [x, y, z] of dirt) f.set({ x, y, z }, received('dirt'))
  f.set({ x: 15330, y: 78, z: 11520 }, received('dirt')) // ground level: not scaffold
  f.set({ x: 15350, y: 80, z: 11510 }, received('dirt')) // outside the levelled plot: natural ground may stand there
  const found = scaffoldLeftovers(origin, f.getBlock)
  assert.deepEqual(found.map(s => [s.position.x, s.position.y, s.position.z]).sort(), dirt.map(p => [...p]).sort())
  assert.equal(found[0].position.y, 86)
  assert.ok(found.every(s => s.kind === 'cut' && s.id.startsWith('sweep:')))
})

test('a leftover tried three times rests while the others are taken', () => {
  const origin = { x: 0, y: 64, z: 0, blueprint: 'waterguard-storage-rooftop', rotation: 0 }
  const f = waterguardWorld({ origin })
  f.set({ x: 2, y: 65, z: 6 }, received('dirt')); f.set({ x: 3, y: 65, z: 6 }, received('coarse_dirt'))
  const failures = { 'sweep:2,65,6': { tries: 3, at: 1000 } }
  assert.equal(nextLeftover(origin, f.getBlock, { x: 2.5, y: 65, z: 7.5 }, failures, 2000).id, 'sweep:3,65,6')
  assert.equal(nextLeftover(origin, f.getBlock, { x: 2.5, y: 65, z: 7.5 }, failures, 1000 + 11 * 60000).id, 'sweep:2,65,6')
})

// Live 2026-12-05 02:35-02:57 JST: the dirt against the waterlogged porch wall holds its water back. It is swapped for
// cobblestone: cut as the opener cuts, then the levelling's ground step into the cell (coordinator 03:06 JST).
const plugWorld = () => {
  const origin = { x: 15325, y: 78, z: 11505, blueprint: 'waterguard-storage-rooftop', rotation: 0 }
  const f = waterguardWorld({ origin })
  f.set({ x: 15342, y: 80, z: 11521 }, received('dirt'))
  f.set({ x: 15341, y: 80, z: 11521 }, { ...received('cobblestone_wall'), extra: [{ name: 'minecraft:water', properties: { liquid_depth: 0 }, boundingBox: 'empty' }] })
  return { origin, f }
}

test('a leftover that holds back water is marked as a plug, and only taken while cobblestone is carried', () => {
  const { origin, f } = plugWorld()
  const found = scaffoldLeftovers(origin, f.getBlock)
  assert.deepEqual(found.map(s => [s.position.x, s.plug === true]), [[15342, true]])
  assert.equal(nextLeftover(origin, f.getBlock, null, {}, 0, null, { plugs: false }), null)
  assert.equal(nextLeftover(origin, f.getBlock, null, {}, 0, null).plug, true)
})

test('a plug is cut as the opener cuts and cobblestone is set into its cell at once; a refused seal is tried again first', async () => {
  const { origin, f } = plugWorld()
  const calls = [], at = { x: 15342, y: 80, z: 11521 }
  let sealOk = false
  const execute = async (ctx, step) => {
    calls.push([step.kind, step.waterguardOpener === true])
    if (step.kind === 'cut') { f.set(at, received('air')); return { status: 'completed' } }
    if (step.kind === 'ground' && sealOk) { f.set(at, received('cobblestone')); return { status: 'completed' } }
    return { status: 'blocked', code: 'WATERGUARD_PLACEMENT_UNREACHED' }
  }
  const ctx = { getBlock: f.getBlock, getFeet: () => ({ x: 15343.5, y: 80, z: 11520.5 }), getInventory: () => ({ known: true, items: [{ slot: 0, name: 'minecraft:cobblestone', count: 3 }] }), shared: {} }
  const state = { origin, failures: {} }
  const first = await sweepOnce(ctx, state, execute, {})
  assert.deepEqual(calls, [['cut', true], ['ground', false]])
  assert.equal(first.done, false)
  assert.deepEqual(state.plugPending, at, 'the open cell is remembered')
  sealOk = true
  const second = await sweepOnce(ctx, state, execute, {})
  assert.deepEqual(calls.slice(2), [['ground', false]], 'the seal comes before any other cut')
  assert.equal(second.done, true)
  assert.equal(state.plugPending, undefined)
  assert.equal(f.getBlock(15342, 80, 11521).name, 'minecraft:cobblestone')
  assert.equal(await sweepOnce(ctx, state, execute, {}), null)
})

// Live 2026-12-07 19:34-19:35 JST: the pillar stacked up to the nether gate beside the base was swept away under the
// Bot each time it stepped into the gate. Blocks within reach of a portal stay.
test('scaffold dirt under the nether gate beside the base is kept', () => {
  const origin = { x: 15325, y: 78, z: 11505, blueprint: 'waterguard-storage-rooftop', rotation: 0 }
  const f = waterguardWorld({ origin })
  for (const x of [15330, 15331]) for (let y = 80; y <= 82; y++) f.set({ x, y, z: 11520 }, received('portal'))
  f.set({ x: 15330, y: 79, z: 11522 }, received('dirt'))
  f.set({ x: 15330, y: 78, z: 11522 }, received('dirt'))
  f.set({ x: 15327, y: 79, z: 11511 }, received('dirt'))
  const ledger = { cells: () => [{ position: { x: 15330, y: 79, z: 11522 }, name: 'minecraft:dirt' }], drop () {} }
  const found = scaffoldLeftovers(origin, f.getBlock, ledger)
  assert.deepEqual(found.map(s => [s.position.x, s.position.y, s.position.z]), [[15327, 79, 11511]])
})

// Live 2026-12-09 12:35-12:43 JST: leftovers out of reach were tried one after another (NO_BUILD_ROUTE 24 times) while
// the expedition waited. Misses in a row across cells rest the whole sweep; a cut that lands ends the rest.
test('misses in a row across leftovers rest the whole sweep', async () => {
  const { SWEEP_MISSES, RETRY_MS } = require('../src/modes/house/waterguard-scaffold-sweep')
  const origin = { x: 0, y: 64, z: 0, blueprint: 'waterguard-storage-rooftop', rotation: 0 }
  const f = waterguardWorld({ origin })
  for (let x = 1; x <= 8; x++) f.set({ x, y: 66, z: 6 }, received('dirt'))
  let tries = 0
  const execute = async () => { tries++; return { status: 'blocked', code: 'NO_BUILD_ROUTE' } }
  const ctx = { getBlock: f.getBlock, getFeet: () => ({ x: 0.5, y: 65, z: 7.5 }), getInventory: () => ({ known: true, items: [] }), shared: {} }
  const state = { origin, failures: {} }
  for (let i = 0; i < SWEEP_MISSES; i++) assert.equal((await sweepOnce(ctx, state, execute, {})).done, false)
  assert.equal(await sweepOnce(ctx, state, execute, {}), null, 'the sweep rests')
  assert.equal(tries, SWEEP_MISSES)
  state.sweepRest -= RETRY_MS
  assert.equal((await sweepOnce(ctx, state, execute, {})).done, false, 'tried again after the rest')
})

// Live 2026-12-09 14:06-14:24 JST: the climb's pillar up its own shaft inside the hill north-east of the house
// (15354, 94-109, 11538) was swept: the Bot dug back into the hill and climbed out again, leaving a new pillar.
test('a recorded footing walled in on four sides by ground leaves the ledger; one beside another footing stays', () => {
  // The origin is set so that the cells stand within the base's height (a climb above it is not swept at all).
  const origin = { x: 15325, y: 86, z: 11505, blueprint: 'waterguard-storage-rooftop', rotation: 0 }
  const f = waterguardWorld({ origin })
  const shaft = { x: 15354, y: 95, z: 11538 }, open = { x: 15352, y: 95, z: 11530 }, pair = [{ x: 15356, y: 90, z: 11530 }, { x: 15357, y: 90, z: 11530 }]
  for (const p of [shaft, open, ...pair]) f.set(p, received('dirt'))
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) f.set({ x: shaft.x + dx, y: shaft.y, z: shaft.z + dz }, received('stone'))
  for (const p of pair) for (const [dx, dz] of [[0, 1], [0, -1]]) f.set({ x: p.x + dx, y: p.y, z: p.z + dz }, received('stone'))
  f.set({ x: 15355, y: 90, z: 11530 }, received('stone')); f.set({ x: 15358, y: 90, z: 11530 }, received('stone'))
  const dropped = []
  const ledger = { cells: () => [shaft, open, ...pair].map(position => ({ position, name: 'minecraft:dirt' })), drop: p => dropped.push(`${p.x},${p.y},${p.z}`) }
  const found = scaffoldLeftovers(origin, f.getBlock, ledger).map(s => `${s.position.x},${s.position.y},${s.position.z}`)
  assert.deepEqual(dropped, ['15354,95,11538'])
  assert.ok(found.includes('15352,95,11530'))
  assert.ok(found.includes('15356,90,11530') && found.includes('15357,90,11530'))
})

// Live 2026-12-09 16:16-16:26 JST: the sweep drew the Bot from the chest and from fishing back to the hill east of the
// house again and again while the nether kit waited. It takes SWEEP_BUDGET_MS of every SWEEP_WINDOW_MS.
test('the sweep takes only its share of each window, then waits for the next', async () => {
  const { SWEEP_BUDGET_MS, SWEEP_WINDOW_MS } = require('../src/modes/house/waterguard-scaffold-sweep')
  const origin = { x: 0, y: 64, z: 0, blueprint: 'waterguard-storage-rooftop', rotation: 0 }
  const f = waterguardWorld({ origin })
  for (let x = 1; x <= 8; x++) f.set({ x, y: 66, z: 6 }, received('dirt'))
  let t = 1_000_000, cuts = 0
  const execute = async (c, step) => { t += 50000; cuts++; f.set(step.position, received('air')); return { status: 'completed' } }
  const lines = []
  const ctx = { getBlock: f.getBlock, getFeet: () => ({ x: 0.5, y: 65, z: 7.5 }), getInventory: () => ({ known: true, items: [] }), shared: {}, now: () => t, log: line => lines.push(line) }
  const state = { origin, failures: {} }
  while (await sweepOnce(ctx, state, execute, {})) { /* until the share is spent */ }
  assert.equal(cuts, Math.ceil(SWEEP_BUDGET_MS / 50000), 'four cuts of 50 s spend the three minutes')
  assert.match(lines.at(-1), /仮ブロックの撤去にこの 15 分で \d+ 分使ったため、残りは 15 分後にします/)
  t += SWEEP_WINDOW_MS
  assert.equal((await sweepOnce(ctx, state, execute, {})).done, true, 'the next window takes the rest')
})

// Live 2026-12-09 16:36-16:49 JST: the sweep took climb pillars in the hill east of the house (Y 88-100), the climb out
// left new ones higher up, and one dig-and-stack way of six minutes outran the share and rested only three.
test('a recorded footing above the base\'s height is not swept, and an outrun share rests a whole window', async () => {
  const { SWEEP_WINDOW_MS } = require('../src/modes/house/waterguard-scaffold-sweep')
  const origin = { x: 0, y: 64, z: 0, blueprint: 'waterguard-storage-rooftop', rotation: 0 }
  const f = waterguardWorld({ origin })
  const climb = { x: 20, y: 64 + 12, z: 5 }, low = { x: 20, y: 64 + 2, z: 5 }
  f.set(climb, received('dirt')); f.set(low, received('dirt'))
  const cells = [climb, low].map(position => ({ position, name: 'minecraft:dirt' }))
  const ledger = { cells: () => cells, drop: () => {} }
  assert.deepEqual(scaffoldLeftovers(origin, f.getBlock, ledger).map(s => s.position.y), [66], 'only the footing at the base\'s height')
  let t = 1_000_000
  const execute = async () => { t += 6 * 60000; return { status: 'completed' } }
  const ctx = { getBlock: f.getBlock, getFeet: () => ({ x: 0.5, y: 65, z: 7.5 }), getInventory: () => ({ known: true, items: [] }), shared: { scaffoldLedger: ledger }, now: () => t, log: () => {} }
  const state = { origin, failures: {} }
  assert.equal((await sweepOnce(ctx, state, execute, {})).done, true)
  f.set(low, received('dirt'))
  t += SWEEP_WINDOW_MS - 60000
  assert.equal(await sweepOnce(ctx, state, execute, {}), null, 'still resting a minute before the whole window')
  t += 60000
  assert.equal((await sweepOnce(ctx, state, execute, {})).done, true)
})
