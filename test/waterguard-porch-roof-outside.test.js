'use strict'
// The porch's top row and the ladder-top support are placed from the rim of the porch roof, reached from outside by
// a pillar of the Bot's own, and left by that pillar (src/modes/house/waterguard-approach.js `buildWalkTo`).
//
// Live 2026-12-02 16:30-16:38 JST, stage B3: the ladder's top rung and hatch not yet placed; out through the two iron
// doors, every stand on the porch roof was 「段階 roof-outside … No safe route found」 (the plain walk stacks nothing),
// and the place's own dig-and-stack way chose a stand on a slab and ran to 「BUILD_ROUTE_SEARCH_LIMIT・調べたマス 5888」.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { planBuildRoute } = require('../src/movement/build-route')
const { createHouseProtection } = require('../src/safety/house-protection')
const { accessLayout } = require('../src/modes/house/waterguard-access')
const { createWaterguardApproach } = require('../src/modes/house/waterguard-approach')

const origin = { x: 15325, y: 78, z: 11505, blueprint: 'waterguard-storage-rooftop', rotation: 0 }
const block = (name, properties = {}, boundingBox = 'block') => ({ known: true, name: `minecraft:${name}`, properties, boundingBox, extra: [] })
const CODES = {
  '#': block('cobblestone'), a: block('grass_block'), b: block('dirt'), c: block('coarse_dirt'), d: block('stone'), e: block('oak_log'),
  f: block('cobblestone_slab', { 'minecraft:vertical_half': 'top' }), g: block('vine', {}, 'empty'), h: block('oak_leaves'),
  i: block('stone_stairs', { upside_down_bit: 0, weirdo_direction: 0 }), j: block('chest'), k: block('ladder', { facing_direction: 4 }, 'empty'),
  l: block('torch', {}, 'empty'), m: block('crafting_table'), n: block('bed'),
  o: block('iron_door', { door_hinge_bit: 0, 'minecraft:cardinal_direction': 'east', open_bit: 0, upper_block_bit: 0 }),
  p: block('stone_stairs', { upside_down_bit: 0, weirdo_direction: 2 }), q: block('cobblestone_wall'), r: block('stone_stairs', { upside_down_bit: 0, weirdo_direction: 1 }),
  s: block('iron_door', { door_hinge_bit: 0, 'minecraft:cardinal_direction': 'north', open_bit: 1, upper_block_bit: 0 }), t: block('birch_sapling', {}, 'empty'),
  u: block('stone_button', {}, 'empty'), v: block('iron_door', { door_hinge_bit: 0, 'minecraft:cardinal_direction': 'east', open_bit: 0, upper_block_bit: 1 }),
  w: block('stone_button', {}, 'empty'), x: block('stone_button', {}, 'empty'),
  y: block('iron_door', { door_hinge_bit: 0, 'minecraft:cardinal_direction': 'north', open_bit: 0, upper_block_bit: 1 }), z: block('short_grass', {}, 'empty'),
  A: block('iron_ore'), B: block('cobblestone_slab', { 'minecraft:vertical_half': 'bottom' }), C: block('coal_ore'), D: block('copper_ore'),
  E: block('acacia_leaves'), F: block('acacia_log'), '.': block('air', {}, 'empty')
}
function terrain () {
  const grid = new Map()
  let y = null, row = 0
  for (const line of fs.readFileSync(path.join(__dirname, 'fixtures/waterguard-porch-roof-terrain.txt'), 'utf8').split('\n')) {
    if (line.startsWith('#') && line.startsWith('# ')) continue
    if (line.startsWith('y=')) { y = Number(line.slice(2)); row = 0; continue }
    if (!line.trim()) continue
    ;[...line].forEach((ch, i) => grid.set(`${15330 + i},${y},${11510 + row}`, CODES[ch]))
    row++
  }
  return (x, y, z) => grid.get(`${x},${y},${z}`) ?? (y < 77 ? CODES.d : y > 87 ? CODES['.'] : { known: false })
}
const protect = getBlock => { const overlay = createHouseProtection(() => ({ origin })); return (x, y, z) => overlay(getBlock(x, y, z), x, y, z) }
const plan = (getBlock, start, t) => planBuildRoute({ getBlock, start, target: t, done: a => a.x === t.x && a.y === t.y && a.z === t.z, blocks: 60, rise: 8, maxMs: 5000 })

test('received porch: from outside the outer door a pillar reaches the roof rim, and the way down is that pillar', () => {
  const getBlock = protect(terrain())
  const up = plan(getBlock, { x: 15342, y: 79, z: 11519 }, { x: 15341, y: 83, z: 11520 })
  assert.equal(up.ok, true, up.code)
  assert.deepEqual(up.steps.map(s => s.kind), ['walk', 'stack', 'stack', 'stack', 'walk'])
  // A stand on the roof's slabs is never a cell of the plan: the place's fallback must not choose one.
  assert.equal(plan(getBlock, { x: 15342, y: 79, z: 11519 }, { x: 15340, y: 82, z: 11520 }).ok, false)
  const pillar = new Set([79, 80, 81, 82].map(y => `15342,${y},11520`))
  const built = (x, y, z) => pillar.has(`${x},${y},${z}`) ? CODES['#'] : getBlock(x, y, z)
  const down = plan(built, { x: 15341, y: 83, z: 11520 }, { x: 15342, y: 79, z: 11519 })
  assert.equal(down.ok, true, down.code)
  assert.equal(down.steps.filter(s => s.kind === 'shaft').length, 3)
})

function setup () {
  const getBlock = terrain(), layout = accessLayout(origin)
  let feet = { ...layout.outer.outside }
  const walks = [], built = [], pressed = []
  const ctx = {
    getBlock, getFeet: () => feet, cancelled: () => false, now: () => 0, sleep: async () => {},
    hands: { walk: async to => { walks.push(to); return false }, why: () => 'No safe route found', block: getBlock },
    operations: { interactions: { useDoor: async () => true } },
    house: { useBlock: async options => { pressed.push(options.position); return false } }
  }
  const walkModule = require('../src/modes/player-build-walk'), original = walkModule.createBuildWalk
  walkModule.createBuildWalk = () => async target => { built.push(target); feet = { x: target.x, y: target.y, z: target.z }; return { ok: true } }
  return { ctx, layout, feet: () => feet, built, pressed, restore: () => { walkModule.createBuildWalk = original } }
}

test('outside, a rim stand on the porch roof: up by the dig-and-stack walk, not back in through the doors', async t => {
  const s = setup(); t.after(s.restore)
  const approach = createWaterguardApproach(s.ctx, { ...origin, constructionStage: 'starter' })
  const rim = { x: 15341.5, y: 83, z: 11520.5 }
  assert.equal(await approach.go(rim), true)
  assert.deepEqual(s.built, [rim])
  assert.equal(s.pressed.length, 0, 'no door button')
})

test('outside, a stand on the roof slabs: the dig-and-stack walk is not asked (its plan has no half-block floor)', async t => {
  const s = setup(); t.after(s.restore)
  const approach = createWaterguardApproach(s.ctx, { ...origin, constructionStage: 'starter' })
  assert.equal(await approach.go({ x: 15340.5, y: 82.5, z: 11520.5 }), false)
  assert.equal(s.built.length, 0)
  assert.equal(s.pressed.length, 0, 'no door button')
})

test('on the rim with no ladder down: the finish goes down the outside to the outer door', async t => {
  const s = setup(); t.after(s.restore)
  const approach = createWaterguardApproach(s.ctx, { ...origin, constructionStage: 'starter' })
  await approach.go({ x: 15341.5, y: 83, z: 11520.5 })
  assert.equal(await approach.finish(), true)
  assert.deepEqual(s.feet(), { x: s.layout.outer.outside.x, y: s.layout.outer.outside.y, z: s.layout.outer.outside.z })
})

// Live 2026-12-03 04:13-05:18 JST: with the ladder and its hatch standing, every roof slab watering from the pool side was
// 「段階 roof-outside … No safe route found」; the way in by the doors and up the ladder was never tried.
test('outside, a stand on the roof slabs with the hatch standing: in by the doors to climb the ladder', async t => {
  const s = setup(); t.after(s.restore)
  const model = require('../src/modes/house/waterguard-blueprint'), standing = model.standing
  model.standing = (step, ...rest) => step?.id === 'roof-hatch' ? true : standing(step, ...rest)
  t.after(() => { model.standing = standing })
  const logs = []
  const approach = createWaterguardApproach({ ...s.ctx, log: line => logs.push(line) }, { ...origin, constructionStage: 'starter' })
  assert.equal(await approach.go({ x: 15340.5, y: 82.5, z: 11520.5 }), false)
  assert.ok(logs.some(line => /外扉を入る向き/.test(line)), 'the way in by the outer door is tried')
  assert.ok(logs.some(line => /段階 roof-climb-in/.test(line)))
})

// Live 2026-12-03 07:12-07:15 JST: 509 stand failures and 1704 NO_BUILD_ROUTE plans in three minutes from the same feet.
test('a stand that failed from the same feet is not planned for again within half a minute', async t => {
  const s = setup(); t.after(s.restore)
  let plans = 0
  require('../src/modes/player-build-walk').createBuildWalk = () => async () => { plans++; return { ok: false, code: 'NO_BUILD_ROUTE' } }
  const approach = createWaterguardApproach({ ...s.ctx, shared: {} }, { ...origin, constructionStage: 'starter' })
  const rim = { x: 15341.5, y: 83, z: 11520.5 }
  assert.equal(await approach.go(rim), false)
  assert.equal(plans, 1)
  assert.equal(await approach.go(rim), false)
  assert.equal(plans, 1, 'no second plan from the same feet')
})

// Live 2026-12-03 07:13-07:15 JST: downOutside overwrote stage to 'roof-down-outside', so gateBlocked('leave-roof')
// stayed false and every different outside stand ran downOutside again from the same stranded feet.
test('a failed leave-roof gate blocks subsequent outside stands from the same feet', async t => {
  const s = setup(); t.after(s.restore)
  let plans = 0
  require('../src/modes/player-build-walk').createBuildWalk = () => async () => { plans++; return { ok: false, code: 'NO_BUILD_ROUTE' } }
  const feet = { x: 15332.5, y: 82.5, z: 11506.5 }
  const approach = createWaterguardApproach({ ...s.ctx, getFeet: () => feet, shared: {} }, { ...origin, constructionStage: 'starter' })
  assert.equal(await approach.go({ x: 15342.5, y: 79, z: 11519.5 }), false)
  assert.equal(plans, 1)
  assert.equal(await approach.go({ x: 15341.5, y: 79, z: 11519.5 }), false)
  assert.equal(plans, 1, 'leave-roof gate is recorded under its own name, not roof-down-outside')
})
