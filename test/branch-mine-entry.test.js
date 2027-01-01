'use strict'

// The real expedition owner, supplies and mining entry. Only the server's terrain request is a stand-in:
// unknown ground stays unknown. The former entry left the house for an arbitrary ore-search heading instead.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createWorld, PICK } = require('./helpers/dragon-goal-world')
const { enterMine } = require('../src/modes/mining/mine-route')

test('the expedition asks the planned mine to observe unknown terrain before acquiring iron', async t => {
  const observed = [], trips = [], digs = []
  const unknown = () => ({ known: false })
  const w = await createWorld(t, {
    items: [PICK], getBlock: unknown,
    step: ctx => ctx.supplies.acquire('raw_iron', 4),
    ports: () => ({ getBlock: unknown,
      travelTo: async input => { trips.push(input); return false },
      hands: { block: unknown, canMine: () => false, mine: async at => { digs.push(at); return false } },
      minePorts: { observe: async cells => { observed.push(cells); return { status: 'blocked', code: 'TERRAIN_UNKNOWN' } } }
    })
  })
  w.raw.runtimeEntityId = '1'
  await w.pass(2000, { tickMs: 2000 })
  assert.equal(trips.length, 0, 'an ore shortage does not start the old arbitrary search trip')
  assert.equal(digs.length, 0, 'unknown terrain is not excavated')
  assert.ok(observed.length > 0, 'the actual mining controller requested the missing terrain')
  assert.equal(w.raw.inventory.items.some(row => row.name === 'minecraft:raw_iron'), false)
})

test('when an ordinary surface hop fails, a bounded route still requires a received entrance position', async () => {
  const to = { x: 16.5, y: 64, z: 0.5 }
  const branch = { plan: { shaft: { columns: [{ x: 16, z: 1 }], approach: to } } }
  const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  let feet = { x: 0.5, y: 64, z: 0.5 }, arrivalConfirmed = false
  const saved = [], walks = []
  const receipt = async target => ({ status: 'completed',
    serverConfirmed: arrivalConfirmed && ['x', 'y', 'z'].every(axis => feet[axis] === target[axis]) })
  const getBlock = (x, y, z) => ({
    known: y === 63 || y === 64 || y === 65,
    name: y === 63 ? 'minecraft:stone' : 'minecraft:air',
    boundingBox: y === 63 ? 'block' : 'empty'
  })
  const ctx = {
    runtime: { raw: () => state, inventory: () => ({ known: true, items: [] }) },
    getFeet: () => feet, getBlock, cancelled: () => false,
    saveMine: async () => { saved.push(branch.intent && structuredClone(branch.intent)); return true },
    hands: {
      feet: () => feet, block: getBlock, approach: async () => false,
      walk: async target => { walks.push(target); feet = target; return true }
    },
    minePorts: { confirmPosition: receipt, walk: receipt }
  }
  const unconfirmed = await enterMine(ctx, branch)
  assert.ok(walks.length >= 2, 'the route used short steps to cross the distance: ' + JSON.stringify(unconfirmed))
  assert.deepEqual(feet, to)
  assert.equal(unconfirmed.serverConfirmed, false)
  assert.equal(saved[0].purpose, 'mine_entry', 'the exact approach is saved before movement')
  assert.equal(branch.intent.purpose, 'mine_entry', 'the originally sent movement remains awaiting proof')
  arrivalConfirmed = true
  assert.equal((await enterMine(ctx, branch)).serverConfirmed, true)
  assert.equal(branch.intent, undefined)
})

test('returning from distant supplies travels to the fixed site, then verifies the exact entrance', async () => {
  const to = { x: 96.5, y: 64, z: 24.5 }, branch = { plan: { shaft: { approach: to } } }
  const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  let feet = { x: 0.5, y: 58, z: 24.5 }
  const calls = []
  const ctx = {
    runtime: { raw: () => state, inventory: () => ({ known: true, items: [] }) },
    getFeet: () => feet, cancelled: () => false, saveMine: async () => true,
    travelTo: async (input, { aborted }) => {
      calls.push(['travel', input.destination])
      assert.equal(aborted(), false)
      feet = { ...to, x: to.x - 19 }
      return { phase: 'arrived' }
    },
    hands: { approach: async point => { calls.push(['approach', point]); feet = { ...point, x: point.x - 1 }; return true } },
    minePorts: { walk: async point => { calls.push(['walk', point]); feet = point; return { status: 'completed', serverConfirmed: true } } }
  }
  const result = await enterMine(ctx, branch)
  assert.deepEqual(calls, [['travel', { x: 96, y: 64, z: 24 }], ['approach', to], ['walk', to]])
  assert.equal(result.serverConfirmed, true)
  assert.equal(branch.intent, undefined)
})

test('a confirmed clear entrance can be walked after a recorded workstation is broken even if pickup is pending', async () => {
  const to = { x: 2.5, y: 64, z: 0.5 }, at = { x: 2, y: 64, z: 0 }
  const branch = { plan: { shaft: { approach: to } } }
  const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  let feet = { x: 0.5, y: 64, z: 0.5 }, block = 'crafting_table', clear = false
  const calls = []
  const ctx = {
    runtime: { raw: () => state, inventory: () => ({ known: true, items: [] }) },
    getFeet: () => feet, cancelled: () => false, saveMine: async () => true,
    getBlock: () => ({ known: true, name: 'minecraft:' + block }),
    operations: { playerWorkstations: { recoverAt: async target => {
      calls.push(['recover', target])
      if (clear) block = 'air'
      return { phase: 'deferred', code: clear ? 'STATION_PICKUP_UNREACHABLE' : 'STATION_MINING_DENIED', collected: false }
    } } },
    minePorts: { walk: async point => { calls.push(['walk', point]); feet = point; return { status: 'completed', serverConfirmed: true } } }
  }
  assert.equal((await enterMine(ctx, branch)).code, 'MINE_ENTRY_UNREACHABLE')
  assert.deepEqual(calls, [['recover', at]])
  clear = true
  assert.equal((await enterMine(ctx, branch)).serverConfirmed, true)
  assert.deepEqual(calls, [['recover', at], ['recover', at], ['walk', to]])
})

// Live 2026-12-03 11:09-11:15 JST: inside the Waterguard beside the furnace, 「採掘場の入口への道を作れません
// （NO_BUILD_ROUTE）」 for six minutes; the walls may not be dug, the way out is the door.
test('from inside the home the entry leaves by its door first; a door that does not let the Bot out is said', async () => {
  const to = { x: 16.5, y: 64, z: 0.5 }
  const branch = { plan: { shaft: { columns: [{ x: 16, z: 1 }], approach: to } } }
  const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  const feet = { x: 0.5, y: 64, z: 0.5 }, order = []
  const ctx = {
    runtime: { raw: () => state, inventory: () => ({ known: true, items: [] }) },
    getFeet: () => feet, getBlock: () => ({ known: false }), cancelled: () => false, saveMine: async () => true,
    operations: { interactions: {} },
    hands: { feet: () => feet, block: () => ({ known: false }), approach: async () => { order.push('approach'); return false }, walk: async () => { order.push('walk'); return false } },
    leaveHome: async () => { order.push('leave'); return false },
    minePorts: {}
  }
  const out = await enterMine(ctx, branch)
  assert.equal(out.code, 'MINE_ENTRY_UNREACHABLE')
  assert.match(out.detail ?? JSON.stringify(out), /家の扉から外へ出られませんでした/)
  assert.deepEqual(order, ['leave'])
  ctx.leaveHome = async () => { order.push('left'); return true }
  await enterMine(ctx, branch)
  assert.equal(order[1], 'left')
  assert.ok(order.includes('approach'), order.join(' '))
})

test('an entrance whose floor was dug away is filled back before the walk onto it (live 2026-12-07 11:51 JST)', async () => {
  const to = { x: 16.5, y: 64, z: 0.5 }
  const branch = { plan: { shaft: { columns: [{ x: 16, z: 1 }], approach: to } } }
  const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  let feet = { x: 14.5, y: 64, z: 0.5 }
  const placed = new Set(), places = []
  const getBlock = (x, y, z) => {
    const ground = y <= 62 || y === 63 && !(x === 16 && z === 0 && !placed.has('16,63,0'))
    return { known: true, name: ground ? 'minecraft:stone' : 'minecraft:air', boundingBox: ground ? 'block' : 'empty' }
  }
  const ok = async () => ({ status: 'completed', serverConfirmed: true })
  const ctx = {
    runtime: { raw: () => state, inventory: () => ({ known: true, items: [{ name: 'minecraft:cobblestone', count: 10, slot: 0 }] }) },
    getFeet: () => feet, getBlock, cancelled: () => false, saveMine: async () => true,
    hands: {
      feet: () => feet, block: getBlock, approach: async () => false,
      walk: async target => { feet = target; return true }
    },
    minePorts: { confirmPosition: ok, observe: ok,
      walk: async target => {
        if (!placed.has('16,63,0')) return { status: 'blocked', code: 'MINE_WALK_REFUSED' }
        feet = target; return { status: 'completed', serverConfirmed: true }
      },
      place: async ({ position }) => { places.push(position); placed.add(`${position.x},${position.y},${position.z}`); return { status: 'completed', serverConfirmed: true } } }
  }
  let out
  for (let i = 0; i < 6 && !(out?.serverConfirmed && feet.x === to.x); i++) out = await enterMine(ctx, branch)
  assert.deepEqual(places[0], { x: 16, y: 63, z: 0 }, JSON.stringify({ out, places }))
  assert.equal(out.serverConfirmed, true, JSON.stringify(out))
})

// The approach floor is gone but its support remains. Exercise the real walk proof,
// stand search, click selection and placement receipt; only the game is simulated.
function missingEntryFloor ({ x = 16.434, west = true, proof = true } = {}) {
  const { createMineActions } = require('../src/modes/mining/mine-actions')
  const { createMineLighting } = require('../src/modes/mining/mine-lighting')
  const approach = { x: 16.5, y: 64, z: 0.5 }
  const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  const branch = { plan: { scope: { profile: 'test', realmId: 'one', dimension: 'overworld' },
    shaft: { columns: [{ x: 16, z: -1 }], approach } } }
  const stack = { name: 'minecraft:cobblestone', count: 4, slot: 0 }
  let feet = { x, y: 63, z: 0.364 }
  const walks = [], previews = [], places = []
  const getBlock = (x, y, z) => {
    // North is the shaft, east is occupied, south drops away. West is the only safe exit.
    if (x === 15 && z === 0 && y === 62 && !west) return { known: false }
    let name = y <= 62 && (x === 16 && [0, -1].includes(z) || x === 15 && z === 0) ? 'grass_block' : 'air'
    if (x === 17 && z === 0 && y <= 65) name = y === 64 ? 'crafting_table' : 'stone'
    if (x === 16 && y === 63 && z === 0 && places.length) name = 'cobblestone'
    return { known: true, name: 'minecraft:' + name, boundingBox: name === 'air' ? 'empty' : 'block', extra: [] }
  }
  const ctx = {
    runtime: { raw: () => state, inventory: () => ({ known: true, items: [stack] }), mineConfirmPosition: async () => ({ serverConfirmed: proof }) },
    getBlock, getFeet: () => feet, shared: {}, memory: { early: { mine: { branch } } }, cancelled: () => false, saveMine: async () => true,
    hands: { block: getBlock, feet: () => feet, walk: async target => {
      if (target.y === 64 && !places.length) return false
      walks.push(target); feet = { ...target }; return true
    } },
    operations: { interactions: {
      previewHouseBlock: ({ position }) => {
        previews.push(feet)
        const overlap = feet.x + 0.3 > position.x && feet.x - 0.3 < position.x + 1 &&
          feet.z + 0.3 > position.z && feet.z - 0.3 < position.z + 1 && feet.y < position.y + 1 && feet.y + 1.8 > position.y
        return overlap ? { ready: false, errors: ['自分に重なる場所には設置できません。'] } : { ready: true }
      },
      placeHouseBlock: async ({ position }) => { places.push(position); stack.count-- }
    } }
  }
  const actions = createMineActions(ctx)
  ctx.minePorts = { ...actions, lighting: createMineLighting(ctx, actions) }
  return { ctx, branch, walks, previews, places, approach }
}

test('entry floor repair steps clear of the hole and its rim before placing once and entering', async () => {
  for (const x of [16.434, 15.91]) {
    const w = missingEntryFloor({ x })
    const out = await enterMine(w.ctx, w.branch)
    assert.equal(out.serverConfirmed, true, JSON.stringify(out))
    assert.deepEqual(w.previews, [{ x: 15.5, y: 63, z: 0.5 }])
    assert.deepEqual(w.places, [{ x: 16, y: 63, z: 0 }])
    assert.deepEqual(w.ctx.getFeet(), w.approach)
    assert.equal(w.branch.pendingAction, undefined)
  }
})

test('entry floor repair never clicks from a shaft, unknown ground or an unconfirmed sidestep', async () => {
  for (const options of [{ west: false }, { proof: false }]) {
    const w = missingEntryFloor(options)
    const out = await enterMine(w.ctx, w.branch)
    assert.notEqual(out.status, 'completed')
    assert.deepEqual(w.walks, options.west === false ? [] : [{ x: 15.5, y: 63, z: 0.5 }])
    assert.deepEqual(w.previews, [])
    assert.deepEqual(w.places, [])
  }
})

test('entry floor repair honours pending placement and interrupted walk receipts', async () => {
  const w = missingEntryFloor()
  const pending = { kind: 'place', key: 'place:16,63,0' }
  w.branch.pendingAction = pending
  assert.equal((await enterMine(w.ctx, w.branch)).code, 'MINE_ACTION_UNCONFIRMED')
  assert.equal(w.branch.pendingAction, pending)
  assert.deepEqual(w.walks, [])
  assert.deepEqual(w.previews, [])

  const moved = missingEntryFloor()
  moved.ctx.runtime.mineConfirmPosition = async () => {
    moved.ctx.runtime.raw().connectionId = 'new'
    return { serverConfirmed: true }
  }
  assert.equal((await enterMine(moved.ctx, moved.branch)).status, 'interrupted')
  assert.deepEqual(moved.previews, [])
})

// Live 2027-01-01 10:15-10:32 JST: a creeper's crater, the entrance's floor and the cell under it both air.
test('a hole two deep under the entrance is filled from its ground up, and the entrance is reached', async () => {
  const to = { x: 16.5, y: 64, z: 0.5 }
  const branch = { plan: { shaft: { columns: [{ x: 16, z: 1 }], approach: to } } }
  const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  let feet = { x: 14.5, y: 64, z: 0.5 }
  const placed = new Set(), places = []
  const getBlock = (x, y, z) => {
    const ground = y <= 63 && !(x === 16 && z === 0 && y >= 62 && !placed.has(`16,${y},0`))
    return { known: true, name: ground ? 'minecraft:stone' : 'minecraft:air', boundingBox: ground ? 'block' : 'empty' }
  }
  const ok = async () => ({ status: 'completed', serverConfirmed: true })
  const ctx = {
    runtime: { raw: () => state, inventory: () => ({ known: true, items: [{ name: 'minecraft:cobblestone', count: 10, slot: 0 }] }) },
    getFeet: () => feet, getBlock, cancelled: () => false, saveMine: async () => true,
    hands: { feet: () => feet, block: getBlock, approach: async () => false, walk: async target => { feet = target; return true } },
    minePorts: { confirmPosition: ok, observe: ok,
      walk: async target => {
        if (!placed.has('16,63,0')) return { status: 'blocked', code: 'MINE_WALK_REFUSED' }
        feet = target; return { status: 'completed', serverConfirmed: true }
      },
      place: async ({ position }) => { places.push(position); placed.add(`${position.x},${position.y},${position.z}`); return { status: 'completed', serverConfirmed: true } } }
  }
  let out
  for (let i = 0; i < 6 && !(out?.serverConfirmed && feet.x === to.x); i++) out = await enterMine(ctx, branch)
  assert.deepEqual(places, [{ x: 16, y: 62, z: 0 }, { x: 16, y: 63, z: 0 }], JSON.stringify(out))
  assert.equal(out.serverConfirmed, true, JSON.stringify(out))
})

test('the shaft wall the Bot stands in is placed from beside it', async () => {
  const w = missingEntryFloor()
  const { fillCell } = require('../src/modes/mining/mine-shaft')
  const out = await fillCell(w.ctx, w.branch, { x: 16, y: 63, z: 0 }, 'shaft')
  assert.equal(out.status, 'completed', JSON.stringify(out))
  assert.deepEqual(w.previews, [{ x: 15.5, y: 63, z: 0.5 }])
  assert.deepEqual(w.places, [{ x: 16, y: 63, z: 0 }])
})

test('a worn shaft top is entered from beside its highest rung (live 2026-12-07 13:26 JST)', async () => {
  const to = { x: 16.5, y: 64, z: 0.5 }
  const branch = { plan: { shaft: { columns: [{ x: 18, z: 0 }, { x: 18, z: 1 }], ladder: { x: 18, z: 0 }, topY: 64, bottomY: 0, approach: to } } }
  const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  let feet = { x: 16.5, y: 61, z: 2.5 }
  const getBlock = (x, y, z) => {
    if (x === 18 && z === 0 && y >= 1 && y <= 61) return { known: true, name: 'minecraft:ladder', boundingBox: 'empty' }
    const ground = y <= 60
    return { known: true, name: ground ? 'minecraft:stone' : 'minecraft:air', boundingBox: ground ? 'block' : 'empty' }
  }
  const walks = [], logs = []
  const ok = async () => ({ status: 'completed', serverConfirmed: true })
  const ctx = {
    runtime: { raw: () => state, inventory: () => ({ known: true, items: [] }) },
    getFeet: () => feet, getBlock, cancelled: () => false, saveMine: async () => true,
    hands: { feet: () => feet, block: getBlock, approach: async () => false,
      walk: async target => { walks.push(target); feet = { ...target }; return true } },
    log: line => logs.push(line),
    minePorts: { confirmPosition: ok, observe: ok, walk: async target => { if (getBlock(Math.floor(target.x), Math.floor(target.y) - 1, Math.floor(target.z)).boundingBox !== 'block') return { status: 'blocked', code: 'MINE_WALK_REFUSED' }; feet = { ...target }; return { status: 'completed', serverConfirmed: true } } }
  }
  let out
  for (let i = 0; i < 6 && out?.code !== 'MINE_LOW_TOP' && out?.code !== 'MINE_INSIDE'; i++) out = await enterMine(ctx, branch)
  assert.ok(['MINE_LOW_TOP', 'MINE_INSIDE'].includes(out?.code), JSON.stringify({ out, feet, logs, walks }))
  assert.equal(Math.floor(feet.y), 61)
  assert.equal(Math.abs(Math.floor(feet.x) - 18) + Math.abs(Math.floor(feet.z) - 0), 1, 'beside the highest rung')
})

test('out of a worn shaft over the stand beside its highest rung (live 2026-12-07 14:37 JST)', async () => {
  const { leaveMine } = require('../src/modes/mining/mine-route')
  const to = { x: 16.5, y: 64, z: 0.5 }
  const branch = { plan: { shaft: { columns: [{ x: 18, z: 0 }, { x: 18, z: 1 }], ladder: { x: 18, z: 0 }, topY: 64, bottomY: 0, approach: to } } }
  const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  let feet = { x: 18.5, y: 61.6, z: 0.5 }
  const getBlock = (x, y, z) => {
    if (x === 18 && z === 0 && y >= 1 && y <= 61) return { known: true, name: 'minecraft:ladder', boundingBox: 'empty' }
    const ground = y <= 60
    return { known: true, name: ground ? 'minecraft:stone' : 'minecraft:air', boundingBox: ground ? 'block' : 'empty' }
  }
  const moves = []
  const ctx = {
    runtime: { raw: () => state, inventory: () => ({ known: true, items: [] }) },
    getFeet: () => feet, getBlock, cancelled: () => false, saveMine: async () => true,
    minePorts: { ladderMove: async ({ to: dest }) => { moves.push(dest); feet = { ...dest }; return { status: 'completed', serverConfirmed: true } },
      walk: async dest => { moves.push(dest); feet = { ...dest }; return { status: 'completed', serverConfirmed: true } },
      confirmPosition: async () => ({ status: 'completed', serverConfirmed: true }), observe: async () => ({ status: 'completed', serverConfirmed: true }) }
  }
  const out = await leaveMine(ctx, branch)
  assert.equal(out.code, 'MINE_OUTSIDE', JSON.stringify({ out, moves }))
  assert.deepEqual({ x: Math.floor(feet.x), y: feet.y, z: Math.floor(feet.z) }, { x: 18, y: 61, z: 1 })
  // At the lower dismount inside the original shaft, the next surface
  // supply must not repeatedly claim another exit from the same place.
  const { insideMine } = require('../src/modes/mining/mine-location')
  const { beforeSurfaceSupply } = require('../src/modes/mining/mine-controller')
  Object.assign(branch.plan, { scope: { profile: 'test', realmId: 'one', dimension: 'overworld' },
    site: { direction: 'east', anchor: { x: 16, z: 0 }, width: 32, length: 32 } })
  branch.shaft = { entry: true }
  ctx.memory = { early: { mine: { branch } } }
  assert.equal(insideMine(ctx, branch), false)
  assert.equal(await beforeSurfaceSupply(ctx), null)
  assert.equal(insideMine({ ...ctx, getBlock: () => ({ known: false }) }, branch), true)
  assert.equal(insideMine({ ...ctx, getFeet: () => ({ ...feet, y: 61.4 }) }, branch), true)
  assert.equal(insideMine({ ...ctx, getFeet: () => ({ ...feet, z: 0.5 }) }, branch), true)
})

test('a block over the stand beside the highest rung is dug from the rung on the way out (live 2026-12-07 14:54 JST)', async () => {
  const { leaveMine } = require('../src/modes/mining/mine-route')
  const branch = { plan: { shaft: { columns: [{ x: 18, z: 0 }, { x: 18, z: 1 }], ladder: { x: 18, z: 0 }, topY: 64, bottomY: 0, approach: { x: 16.5, y: 64, z: 0.5 } } } }
  const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  let feet = { x: 18.5, y: 61.6, z: 0.5 }
  const dug = new Set()
  const getBlock = (x, y, z) => {
    const k = `${x},${y},${z}`
    if (x === 18 && z === 0 && y >= 1 && y <= 61) return { known: true, name: 'minecraft:ladder', boundingBox: 'empty' }
    if (k === '18,62,1' && !dug.has(k)) return { known: true, name: 'minecraft:cobblestone', boundingBox: 'block' }
    const wall = y >= 61 && y <= 62 && ((x === 17 && z === 0) || (x === 19 && z === 0) || (x === 18 && z === -1))
    const ground = y <= 60 || wall
    return { known: true, name: ground ? 'minecraft:stone' : 'minecraft:air', boundingBox: ground ? 'block' : 'empty' }
  }
  const ok = { status: 'completed', serverConfirmed: true }
  const ctx = {
    runtime: { raw: () => state, inventory: () => ({ known: true, items: [] }) },
    getFeet: () => feet, getBlock, cancelled: () => false, saveMine: async () => true,
    minePorts: { ladderMove: async ({ to: dest }) => { feet = { ...dest }; return ok },
      mine: async target => { dug.add(`${target.x},${target.y},${target.z}`); return ok },
      walk: async dest => { feet = { ...dest }; return ok }, confirmPosition: async () => ok, observe: async () => ok }
  }
  let out
  for (let i = 0; i < 4 && out?.code !== 'MINE_OUTSIDE'; i++) out = await leaveMine(ctx, branch)
  assert.equal(out?.code, 'MINE_OUTSIDE', JSON.stringify({ out, feet, dug: [...dug] }))
  assert.ok(dug.has('18,62,1'))
  assert.deepEqual({ x: Math.floor(feet.x), y: feet.y, z: Math.floor(feet.z) }, { x: 18, y: 61, z: 1 })
})
