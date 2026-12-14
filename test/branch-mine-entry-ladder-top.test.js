'use strict'
// The Bot clinging to the shaft's top ladder rung finds the way to the entrance (src/modes/mining/mine-route.js
// `shaftHiddenBlock`). Live 2026-12-07 06:02-09:50 JST: feet (15318.7, 101.5, 11382.5) in the ladder cell at the
// shaft's top (topY 101), the entrance (15318.5, 101, 11384.5) two cells south; the whole shaft column was hidden from
// the build walk, so the plan had no start: 「NO_BUILD_ROUTE・調べたマス 2」 every 24 s for almost four hours.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { shaftHiddenBlock } = require('../src/modes/mining/mine-route')
const { planBuildRoute } = require('../src/movement/build-route')

const b = (name, properties = {}, boundingBox = 'block') => ({ known: true, name: `minecraft:${name}`, properties, boundingBox, extra: [] })
const shaft = {
  topY: 101,
  columns: [{ x: 15318, z: 11382 }, { x: 15318, z: 11383 }, { x: 15317, z: 11382 }, { x: 15317, z: 11383 }],
  approach: { x: 15318.5, y: 101, z: 11384.5 }
}
// Received terrain round the live shaft top (RC /blocks 2026-12-07 09:50-09:53 JST), simplified.
function world (x, y, z) {
  if (x === 15318 && z === 11382 && y >= 60 && y <= 101) return b('ladder', { facing_direction: 3 }, 'empty')
  if (z <= 11381) return y <= 103 ? b('stone') : b('air', {}, 'empty')
  if (x === 15319 && y === 101 && z === 11383) return b('torch', { torch_facing_direction: 'top' }, 'empty')
  if (x === 15319 && y === 101 && z === 11384) return b('crafting_table')
  if (x >= 15321) return y <= 104 ? b('stone') : b('air', {}, 'empty')
  if (y <= 99) return b('stone')
  if (y === 100) return x >= 15317 ? b('grass_block') : b('air', {}, 'empty')
  return b('air', {}, 'empty')
}

test('shaft columns: hidden below the cell under the top, an unmined floor there, real at the top and above', () => {
  const block = shaftHiddenBlock(world, shaft)
  assert.equal(block(15318, 99, 11383).known, false)
  assert.equal(block(15318, 100, 11383).name, 'minecraft:grass_block')
  assert.equal(block(15318, 100, 11383).natural, false)
  assert.equal(block(15318, 101, 11382).name, 'minecraft:ladder')
  assert.equal(block(15320, 50, 11383).name, 'minecraft:stone')
  assert.equal(shaftHiddenBlock(world, { columns: shaft.columns })(15318, 101, 11382).known, false, 'no topY: whole column hidden')
})

test('from the top ladder rung the build route reaches the entrance without digging the shaft', () => {
  const target = { x: 15318, y: 101, z: 11384 }
  const route = planBuildRoute({
    getBlock: shaftHiddenBlock(world, shaft), start: { x: 15318, y: 101, z: 11382 }, target, blocks: 0, allowShaft: false, pad: 7, rise: 5, maxNodes: 9000,
    done: p => p.x === target.x && p.y === target.y && p.z === target.z
  })
  assert.equal(route.ok, true, route.code)
  const dug = route.steps.flatMap(s => s.dig)
  assert.equal(dug.some(c => shaft.columns.some(p => p.x === c.x && p.z === c.z) && c.y < shaft.topY), false)
})

test('enterMine from the top rung takes the ladder up onto the top landing before any walk', async () => {
  const { enterMine } = require('../src/modes/mining/mine-route')
  const plan = { id: 'ladder-top', shaft: { ...shaft, bottomY: -55, ladder: { x: 15318, z: 11382, face: 3, support: { x: 15318, z: 11381 } },
    topLanding: { x: 15319.5, y: 101, z: 11382.5 } } }
  const branch = { plan }
  const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  let feet = { x: 15318.68, y: 101.51, z: 11382.49 }
  const moves = [], walks = []
  const receipt = async () => ({ status: 'completed', serverConfirmed: true })
  const ctx = {
    runtime: { raw: () => state, inventory: () => ({ known: true, items: [] }) },
    getFeet: () => feet, getBlock: world, cancelled: () => false, saveMine: async () => true, shared: {},
    hands: { feet: () => feet, block: world, approach: async () => false, walk: async target => { walks.push(target); feet = target; return true } },
    minePorts: {
      confirmPosition: receipt, walk: async target => { walks.push(target); feet = target; return receipt() },
      ladderMove: async ({ to }) => { moves.push({ from: { ...feet }, to }); feet = { ...to }; return receipt() },
      observe: async () => ({ status: 'blocked', code: 'TERRAIN_UNKNOWN' })
    }
  }
  await enterMine(ctx, branch)
  assert.equal(moves.length, 1, 'the ladder move ran from the rung')
  assert.deepEqual(moves[0].to, plan.shaft.topLanding)
  assert.ok(walks.every(p => !(Math.floor(p.x) === 15318 && Math.floor(p.z) === 11382)), 'no walk was asked from the rung')
})

test('a block over the head on the top rung is dug before the ladder moves the body off', async () => {
  const { enterMine } = require('../src/modes/mining/mine-route')
  const plan = { id: 'ladder-head', shaft: { ...shaft, bottomY: -55, ladder: { x: 15318, z: 11382, face: 3, support: { x: 15318, z: 11381 } },
    topLanding: { x: 15319.5, y: 101, z: 11382.5 } } }
  const branch = { plan }
  const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  const dug = new Set()
  const terrain = (x, y, z) => x === 15318 && z === 11382 && y === 103 && !dug.has('head') ? b('dirt') : world(x, y, z)
  let feet = { x: 15318.68, y: 101.51, z: 11382.49 }
  const order = []
  const receipt = async () => ({ status: 'completed', serverConfirmed: true })
  const ctx = {
    runtime: { raw: () => state, inventory: () => ({ known: true, items: [] }) },
    getFeet: () => feet, getBlock: terrain, cancelled: () => false, saveMine: async () => true, shared: {},
    hands: { feet: () => feet, block: terrain, approach: async () => false, walk: async target => { feet = target; return true } },
    minePorts: {
      confirmPosition: receipt, walk: async target => { feet = target; return receipt() },
      mine: async target => { order.push(['mine', target.y, target.onLadder === true]); dug.add('head'); return receipt() },
      ladderMove: async ({ to }) => { order.push(['ladder', to.y]); feet = { ...to }; return receipt() },
      observe: async () => ({ status: 'blocked', code: 'TERRAIN_UNKNOWN' })
    }
  }
  await enterMine(ctx, branch)
  assert.deepEqual(order.slice(0, 2), [['mine', 103, true], ['ladder', 101]], JSON.stringify(order))
})

// The approach is sound, but the landing beside the top rung is a block too low.
// Run the actual route planner and ladder geometry; simulate only movement and block receipts.
async function enterAcrossLanding ({ missing = true, confirmed = true, unknown, obstacle = false, wrongFace = false } = {}) {
  const { reachLayer } = require('../src/modes/mining/mine-route')
  const { createNavigator } = require('../src/movement/navigation')
  const { ladderPlan } = require('../src/movement/ladder-geometry')
  const topLanding = { x: 15319.5, y: 101, z: 11382.5 }
  const lower = { x: 15317.5, y: 97, z: 11382.5 }
  const ladder = { x: 15318, z: 11382, face: 3, support: { x: 15318, z: 11381 } }
  const branch = { plan: { id: 'entry', shaft: { ...shaft, bottomY: 97, topLanding, ladder, landings: [{ layer: 'upper', stand: lower }] } },
    shaft: { landings: { upper: true } } }
  const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  const air = b('air', {}, 'empty'), events = []
  let feet = { x: 15318.566, y: 101, z: 11384.631 }, filled = !missing
  const getBlock = (x, y, z) => {
    if (unknown === [x, y, z].join(',')) return { known: false }
    if (wrongFace && x === 15318 && z === 11382 && y === 100) return b('ladder', { facing_direction: 4 }, 'empty')
    if (x === 15319 && z === 11382 && y === 100) return filled ? b('cobblestone') : air
    if (x === 15319 && z === 11382 && y === 102 && obstacle) return b('stone')
    if (x === 15317 && z === 11382 && (y === 97 || y === 98)) return air
    if (y === 100 && (x === 15318 && z === 11383 || x === 15317 && z === 11384)) return air
    if (x === 15319 && z === 11384 && y === 102) return b('cobblestone')
    return world(x, y, z)
  }
  const nav = createNavigator({ world: { getBlock, revision: () => Number(filled) } })
  const receipt = () => ({ status: 'completed', serverConfirmed: true })
  const ctx = {
    runtime: { raw: () => state, inventory: () => ({ known: true, items: [{ slot: 0, name: 'minecraft:cobblestone', count: 2 }] }) },
    getFeet: () => feet, getBlock, cancelled: () => false, saveMine: async () => true, shared: {},
    hands: { feet: () => feet, block: getBlock },
    minePorts: {
      confirmPosition: receipt,
      walk: async target => {
        let pose = nav.physics.fromServer({ position: { ...feet, y: feet.y + 1.62 }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' })
        for (let i = 0; i < 20; i++) pose = nav.physics.step(pose, {})
        const route = nav.plan(pose, target, { maxDistance: 16 })
        events.push(['walk', target, route.ready])
        if (!route.ready) return { status: 'blocked', code: 'MINE_WALK_REFUSED', detail: route.code }
        feet = target
        return receipt()
      },
      place: async request => {
        events.push(['place', request.position, request.supportPurpose, request.holdSneak])
        filled = confirmed
        return receipt()
      },
      ladderMove: async request => {
        ladderPlan(request, getBlock, nav.physics)
        events.push(['ladder', request.to])
        feet = request.to
        return receipt()
      }
    }
  }
  const out = await reachLayer(ctx, branch, 'upper')
  return { out, events, topLanding, lower }
}

test('surface entry repairs a missing top floor before walking to the ladder and descending', async () => {
  const w = await enterAcrossLanding()
  assert.equal(w.out.serverConfirmed, true, JSON.stringify(w.out))
  assert.deepEqual(w.events, [['place', { x: 15319, y: 100, z: 11382 }, 'shaft_top_floor', true], ['walk', w.topLanding, true], ['ladder', w.lower]])
  const normal = await enterAcrossLanding({ missing: false })
  assert.deepEqual(normal.events, w.events.slice(1))
})

test('surface entry does not step onto an unconfirmed repair or fill with unknown terrain or obstructed headroom', async () => {
  const w = await enterAcrossLanding({ confirmed: false })
  assert.equal(w.out.code, 'MINE_RECEIPT_CHANGED')
  assert.deepEqual(w.events.map(e => e[0]), ['place'])
  const unknownCells = ['15319,100,11382', '15319,99,11382', '15318,100,11382', '15318,100,11381']
  for (const options of [...unknownCells.map(unknown => ({ unknown })), { obstacle: true }, { wrongFace: true }]) {
    const blocked = await enterAcrossLanding(options)
    assert.notEqual(blocked.out.status, 'completed')
    assert.deepEqual(blocked.events, [])
  }
})

test('leaving the mine with the top landing floor dug away puts the floor back from the top rung first', async () => {
  const { leaveMine } = require('../src/modes/mining/mine-route')
  const plan = { id: 'top-floor', scope: { profile: 'test', realmId: 'one', dimension: 'overworld' }, site: { anchor: { x: 15316, z: 11380 }, direction: 'east', length: 8, width: 8 },
    layers: [{ id: 'lower', y: -55 }], storage: [], shaft: { ...shaft, bottomY: 90,
    ladder: { x: 15318, z: 11382, face: 3, support: { x: 15318, z: 11381 } }, landings: [], topLanding: { x: 15319.5, y: 101, z: 11382.5 } } }
  const branch = { plan, shaft: { depth: 90, landings: {} }, progress: {} }
  const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  const placed = new Set()
  // Live 2026-12-07 10:46 JST: the floor under the top landing (15319, 100, 11382) was air, the stone under it kept.
  const terrain = (x, y, z) => {
    if (x === 15319 && y === 100 && z === 11382) return placed.has('floor') ? b('cobblestone') : b('air', {}, 'empty')
    if (x === 15318 && z === 11382 && y >= 90 && y <= 101) return b('ladder', { facing_direction: 3 }, 'empty')
    return world(x, y, z)
  }
  let feet = { x: 15318.5, y: 95, z: 11382.5 }
  const order = []
  const receipt = async () => ({ status: 'completed', serverConfirmed: true })
  const ctx = {
    runtime: { raw: () => state, inventory: () => ({ known: true, items: [{ slot: 0, name: 'minecraft:cobblestone', count: 42 }] }) },
    getFeet: () => feet, getBlock: terrain, cancelled: () => false, saveMine: async () => true, shared: {},
    hands: { feet: () => feet, block: terrain, approach: async () => false, walk: async target => { feet = target; return true } },
    minePorts: {
      confirmPosition: receipt, walk: async target => { order.push(['walk']); feet = target; return receipt() },
      place: async request => { order.push(['place', request.position.y, request.holdSneak === true]); placed.add('floor'); return receipt() },
      ladderMove: async ({ to, midLadderStop }) => { order.push(['ladder', to.y]); feet = midLadderStop ? { ...to, y: to.y - 0.17 } : { ...to }; return receipt() },
      observe: async () => ({ status: 'blocked', code: 'TERRAIN_UNKNOWN' })
    }
  }
  await leaveMine(ctx, branch)
  assert.deepEqual(order.slice(0, 3), [['ladder', 101], ['place', 100, true], ['ladder', 101]], JSON.stringify(order))
})

test('a surface job from the top rung with the landing floor gone puts the floor back and steps onto the landing', async () => {
  const { leaveTopRung } = require('../src/modes/mining/mine-route')
  const plan = { id: 'rung-exit', shaft: { ...shaft, bottomY: 90,
    ladder: { x: 15318, z: 11382, face: 3, support: { x: 15318, z: 11381 } }, landings: [], topLanding: { x: 15319.5, y: 101, z: 11382.5 } } }
  const branch = { plan, shaft: { depth: 90, landings: {} }, progress: {} }
  const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  const placed = new Set()
  const terrain = (x, y, z) => {
    if (x === 15319 && y === 100 && z === 11382) return placed.has('floor') ? b('cobbled_deepslate') : b('air', {}, 'empty')
    if (x === 15318 && z === 11382 && y >= 90 && y <= 101) return b('ladder', { facing_direction: 3 }, 'empty')
    return world(x, y, z)
  }
  // Live 2026-12-07 11:06-11:16 JST: (15318.7, 100.8, 11382.5).
  let feet = { x: 15318.7, y: 100.83, z: 11382.49 }
  const order = []
  const receipt = async () => ({ status: 'completed', serverConfirmed: true })
  const ctx = {
    runtime: { raw: () => state, inventory: () => ({ known: true, items: [{ slot: 0, name: 'minecraft:cobbled_deepslate', count: 48 }] }) },
    getFeet: () => feet, getBlock: terrain, cancelled: () => false, saveMine: async () => true, shared: {},
    hands: { feet: () => feet, block: terrain, approach: async () => false, walk: async target => { feet = target; return true } },
    minePorts: {
      confirmPosition: receipt, walk: async target => { order.push(['walk']); feet = target; return receipt() },
      place: async request => { order.push(['place', request.position.y, request.holdSneak === true]); placed.add('floor'); return receipt() },
      ladderMove: async ({ to }) => { order.push(['ladder', to.y]); feet = { ...to }; return receipt() },
      observe: async () => ({ status: 'blocked', code: 'TERRAIN_UNKNOWN' })
    }
  }
  const out = await leaveTopRung(ctx, branch)
  assert.deepEqual(order, [['place', 100, true], ['ladder', 101]], JSON.stringify(order))
  assert.equal(out?.serverConfirmed, true)
  assert.deepEqual(feet, plan.shaft.topLanding)
  assert.equal(await leaveTopRung(ctx, branch), null, 'off the rung: nothing to do')
})

test('a table craft from the top rung steps onto the landing before the table is used', async () => {
  const { createDragonSupplies } = require('../src/modes/dragon-supplies')
  const plan = { id: 'rung-exit', shaft: { ...shaft, bottomY: 90,
    ladder: { x: 15318, z: 11382, face: 3, support: { x: 15318, z: 11381 } }, landings: [], topLanding: { x: 15319.5, y: 101, z: 11382.5 } } }
  const branch = { plan, shaft: { depth: 90, landings: {} }, progress: {} }
  const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  const placed = new Set()
  const terrain = (x, y, z) => {
    if (x === 15319 && y === 100 && z === 11382) return placed.has('floor') ? b('cobbled_deepslate') : b('air', {}, 'empty')
    if (x === 15318 && z === 11382 && y >= 90 && y <= 101) return b('ladder', { facing_direction: 3 }, 'empty')
    return world(x, y, z)
  }
  // Live 2026-12-07 16:08-16:16 JST: (15318.7, 100.8, 11382.5), 「arrow を準備しています（8/32）。（作業台: …）」.
  let feet = { x: 15318.7, y: 100.83, z: 11382.49 }
  const order = []
  const receipt = async () => ({ status: 'completed', serverConfirmed: true })
  const ctx = {
    runtime: { raw: () => state, inventory: () => ({ known: true, items: [{ slot: 0, name: 'minecraft:cobbled_deepslate', count: 48 }, { slot: 1, name: 'minecraft:feather', count: 1 }, { slot: 2, name: 'minecraft:flint', count: 1 }, { slot: 3, name: 'minecraft:stick', count: 4 }] }) },
    getFeet: () => feet, getBlock: terrain, cancelled: () => false, saveMine: async () => true, shared: {}, memory: { early: { mine: { branch } } }, log: () => {},
    operations: { interactions: { openCraftingTable: async () => { order.push(['table']); throw new Error('サーバーから設置・使用の完了を確認できませんでした。') } }, crafting: { closeContainer () {} } },
    hands: { feet: () => feet, block: terrain, approach: async () => false, walk: async target => { feet = target; return true } },
    minePorts: {
      confirmPosition: receipt, walk: async target => { order.push(['walk']); feet = target; return receipt() },
      place: async request => { order.push(['place', request.position.y, request.holdSneak === true]); placed.add('floor'); return receipt() },
      ladderMove: async ({ to }) => { order.push(['ladder', to.y]); feet = { ...to }; return receipt() },
      observe: async () => ({ status: 'blocked', code: 'TERRAIN_UNKNOWN' })
    }
  }
  const out = await createDragonSupplies(ctx).acquire('arrow', 32)
  assert.equal(out?.done, false)
  assert.deepEqual(order, [['place', 100, true], ['ladder', 101], ['table']], 'off the rung, then the table: ' + JSON.stringify(order))
  assert.deepEqual(feet, plan.shaft.topLanding)
})

test('the top rung of a retired mine is left too, while the current mine is another', async () => {
  const { createDragonSupplies } = require('../src/modes/dragon-supplies')
  const plan = { id: 'rung-exit', shaft: { ...shaft, bottomY: 90,
    ladder: { x: 15318, z: 11382, face: 3, support: { x: 15318, z: 11381 } }, landings: [], topLanding: { x: 15319.5, y: 101, z: 11382.5 } } }
  const site = Object.freeze({ plan, shaft: { depth: 90, landings: {} }, progress: {} })
  const branch = { plan: { id: 'current', shaft: { ...shaft, topY: 71, ladder: { x: 15317, z: 11493, face: 3, support: { x: 15317, z: 11492 } }, columns: [{ x: 15317, z: 11493 }], topLanding: { x: 15318.5, y: 71, z: 11493.5 } } }, shaft: { depth: 48, landings: {} }, progress: {} }
  const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  const placed = new Set()
  const terrain = (x, y, z) => {
    if (x === 15319 && y === 100 && z === 11382) return placed.has('floor') ? b('cobbled_deepslate') : b('air', {}, 'empty')
    if (x === 15318 && z === 11382 && y >= 90 && y <= 101) return b('ladder', { facing_direction: 3 }, 'empty')
    return world(x, y, z)
  }
  // Live 2026-12-07 16:07-16:20 JST: on the retired site afb64709's top rung, the current mine 97200d47 elsewhere.
  let feet = { x: 15318.7, y: 100.83, z: 11382.49 }
  const order = []
  const receipt = async () => ({ status: 'completed', serverConfirmed: true })
  const ctx = {
    runtime: { raw: () => state, inventory: () => ({ known: true, items: [{ slot: 0, name: 'minecraft:cobbled_deepslate', count: 48 }, { slot: 1, name: 'minecraft:feather', count: 1 }, { slot: 2, name: 'minecraft:flint', count: 1 }, { slot: 3, name: 'minecraft:stick', count: 4 }] }) },
    getFeet: () => feet, getBlock: terrain, cancelled: () => false, saveMine: async () => true, shared: {}, memory: { early: { mine: { branch, sites: [site] } } }, log: () => {},
    operations: { interactions: { openCraftingTable: async () => { order.push(['table']); throw new Error('サーバーから設置・使用の完了を確認できませんでした。') } }, crafting: { closeContainer () {} } },
    hands: { feet: () => feet, block: terrain, approach: async () => false, walk: async target => { feet = target; return true } },
    minePorts: {
      confirmPosition: receipt, walk: async target => { order.push(['walk']); feet = target; return receipt() },
      place: async request => { order.push(['place', request.position.y, request.holdSneak === true]); placed.add('floor'); return receipt() },
      ladderMove: async ({ to }) => { order.push(['ladder', to.y]); feet = { ...to }; return receipt() },
      observe: async () => ({ status: 'blocked', code: 'TERRAIN_UNKNOWN' })
    }
  }
  const out = await createDragonSupplies(ctx).acquire('arrow', 32)
  assert.equal(out?.done, false)
  assert.deepEqual(order, [['place', 100, true], ['ladder', 101], ['table']], 'off the rung, then the table: ' + JSON.stringify(order))
  assert.deepEqual(feet, plan.shaft.topLanding)
})

test('with the top rung and its wall gone, the Bot steps off sideways onto the stand level with the highest rung', async () => {
  const { leaveTopRung } = require('../src/modes/mining/mine-route')
  const plan = { id: 'rung-gone', shaft: { ...shaft, bottomY: 90,
    ladder: { x: 15318, z: 11382, face: 3, support: { x: 15318, z: 11381 } }, landings: [], topLanding: { x: 15319.5, y: 101, z: 11382.5 } } }
  const branch = { plan, shaft: { depth: 90, landings: {} }, progress: {} }
  const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  const placed = new Map(), k = p => `${p.x},${p.y},${p.z}`
  // Live 2026-12-07 16:20 JST (RC /blocks): ladder Y99-100 only, (15318, 101, 11382) and its wall (15318, 101, 11381) air.
  const terrain = (x, y, z) => {
    const put = placed.get(k({ x, y, z }))
    if (put) return put === 'minecraft:ladder' ? b('ladder', { facing_direction: 3 }, 'empty') : b(put.replace('minecraft:', ''))
    if (x === 15319 && y === 100 && z === 11382) return b('air', {}, 'empty')
    if (x === 15318 && y === 101 && (z === 11382 || z === 11381)) return b('air', {}, 'empty')
    if (x === 15318 && z === 11382 && y >= 90 && y <= 100) return b('ladder', { facing_direction: 3 }, 'empty')
    return world(x, y, z)
  }
  let feet = { x: 15318.7, y: 100.83, z: 11382.49 }
  const order = []
  const receipt = async () => ({ status: 'completed', serverConfirmed: true })
  const items = [{ slot: 0, name: 'minecraft:cobbled_deepslate', count: 48 }, { slot: 1, name: 'minecraft:ladder', count: 4 }]
  const ctx = {
    runtime: { raw: () => state, inventory: () => ({ known: true, items }) },
    getFeet: () => feet, getBlock: terrain, cancelled: () => false, saveMine: async () => true, shared: {}, log: () => {},
    hands: { feet: () => feet, block: terrain, approach: async () => false, walk: async target => { feet = target; return true } },
    minePorts: {
      confirmPosition: receipt, walk: async target => { order.push(['walk']); feet = target; return receipt() },
      place: async request => { order.push(['place', request.name?.replace('minecraft:', ''), request.position.x, request.position.y, request.position.z]); placed.set(k(request.position), request.name ?? 'minecraft:cobbled_deepslate'); return receipt() },
      ladderMove: async ({ to }) => {
        if (to.y > 100 && terrain(15318, 101, 11382).name !== 'minecraft:ladder') { order.push(['ladder-refused']); return { status: 'blocked', code: 'LADDER_CONTINUITY_UNCONFIRMED' } }
        order.push(['ladder', to.y]); feet = { ...to }; return receipt()
      },
      observe: async () => ({ status: 'blocked', code: 'TERRAIN_UNKNOWN' })
    }
  }
  const out = await leaveTopRung(ctx, branch)
  assert.equal(out?.serverConfirmed, true, JSON.stringify({ out, order }))
  assert.deepEqual(order, [['ladder', 100]], 'no floor filled into the stand, no rung asked for: ' + JSON.stringify(order))
  assert.deepEqual(feet, { x: 15319.5, y: 100, z: 11382.5 })
  assert.equal(await leaveTopRung(ctx, branch), null, 'off the rung: nothing to do')
})

test('on the ground in a shaft column just under the top, the Bot walks out to the approach', async () => {
  const { leaveMine } = require('../src/modes/mining/mine-route')
  const plan = { id: 'rung-gone-2', layers: [], shaft: { ...shaft, bottomY: 90,
    ladder: { x: 15318, z: 11382, face: 3, support: { x: 15318, z: 11381 } }, landings: [], topLanding: { x: 15319.5, y: 101, z: 11382.5 } } }
  const branch = { plan, shaft: { depth: 90, landings: {} }, progress: {} }
  const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  // Live 2026-12-07 17:15 JST (RC /blocks): feet (15318.5, 100, 11383.5) on grass, the ladder up to Y100, Y101 air.
  const terrain = (x, y, z) => {
    if (x === 15318 && y === 101 && (z === 11382 || z === 11381)) return b('air', {}, 'empty')
    if (x === 15318 && z === 11382 && y >= 90 && y <= 100) return b('ladder', { facing_direction: 3 }, 'empty')
    if (x === 15318 && z === 11383 && y === 99) return b('grass_block')
    if (x === 15318 && z === 11383 && y >= 100) return b('air', {}, 'empty')
    if (x === 15318 && z === 11384 && y === 100) return b('cobbled_deepslate')
    return world(x, y, z)
  }
  let feet = { x: 15318.5, y: 100, z: 11383.5 }
  const order = []
  const receipt = async () => ({ status: 'completed', serverConfirmed: true })
  const ctx = {
    runtime: { raw: () => state, inventory: () => ({ known: true, items: [{ slot: 1, name: 'minecraft:ladder', count: 1 }] }) },
    getFeet: () => feet, getBlock: terrain, cancelled: () => false, saveMine: async () => true, shared: {}, log: () => {},
    hands: { feet: () => feet, block: terrain, approach: async () => false, walk: async target => { feet = target; return true } },
    minePorts: {
      confirmPosition: receipt, walk: async target => { order.push(['walk', target.x, target.y, target.z]); feet = { ...target }; return receipt() },
      place: async request => { order.push(['place', request.position]); return { status: 'blocked', code: 'MINE_FINISH_STAND_UNAVAILABLE' } },
      ladderMove: async () => { order.push(['ladder']); return { status: 'blocked', code: 'LADDER_CONTINUITY_UNCONFIRMED' } },
      observe: async () => ({ status: 'blocked', code: 'TERRAIN_UNKNOWN' })
    }
  }
  const out = await leaveMine(ctx, branch)
  assert.equal(out?.serverConfirmed, true, JSON.stringify({ out, order }))
  assert.deepEqual(order, [['walk', 15318.5, 101, 11384.5]])
})
