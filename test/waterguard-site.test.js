'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const site = require('../src/modes/house/waterguard-site')
const model = require('../src/modes/house/waterguard-blueprint')
const { received, key } = require('./helpers/waterguard-world')

function flat ({ level = 64 } = {}) {
  const blocks = new Map(), stone = received('stone'), air = received('air')
  const getBlock = (x, y, z) => blocks.get(`${x},${y},${z}`) ?? (y < level ? stone : air)
  return { getBlock, blocks, set: (at, block) => blocks.set(key(at), block), center: { x: 0, y: level, z: 0 } }
}

test('an expedition can select a dry plot with the unneeded outer rim unobserved', async () => {
  const f = flat()
  const get = (x, y, z) => x >= 0 && x <= 15 && z >= 5 && z <= 12 ? f.getBlock(x, y, z) : { known: false }
  const find = () => site.findWaterguardSite(get, f.center, { radius: 0, starterOnly: true })
  assert.equal((await find())?.y, 64)
  f.set({ x: 5, y: 65, z: 8 }, { known: false })
  assert.equal(await find(), null)
})

test('the expedition clears the dry house, steps and entrance without filling the future water rim', () => {
  for (const rotation of [0, 90, 180, 270]) {
    const f = flat(), origin = { x: 3, y: 64, z: -8, rotation, blueprint: model.ID, constructionStage: 'starter' }
    const outside = model.transform([17, 2, 15], origin)
    const door = model.transform([13, 1, 9], origin)
    const hole = model.transform([6, -1, 9], origin)
    f.set(outside, received('oak_log'))
    f.set(door, received('birch_log'))
    f.set(hole, received('air'))
    const plan = () => site.preparationSteps(origin, f.getBlock, { starterOnly: true })
    assert.deepEqual(plan().steps.map(s => s.id), ['cut:' + key(door)])
    f.set(door, received('air'))
    assert.deepEqual(plan().steps.map(s => s.id), ['ground:' + key(hole)])
    assert.ok(site.preparationSteps(origin, f.getBlock).steps.some(s => s.id === 'cut:' + key(outside)))
  }
})

test('a covered recess behind the outer retaining edge is filled first in every orientation', () => {
  for (const rotation of [0, 90, 180, 270]) {
    const f = flat({ level: 60 }), origin = { x: 0, y: 64, z: 0, rotation, blueprint: model.ID }
    const step = dx => ({ position: model.transform([dx, -3, 7], origin) })
    const inner = step(0), rim = step(-1)
    f.set({ ...inner.position, y: 63 }, received('cobblestone'))
    f.set({ ...rim.position, y: 64 }, received('cobblestone'))
    const rank = site.coveredFillDepth(origin, f.getBlock)
    assert.ok(rank(inner) > rank(rim))
    f.set({ ...inner.position, y: 62 }, { known: false })
    assert.equal(site.coveredFillDepth(origin, f.getBlock)(inner), 0)
  }
})

test('site selection requires dry, received full terrain and known backing before persisting a plot', async () => {
  const f = flat()
  const origin = await site.findWaterguardSite(f.getBlock, f.center, { radius: 0, requireWater: false })
  assert.deepEqual(origin, { x: 0, y: 64, z: 0, blueprint: model.ID, rotation: 0 })
  assert.equal(site.preparationSteps(origin, f.getBlock).blocked, null)
  for (const bad of [
    { known: false },
    { ...received('stone'), extra: undefined },
    received('stone', {}, [received('water', { liquid_depth: 0 })]),
    received('magma'), received('mud'), received('farmland'), received('cactus'), received('sand'), received('gravel'),
    received('cobblestone_slab', { 'minecraft:vertical_half': 'top' }),
    { ...received('stone'), protected: true }
  ]) {
    assert.equal(site.ground(bad), false, bad.name ?? 'unknown')
    f.set({ x: -1, y: 63, z: -1 }, bad)
    assert.equal(await site.findWaterguardSite(f.getBlock, f.center, { radius: 0, requireWater: false }), null, bad.name ?? 'unknown')
  }
  f.set({ x: -1, y: 63, z: -1 }, received('stone'))
  f.set({ x: -1, y: 62, z: -1 }, { known: false })
  assert.equal(await site.findWaterguardSite(f.getBlock, f.center, { radius: 0, requireWater: false }), null, 'a surface alone does not prove the foundation below it')
})

test('a two-block lower column needs roof clearance at the common elevated floor height', async () => {
  const f = flat()
  for (const y of [62, 63]) f.set({ x: -1, y, z: -1 }, received('air'))
  assert.ok(await site.findWaterguardSite(f.getBlock, f.center, { radius: 0, requireWater: false }))
  f.set({ x: -1, y: 72, z: -1 }, { known: false })
  assert.equal(await site.findWaterguardSite(f.getBlock, f.center, { radius: 0, requireWater: false }), null, 'the low column originally surveyed only through y=71')
  f.set({ x: -1, y: 72, z: -1 }, received('air'))
  f.set({ x: -1, y: 73, z: -1 }, received('chest'))
  assert.equal(await site.findWaterguardSite(f.getBlock, f.center, { radius: 0, requireWater: false }), null)
})

test('production site selection requires a nearby received source-water surface at a comparable height', async () => {
  const f = flat(), source = { x: 19, y: 63, z: 0 }, options = { radius: 1 }
  assert.equal(await site.findWaterguardSite(f.getBlock, f.center, options), null)
  for (const bad of [received('water', { liquid_depth: 1 }), { ...received('water'), properties: {} }, { known: false }]) {
    f.set(source, bad)
    assert.equal(await site.findWaterguardSite(f.getBlock, f.center, options), null)
  }
  f.set(source, received('water', { liquid_depth: 0 }))
  assert.ok(await site.findWaterguardSite(f.getBlock, f.center, options))
  f.set({ ...source, y: 64 }, { known: false })
  assert.equal(await site.findWaterguardSite(f.getBlock, f.center, options), null)
  for (let y = 61; y <= 73; y++) f.set({ ...source, y }, received('air'))
  f.set({ ...source, y: 60 }, received('water', { liquid_depth: 0 }))
  assert.equal(await site.findWaterguardSite(f.getBlock, f.center, options), null, 'a source down an unproved pit is not a convenient construction supply')
})

test('preparation and resource reservation rotate the same foundation, preserve placed wet floors and resume from received cells', () => {
  for (const rotation of [0, 90, 180, 270]) {
    const origin = { x: 100, y: 64, z: -30, blueprint: model.ID, rotation }, f = flat({ level: 62 })
    const prepared = model.plan(origin), first = site.preparationSteps(origin, f.getBlock)
    assert.equal(first.blocked, null)
    assert.ok(first.steps.length > 760)
    const floor = new Set(prepared.floor.map(step => key(step.position)))
    for (const step of first.steps) {
      assert.equal(site.reservedCell({ origin }, step.position), true)
      assert.equal(floor.has(key(step.position)), false, 'the blueprint floor stays available for its upper wet slab')
      f.set(step.position, received('cobblestone'))
    }
    for (const step of prepared.floor) for (const cell of step.expectedCells) f.set(cell.position, received(cell.nativeItem, model.propertiesFor(cell), [received('water', { liquid_depth: 0 })]))
    assert.deepEqual(site.preparationSteps(origin, f.getBlock), { blocked: null, steps: [] })
    const inside = [[-1, -3, -1], [18, 9, 17], [6, 0, 6]]
    const outside = [[-2, 0, 0], [19, 0, 0], [0, 0, 18], [0, -4, 0], [0, 10, 0]]
    for (const p of inside) assert.equal(site.reservedCell({ origin }, model.transform(p, origin)), true)
    for (const p of outside) assert.equal(site.reservedCell({ origin }, model.transform(p, origin)), false)
    const unknown = model.transform([-1, -1, -1], origin)
    f.set(unknown, { known: false })
    assert.equal(site.preparationSteps(origin, f.getBlock).code, 'WATERGUARD_SITE_UNKNOWN')
  }
})

test('old homes, a chest-only base and every mine entrance landing stay outside the new plot', async () => {
  const origin = { x: 100, y: 64, z: 100, blueprint: model.ID, rotation: 90 }
  const ctx = { shared: { playerHouse: { origin, protectedOrigins: [{ x: 0, y: 64, z: 0 }] }, playerBase: { x: 30, y: 64, z: 30 } },
    memory: { early: { mine: { branch: { plan: { shaft: { approach: { x: 50, z: 50 }, topLanding: { x: 60, z: 60 }, column: { x: 70, z: 70 } } } } } } } }
  const previous = JSON.stringify(ctx), areas = site.protectedAreas(ctx)
  const inArea = p => areas.some(a => p.x >= a.minX && p.x <= a.maxX && p.z >= a.minZ && p.z <= a.maxZ)
  for (const p of [model.transform([18, 0, 17], origin), { x: 0, z: 0 }, { x: 30, z: 30 }, { x: 50, z: 50 }, { x: 60, z: 60 }, { x: 70, z: 70 }]) assert.equal(inArea(p), true)
  assert.equal(JSON.stringify(ctx), previous)
  const f = flat(), avoid = site.protectedAreas({ shared: { playerBase: { x: 8, y: 64, z: 8 } }, memory: {} })
  assert.equal(await site.findWaterguardSite(f.getBlock, f.center, { radius: 0, requireWater: false, avoid }), null)
  let reads = 0
  assert.equal(await site.findWaterguardSite(() => { reads++; return received('stone') }, f.center, { cancelled: () => true }), null)
  assert.equal(reads, 0)
})

test('a tree standing on the plot does not rule the plot out: its trunk and leaves are cut as the base is built', async () => {
  const f = flat()
  for (let y = 64; y <= 68; y++) f.set({ x: 8, y, z: 8 }, received('oak_log'))
  for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) f.set({ x: 8 + dx, y: 68, z: 8 + dz }, received('oak_leaves'))
  const origin = await site.findWaterguardSite(f.getBlock, f.center, { radius: 0, requireWater: false })
  assert.deepEqual(origin, { x: 0, y: 64, z: 0, blueprint: model.ID, rotation: 0 })
  assert.equal(site.treePart(received('oak_log')), true)
  assert.equal(site.treePart(received('stripped_oak_log')), false)
  assert.equal(site.treePart({ ...received('oak_log'), protected: true }), false)
  f.set({ x: 8, y: 66, z: 8 }, received('chest'))
  assert.equal(await site.findWaterguardSite(f.getBlock, f.center, { radius: 0, requireWater: false }), null, 'a placed block is not a tree')
})
test('a hilly plot is levelled first: natural ground above the floor and trees on it are cut before any fill', async () => {
  const f = flat()
  // A hill of three blocks in one corner of the plot: too much for the old two-block rule, within the levelling bounds.
  for (let x = 0; x <= 5; x++) for (let z = 0; z <= 5; z++) for (let y = 64; y <= 66; y++) f.set({ x, y, z }, received('dirt'))
  for (let y = 64; y <= 68; y++) f.set({ x: 10, y, z: 10 }, received('oak_log'))
  const origin = await site.findWaterguardSite(f.getBlock, f.center, { radius: 0, requireWater: false })
  assert.ok(origin, 'the hill does not rule the plot out')
  const prep = site.preparationSteps(origin, f.getBlock)
  assert.equal(prep.blocked, null)
  assert.ok(prep.steps.length > 0 && prep.steps.every(step => step.kind === 'cut'), 'cutting comes before filling')
  assert.ok(prep.steps.some(step => step.position.x === 10 && step.position.z === 10), 'the trunk inside the plot is cut')
  assert.ok(prep.steps.every(step => step.position.y > origin.y - 1))
  for (const step of prep.steps) f.set(step.position, received('air'))
  assert.ok(site.preparationSteps(origin, f.getBlock).steps.every(step => step.kind !== 'cut'))
})
test('sand, gravel and snow above the floor are levelled too, and falling blocks never count as ground under it', async () => {
  const f = flat()
  f.set({ x: 3, y: 64, z: 3 }, received('sand'))
  f.set({ x: 4, y: 64, z: 3 }, received('gravel'))
  f.set({ x: 5, y: 64, z: 3 }, received('snow'))
  const origin = { x: 0, y: 64, z: 0, blueprint: model.ID, rotation: 0 }
  const cuts = site.preparationSteps(origin, f.getBlock).steps.filter(step => step.kind === 'cut').map(step => key(step.position))
  for (const at of ['3,64,3', '4,64,3', '5,64,3']) assert.ok(cuts.includes(at), `${at} is cut`)
  assert.equal(site.ground(received('sand')), false)
  assert.equal(site.cuttable(received('sand')), true)
  assert.equal(site.cuttable(received('cobblestone')), false, 'the build\'s own cobblestone is never cut')
})
// Live 2026-11-30 12:03-12:21 JST: the rim column (15330, 74..77, 11522) stood open down to stone at y 73.
test('a hole that goes on below the plot\'s three ground layers is filled from its floor, a bottomless one is not', () => {
  const f = flat(), origin = { x: 0, y: 64, z: 0, blueprint: model.ID, rotation: 0 }, air = received('air')
  // The rim column at local (5, 17): open from y 64 down to y 59, stone below.
  for (let y = 59; y <= 64; y++) f.set({ x: 5, y, z: 17 }, air)
  const prep = site.preparationSteps(origin, f.getBlock)
  assert.equal(prep.blocked, null, prep.code)
  const fills = prep.steps.filter(step => step.position.x === 5 && step.position.z === 17).map(step => step.position.y)
  assert.deepEqual(fills, [59, 60, 61, 62, 63, 64], 'from the floor of the hole up')
  for (let y = 50; y <= 58; y++) f.set({ x: 5, y, z: 17 }, air)
  const deep = site.preparationSteps(origin, f.getBlock)
  assert.equal(deep.code, 'WATERGUARD_GROUND_UNSUPPORTED')
})

// Live 2026-11-30 22:08-22:13 JST: ground:15325..15328,76,11521 and 15326,76,11520, open cells in a row under the laid
// floor, each PLACEMENT_UNREACHED three times.
test('a run of open cells sealed under the floor is ground already; the same run with a way out is filled', () => {
  const f = flat(), origin = { x: 0, y: 64, z: 0, blueprint: model.ID, rotation: 0 }
  // Two below the floor's own fill, deep inside the plot: four cells in a row and one beside them.
  const run = [[5, 62, 8], [6, 62, 8], [7, 62, 8], [8, 62, 8], [6, 62, 7]].map(([x, y, z]) => ({ x, y, z }))
  for (const at of run) f.set(at, received('air'))
  const sealed = site.preparationSteps(origin, f.getBlock)
  assert.equal(sealed.blocked, null)
  assert.deepEqual(sealed.steps.filter(step => step.position.y === 62).map(step => step.id), [])
  // Opened to the sky: a shaft from one of them up through the ground.
  f.set({ x: 8, y: 63, z: 8 }, received('air'))
  const ids = site.preparationSteps(origin, f.getBlock).steps.map(step => step.id)
  assert.ok(ids.includes('ground:5,62,8') && ids.includes('ground:8,63,8'), ids.join(' '))
})

// Live 2026-12-02 03:13-04:05 JST: the outer wall's first waterlogged slabs spilled into the rim beside them where it was
// not yet filled. Called 「occupied」 the build stood; left alone the rim stayed a hole and the floor's watering never
// became ready. The running water is filled like an open cell.
test('a rim cell that the water of the build runs through is filled; a source on the plot is still occupied', () => {
  const f = flat(), origin = { x: 0, y: 64, z: 0, blueprint: model.ID, rotation: 0 }
  const rim = model.transform([-1, 0, 0], origin)
  f.set({ ...rim, y: 64 }, received('water', { liquid_depth: 1 }))
  f.set({ ...rim, y: 63 }, received('water', { liquid_depth: 9 }))
  const spilled = site.preparationSteps(origin, f.getBlock)
  assert.equal(spilled.blocked, null, JSON.stringify(spilled.blocked))
  const filled = spilled.steps.filter(step => step.position.x === rim.x && step.position.z === rim.z).map(step => step.position.y)
  assert.deepEqual(filled, [63, 64], 'from the bottom of the run up to the rim')
  assert.equal(site.flowing(received('water', { liquid_depth: 0 })), false)
  f.set({ ...rim, y: 64 }, received('water', { liquid_depth: 0 }))
  f.set({ ...rim, y: 63 }, received('stone'))
  assert.equal(site.preparationSteps(origin, f.getBlock).code, 'WATERGUARD_SITE_OCCUPIED')
})

// Live 2026-12-02 03:45-03:52 JST: ground:15325,77,11509, open under the floor's slab already laid at y 78.
test('an open cell under a block of the build that already stands is not asked to be filled', () => {
  const f = flat(), origin = { x: 0, y: 64, z: 0, blueprint: model.ID, rotation: 0 }
  const cell = model.plan(origin).floor[0].position, under = { ...cell, y: cell.y - 1 }
  f.set(under, received('air'))
  const open = site.preparationSteps(origin, f.getBlock)
  assert.ok(open.steps.some(step => step.id === `ground:${key(under)}`), 'with nothing over it the cell is filled')
  f.set(cell, received('cobblestone_slab', { 'minecraft:vertical_half': 'bottom' }))
  const covered = site.preparationSteps(origin, f.getBlock)
  assert.equal(covered.blocked, null)
  assert.ok(covered.steps.every(step => step.id !== `ground:${key(under)}`), 'the slab stands: nothing to fill for')
})

// Live 2026-12-02 07:09-07:31 JST: the dirt of the Bot's own way up to the wall's top stood on the laid floor, was
// levelled away after every use and built again for the next block of the top row.
test('what stands over a laid floor slab is the scaffold of the build, not ground to level; natural ground over bare ground still is', () => {
  const f = flat(), origin = { x: 0, y: 64, z: 0, blueprint: model.ID, rotation: 0 }
  const cell = model.plan(origin).floor[0].position, over = { ...cell, y: cell.y + 1 }
  f.set(over, received('dirt'))
  assert.ok(site.preparationSteps(origin, f.getBlock).steps.some(step => step.id === `cut:${key(over)}`), 'over bare ground the dirt is levelled')
  f.set(cell, received('cobblestone_slab', { 'minecraft:vertical_half': 'top' }))
  const laid = site.preparationSteps(origin, f.getBlock)
  assert.equal(laid.blocked, null)
  assert.ok(laid.steps.every(step => step.id !== `cut:${key(over)}`), 'over the laid slab it is left')
})
