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
