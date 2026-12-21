'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const model = require('../src/modes/house/waterguard-blueprint')
const { waterguardWorld, received } = require('./helpers/waterguard-world')
const { accessLayout, crossWaterguard, roofAccess, doorState, waterguardInside } = require('../src/modes/house/waterguard-access')
const { openDoor } = require('../src/modes/house/house-door')
const { leaveHouse } = require('../src/modes/house/house-exit')
const { createPhysics } = require('../src/movement/physics')
const { ladderPlan } = require('../src/movement/ladder-geometry')
const { approachHome } = require('../src/modes/dragon-early-home')

function fixture (rotation = 0, { staleFeet = false, keepOpen = false, noReceipt = false } = {}) {
  const world = waterguardWorld({ rotation }), layout = accessLayout(world.origin), clicks = [], walks = [], pending = []
  let feet = layout.outer.outside, clock = 1000
  const args = { origin: world.origin, getBlock: world.getBlock, getFeet: () => feet, aborted: () => false, now: () => clock,
    sleep: async ms => { clock += ms; for (const action of pending.splice(0)) { if (!keepOpen && action.until <= clock) world.setOpen(action.door.step, false); else pending.push(action) } },
    walk: async to => { walks.push(to); if (!staleFeet) feet = { ...to }; return true },
    useBlock: async options => {
      clicks.push(options)
      const door = [layout.inner, layout.outer].find(d => d.buttons.some(b => world.key(b.position) === world.key(options.position)))
      assert.ok(door, 'only a side button is clicked')
      const other = door === layout.inner ? layout.outer : layout.inner
      assert.equal(doorState(world.getBlock, other.step), 'closed', 'opposite door is received closed before a press')
      if (!noReceipt) { world.setOpen(door.step, true); pending.push({ door, until: clock + 1000 }) }
      return { status: 'completed' }
    }
  }
  return { world, layout, clicks, walks, args, getFeet: () => feet, setFeet: next => { feet = next } }
}

for (const rotation of [0, 90, 180, 270]) test(`rotated ${rotation}° base enters and leaves with the correct side buttons and one closed door at all times`, async () => {
  const f = fixture(rotation)
  assert.equal(await openDoor(f.args), true)
  assert.deepEqual(f.clicks.map(c => c.position), [f.layout.outer.buttons[0].position, f.layout.inner.buttons[1].position])
  assert.ok(waterguardInside(f.world.origin, f.getFeet()))
  assert.equal(doorState(f.world.getBlock, f.layout.inner.step), 'closed')
  assert.equal(doorState(f.world.getBlock, f.layout.outer.step), 'closed')
  assert.equal(await leaveHouse({ house: { origin: f.world.origin }, ...f.args, door: options => openDoor({ ...f.args, ...options }) }), true)
  assert.deepEqual(f.clicks.slice(2).map(c => c.position), [f.layout.inner.buttons[0].position, f.layout.outer.buttons[1].position])
  assert.ok(!waterguardInside(f.world.origin, f.getFeet()))
})

test('airlock cannot finish on click receipt alone, stale feet, a stuck opposite door, or an unreceived door', async () => {
  for (const options of [{ noReceipt: true }, { staleFeet: true }, { keepOpen: true }]) {
    const f = fixture(0, options)
    assert.equal(await crossWaterguard(f.args), false, JSON.stringify(options))
    assert.ok(f.clicks.length <= 2 && f.clicks.every(c => f.world.key(c.position) === f.world.key(f.layout.outer.buttons[0].position)), 'a failed first crossing never opens the second door')
  }
  const unknown = fixture(); unknown.world.set(unknown.layout.inner.step.position, { known: false })
  assert.equal(await crossWaterguard(unknown.args), false); assert.equal(unknown.clicks.length, 0)
  const cancelled = fixture(); cancelled.args.aborted = () => true
  assert.equal(await crossWaterguard(cancelled.args), false); assert.equal(cancelled.walks.length, 0)
})

test('construction can use the received empty entrance before doors are placed without assuming unknown is air', async () => {
  const f = fixture()
  for (const door of [f.layout.inner, f.layout.outer]) for (const cell of door.step.cells) f.world.set(cell, received('air'))
  assert.equal(await crossWaterguard(f.args), true); assert.equal(f.clicks.length, 0)
  const g = fixture(); for (const cell of g.layout.outer.step.cells) g.world.set(cell, { known: false })
  assert.equal(await crossWaterguard(g.args), false)
})

test('roof access checks the real JSON ladder geometry and requires server-confirmed landing and hatch closure', async () => {
  const f = fixture(), physics = createPhysics({ world: { getBlock: f.world.getBlock } }), toggles = [], plans = []
  f.setFeet(f.layout.bottom)
  const args = { ...f.args,
    useBlock: async options => { assert.deepEqual(options.position, f.layout.hatch.position); toggles.push(options.open); f.world.setOpen(f.layout.hatch, options.open); return true },
    ladderMove: async request => { plans.push(ladderPlan(request, f.world.getBlock, physics)); f.setFeet(request.to); return { status: 'completed', serverConfirmed: true } }
  }
  assert.equal(await roofAccess({ ...args, direction: 'up' }), true)
  assert.equal(await roofAccess({ ...args, direction: 'down' }), true)
  assert.deepEqual(toggles, [true, false, true, false])
  assert.equal(plans[0].maxY, f.world.origin.y + 6, 'aligned open hatch is the verified terminal contact')
  assert.equal(plans[1].direction, -1)
  assert.equal(await roofAccess({ ...args, direction: 'up', ladderMove: async request => { f.setFeet(request.to); return { status: 'completed', serverConfirmed: false } } }), false)
})

test('standing in the open hatch over the ladder, the way down takes the ladder from there (live 2026-12-02 17:18 JST)', async () => {
  const f = fixture(), walks = [], moves = []
  f.world.setOpen(f.layout.hatch, true)
  const hatch = f.layout.hatch.position
  f.setFeet({ x: hatch.x + 0.5175, y: hatch.y, z: hatch.z + 0.4269 })
  const args = { ...f.args,
    walk: async to => { walks.push(to); if (Math.abs(to.y - hatch.y) < 0.5) return false; f.setFeet(to); return true },
    useBlock: async options => { f.world.setOpen(f.layout.hatch, options.open); return true },
    ladderMove: async request => { moves.push(request); f.setFeet(request.to); return { status: 'completed', serverConfirmed: true } }
  }
  assert.equal(await roofAccess({ ...args, direction: 'down' }), true)
  assert.equal(moves.length, 1)
  assert.equal(moves[0].to.y, f.world.origin.y + 1)
  assert.equal(walks.some(to => Math.abs(to.y - hatch.y) < 0.5), false, 'no walk to the roof landing first')
})

test('all bed, table and furnace interaction targets remain inside the new house after rotation', () => {
  for (const rotation of [0, 90, 180, 270]) {
    const f = waterguardWorld({ rotation })
    for (const step of model.placements(f.origin).filter(s => ['bed', 'furnace', 'crafting_table'].includes(s.item))) assert.ok(waterguardInside(f.origin, { ...step.position, x: step.position.x + 0.5, z: step.position.z + 0.5 }))
  }
})

test('inside the room a short approach can still walk to a known furnace face, but a stale walk cannot claim arrival', async () => {
  for (const moved of [true, false]) {
    const f = fixture(), furnace = f.world.steps.find(step => step.item === 'furnace'), goals = []
    f.setFeet({ x: f.world.origin.x + 13.5, y: f.world.origin.y + 1, z: f.world.origin.z + 7.5 })
    const ctx = { ...f.args, shared: { playerHouse: { origin: f.world.origin } }, cancelled: () => false,
      operations: { quarry: { travelStatus: () => ({ busy: false }) } }, runtime: {}, goal: { step: value => goals.push(value) },
      hands: { walk: moved ? f.args.walk : async () => true, block: f.world.getBlock, feet: f.getFeet,
        useBlock: f.args.useBlock, approach: async () => false } }
    assert.equal(await approachHome(ctx, furnace.position, { open: true }), moved)
    assert.equal(f.clicks.length, 0)
    assert.equal(goals.length, moved ? 1 : 0)
  }
})

test('the expedition home entry dispatches through both iron doors before approaching the actual furnace', async () => {
  const f = fixture(), furnace = f.world.steps.find(step => step.item === 'furnace'), goals = []
  const ctx = { ...f.args, shared: { playerHouse: { origin: f.world.origin } }, cancelled: () => false, operations: { quarry: { travelStatus: () => ({ busy: false }) } }, runtime: {}, goal: { step: value => goals.push(value) },
    hands: { walk: f.args.walk, block: f.world.getBlock, feet: f.getFeet, useBlock: f.args.useBlock, approach: async target => { f.setFeet({ x: target.x + 0.5, y: target.y, z: target.z - 0.5 }); return true } } }
  assert.equal(await approachHome(ctx, furnace.position, { open: true }), true)
  assert.equal(f.clicks.length, 2)
  assert.deepEqual(goals, [`home:${furnace.position.x},${furnace.position.y},${furnace.position.z}`])
  f.setFeet(f.layout.roof)
  const before = f.clicks.length
  assert.equal(await approachHome(ctx, { x: f.layout.roof.x - 2.5, y: f.layout.roof.y, z: f.layout.roof.z - 0.5 }), true)
  assert.equal(f.clicks.length, before, 'a roof task already on the roof does not descend and climb again')
})

// Live 2026-12-04 08:32-08:36 JST (.local/incidents/porch-flood-0830-0845.log): water from an open wall cell
// flooded the porch (15337..15340,79,11517..11519); crossing outer/inner iron doors must opt into allowWater
// when the porch side holds shallow water instead of refusing dry-only walks.
test('entering and leaving through a flooded porch passes allowWater to walk and crosses both doors', async () => {
  const f = fixture(0)
  const flood = (x, z) => f.world.set({ x, y: f.world.origin.y + 1, z }, received('flowing_water', { liquid_depth: 3 }))
  for (let x = f.world.origin.x + 12; x <= f.world.origin.x + 15; x++) {
    for (let z = f.world.origin.z + 12; z <= f.world.origin.z + 14; z++) flood(x, z)
  }
  const walkCalls = []
  const args = {
    ...f.args,
    walk: async (to, opts) => {
      walkCalls.push({ to: { ...to }, allowWater: opts?.allowWater === true })
      const b = f.world.getBlock(Math.floor(to.x), Math.floor(to.y), Math.floor(to.z))
      if (/water/.test(b?.name ?? '') && opts?.allowWater !== true) return false
      f.setFeet({ ...to })
      return true
    }
  }
  assert.equal(await crossWaterguard({ ...args, direction: 'enter' }), true)
  assert.ok(walkCalls.some(c => c.allowWater === true), 'entering a flooded porch uses allowWater')
  assert.equal(doorState(f.world.getBlock, f.layout.outer.step), 'closed')
  assert.equal(doorState(f.world.getBlock, f.layout.inner.step), 'closed')

  walkCalls.length = 0
  assert.equal(await crossWaterguard({ ...args, direction: 'leave' }), true)
  assert.ok(walkCalls.some(c => c.allowWater === true), 'leaving through a flooded porch uses allowWater')
  assert.ok(!waterguardInside(f.world.origin, f.getFeet()))
})

// Live 2026-12-04 09:03-09:15 JST (.local/incidents/inside-0902-0915.log): leaveHome and approachHome
// stripped walk's second options argument, dropping allowWater when crossing the flooded porch.
test('leaveHome and approachHome forward allowWater when crossing a flooded porch', async () => {
  const { leaveHome } = require('../src/modes/house/leave-home')
  const f = fixture(0)
  for (let x = f.world.origin.x + 12; x <= f.world.origin.x + 15; x++) {
    for (let z = f.world.origin.z + 12; z <= f.world.origin.z + 14; z++) {
      f.world.set({ x, y: f.world.origin.y + 1, z }, received('flowing_water', { liquid_depth: 3 }))
    }
  }
  const walkCalls = []
  const walk = async (to, opts) => {
    walkCalls.push({ to: { ...to }, allowWater: opts?.allowWater === true })
    const b = f.world.getBlock(Math.floor(to.x), Math.floor(to.y), Math.floor(to.z))
    if (/water/.test(b?.name ?? '') && opts?.allowWater !== true) return false
    f.setFeet({ ...to })
    return true
  }
  const furnace = f.world.steps.find(step => step.item === 'furnace')
  const ctx = {
    ...f.args,
    shared: { playerHouse: { origin: f.world.origin } },
    cancelled: () => false,
    operations: { quarry: { travelStatus: () => ({ busy: false }) }, interactions: { useDoor: async () => true } },
    runtime: { mineLadderMove: async () => ({ status: 'completed', serverConfirmed: true }) },
    hands: { walk, block: f.world.getBlock, feet: f.getFeet, useBlock: f.args.useBlock, approach: async target => { f.setFeet({ x: target.x + 0.5, y: target.y, z: target.z - 0.5 }); return true }, why: () => null },
    log: () => {}
  }

  assert.equal(await approachHome(ctx, furnace.position, { open: false }), true)
  assert.ok(walkCalls.some(c => c.allowWater === true), 'approachHome forwards allowWater to hands.walk')

  walkCalls.length = 0
  f.setFeet({ ...f.layout.inner.inside })
  assert.equal(await leaveHome(ctx, { origin: f.world.origin }), true)
  assert.ok(walkCalls.some(c => c.allowWater === true), 'leaveHome forwards allowWater to hands.walk')
  assert.ok(!waterguardInside(f.world.origin, f.getFeet()))
})

// Live 2026-12-04 10:48 JST: floating above shallow porch water (feet at y=origin.y+2.15 over water at y=origin.y+1)
// must still be recognised as wet so walking through the outer door requests allowWater.
test('crossWaterguard treats feet floating just above shallow porch water as wet', async () => {
  const f = fixture(0)
  for (let x = f.world.origin.x + 12; x <= f.world.origin.x + 15; x++) {
    f.world.set({ x, y: f.world.origin.y + 1, z: f.world.origin.z + 14 }, received('water', { liquid_depth: 2 }))
  }
  f.setFeet({ x: f.layout.outer.inside.x - 1, y: f.world.origin.y + 2.15, z: f.layout.outer.inside.z })
  const walkCalls = []
  const args = {
    ...f.args,
    walk: async (to, opts) => {
      walkCalls.push({ to: { ...to }, allowWater: opts?.allowWater === true })
      if (opts?.allowWater !== true) return false
      f.setFeet({ ...to })
      return true
    }
  }
  assert.equal(await crossWaterguard({ ...args, direction: 'leave' }), true)
  assert.ok(walkCalls.every(c => c.allowWater === true), 'both approach to outer door and exit use allowWater')
  assert.ok(!waterguardInside(f.world.origin, f.getFeet()))
})
