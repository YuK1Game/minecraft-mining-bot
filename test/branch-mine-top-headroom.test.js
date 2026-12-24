'use strict'
// The shaft's way out is made three cells high over the top rung and the top landing (src/modes/mining/
// mine-top-headroom.js). Live 2026-12-25 03:15-04:31 JST at the mine (212, 123), top Y112: dirt at (212, 114, 123) over
// the top rung and grass at (212, 114, 122) over the landing (RC /blocks). Every climb out ended LADDER_SERVER_CORRECTION
// at feet (212.4875, 112.484, 123.1682), the server's sneaking body 1.5 high under the block, and the next climb from
// there LADDER_ORIGIN_UNSUPPORTED.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { clearTopHeadroom, headroomCells } = require('../src/modes/mining/mine-top-headroom')
const { leaveTopRung, leaveMine, reachLayer } = require('../src/modes/mining/mine-route')

const b = (name, properties = {}, boundingBox = 'block') => ({ known: true, name: `minecraft:${name}`, properties, boundingBox, extra: [] })
const AIR = b('air', {}, 'empty')
const ladder = { x: 212, z: 123, face: 5, support: { x: 211, z: 123 } }
const topLanding = { x: 212.5, y: 112, z: 122.5 }
const lower = { x: 213.5, y: 48, z: 123.5 }
const plan = {
  id: '3ca68b347d83f0d158a9', scope: { profile: 'test', realmId: 'one', dimension: 'overworld' },
  site: { anchor: { x: 200, z: 110 }, direction: 'east', length: 32, width: 32 }, layers: [{ id: 'upper', y: 48 }], storage: [],
  shaft: { topY: 112, bottomY: 48, ladder, topLanding, approach: { x: 213.5, y: 112, z: 122.5 },
    columns: [{ x: 212, z: 123 }, { x: 213, z: 123 }, { x: 212, z: 124 }, { x: 213, z: 124 }], landings: [{ layer: 'upper', stand: lower }] }
}
const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
  runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }

// Received terrain round the live shaft top, simplified: rock under Y112 and over Y114, the ladder against the rock
// west of it, the opening two high, and the two blocks at Y114 over the rung and the landing.
function terrain ({ over = { column: 'dirt', landing: 'grass_block' }, above = 'stone' } = {}) {
  const dug = new Set()
  const getBlock = (x, y, z) => {
    if (x === 212 && z === 123 && y >= 48 && y <= 112) return b('ladder', { facing_direction: 5 }, 'empty')
    if (x === 211) return y <= 115 ? b('stone') : AIR
    if (y === 114 && x === 212 && z === 123 && over.column && !dug.has('212,114,123')) return b(over.column)
    if (y === 114 && x === 212 && z === 122 && over.landing && !dug.has('212,114,122')) return b(over.landing)
    if (y === 115 && x === 212 && (z === 122 || z === 123)) return b(above)
    if (y === 48 && x === 213 && z === 123) return AIR
    if (y === 49 && x === 213 && z === 123) return AIR
    if (y <= 111) return b('stone')
    return AIR
  }
  return { getBlock, dug }
}

function context ({ world, feet, frozen = false, branchShaft = { depth: 48, landings: { upper: true } } }) {
  const order = [], logs = []
  const receipt = async () => ({ status: 'completed', serverConfirmed: true })
  const ctx = {
    runtime: { raw: () => state, inventory: () => ({ known: true, items: [{ slot: 0, name: 'minecraft:stone_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 60, maxDurability: 131 }] }) },
    getFeet: () => feet, getBlock: world.getBlock, cancelled: () => false, saveMine: async () => true, shared: {}, log: line => logs.push(line),
    hands: { feet: () => feet, block: world.getBlock, approach: async () => false, walk: async target => { feet = target; return true } },
    minePorts: {
      confirmPosition: receipt,
      walk: async target => { order.push(['walk', target.x, target.y, target.z]); feet = { ...target }; return receipt() },
      mine: async target => { order.push(['mine', target.x, target.y, target.z, target.onLadder === true]); world.dug.add(`${target.x},${target.y},${target.z}`); return receipt() },
      place: async () => { order.push(['place']); return receipt() },
      ladderMove: async ({ to }) => { order.push(['ladder', to.y]); feet = { ...to }; return receipt() },
      observe: async () => ({ status: 'blocked', code: 'TERRAIN_UNKNOWN' })
    }
  }
  const branch = { plan, shaft: frozen ? Object.freeze({ ...branchShaft }) : { ...branchShaft }, progress: {} }
  return { ctx, branch, order, logs, feet: () => feet }
}

// The pose the server held the Bot at on the top rung (live 2026-12-25 03:15:02 JST).
const HELD = { x: 212.4875, y: 112.484, z: 123.1682 }

test('the cells are the two over the top rung and over the top landing', () => {
  assert.deepEqual(headroomCells(plan, topLanding), [{ x: 212, y: 114, z: 123 }, { x: 212, y: 114, z: 122 }])
  assert.deepEqual(headroomCells({ shaft: { ...plan.shaft } }, { x: 212.5, y: 112, z: 123.5 }), [{ x: 212, y: 114, z: 123 }], 'one cell when they are the same')
  assert.deepEqual(headroomCells({ shaft: { topY: 112 } }, topLanding), [])
})

test('held on the top rung under the block, the way out is dug three high from the rung before the climb', async () => {
  const world = terrain()
  const run = context({ world, feet: { ...HELD } })
  const out = await leaveTopRung(run.ctx, run.branch)
  assert.deepEqual(run.order, [['mine', 212, 114, 123, true], ['mine', 212, 114, 122, true], ['ladder', 112]], JSON.stringify(run.order))
  assert.equal(out?.serverConfirmed, true)
  assert.equal(run.branch.shaft.headroom, true)
  assert.ok(run.logs.some(line => /出口の頭上 \(212, 114, 123\) dirt・\(212, 114, 122\) grass_block を掘り/.test(line)), run.logs.join('\n'))
})

test('from the surface the way out is dug from the landing before the way down, once', async () => {
  const world = terrain()
  const run = context({ world, feet: { ...topLanding } })
  run.ctx.hands.approach = async () => true
  const out = await reachLayer(run.ctx, run.branch, 'upper')
  const digs = run.order.filter(step => step[0] === 'mine')
  assert.deepEqual(digs, [['mine', 212, 114, 122, false], ['mine', 212, 114, 123, false]], JSON.stringify(run.order))
  assert.deepEqual(run.order.at(-1), ['ladder', 48], 'then down the ladder')
  assert.equal(out?.serverConfirmed, true, JSON.stringify(out))
  // Back at the top another time: nothing more is dug.
  const again = context({ world, feet: { ...topLanding }, branchShaft: run.branch.shaft })
  await reachLayer(again.ctx, again.branch, 'upper')
  assert.deepEqual(again.order.filter(step => step[0] === 'mine'), [])
})

test('out on the landing after the climb, the way out is dug for the next climb', async () => {
  const world = terrain()
  const run = context({ world, feet: { ...lower } })
  await leaveMine(run.ctx, run.branch)
  const at = run.order.findIndex(step => step[0] === 'ladder' && step[1] === 112)
  assert.ok(at >= 0, JSON.stringify(run.order))
  assert.deepEqual(run.order.slice(at + 1).filter(step => step[0] === 'mine').map(step => step.slice(1, 4)), [[212, 114, 122], [212, 114, 123]], JSON.stringify(run.order))
  assert.equal(run.branch.shaft.headroom, true)
})

test('an open way out is only noted; sand over it, or a frozen record, is left as it is and the climb goes on', async () => {
  const open = terrain({ over: {} })
  const opened = context({ world: open, feet: { ...HELD } })
  await leaveTopRung(opened.ctx, opened.branch)
  assert.deepEqual(opened.order, [['ladder', 112]])
  assert.equal(opened.branch.shaft.headroom, true)

  const sandy = terrain({ above: 'sand' })
  const sand = context({ world: sandy, feet: { ...HELD } })
  await leaveTopRung(sand.ctx, sand.branch)
  assert.deepEqual(sand.order, [['ladder', 112]], 'nothing dug under sand: ' + JSON.stringify(sand.order))
  assert.equal(sand.branch.shaft.headroomTries, 3, 'given up at once')
  assert.ok(sand.logs.some(line => /出口の頭上 .* を掘れません（MINE_HAZARD）/.test(line)), sand.logs.join('\n'))
  const later = context({ world: sandy, feet: { ...HELD }, branchShaft: sand.branch.shaft })
  await leaveTopRung(later.ctx, later.branch)
  assert.deepEqual(later.order, [['ladder', 112]], 'not tried again')

  const frozen = context({ world: terrain(), feet: { ...HELD }, frozen: true })
  assert.equal(await clearTopHeadroom(frozen.ctx, frozen.branch, topLanding), null)
  assert.deepEqual(frozen.order, [])
})

test('away from the top, or with the cells not received, nothing is dug', async () => {
  const world = terrain()
  const far = context({ world, feet: { x: 220.5, y: 112, z: 130.5 } })
  assert.equal(await clearTopHeadroom(far.ctx, far.branch, topLanding), null)
  const deep = context({ world, feet: { ...lower } })
  assert.equal(await clearTopHeadroom(deep.ctx, deep.branch, topLanding), null)
  const unknown = context({ world: { ...world, getBlock: (x, y, z) => y === 114 ? { known: false } : world.getBlock(x, y, z) }, feet: { ...topLanding } })
  assert.equal(await clearTopHeadroom(unknown.ctx, unknown.branch, topLanding), null)
  assert.deepEqual([...far.order, ...deep.order, ...unknown.order], [])
  assert.equal(unknown.branch.shaft.headroom, undefined, 'looked at again once received')
})

test('a dig the server does not confirm is tried again, at most three times', async () => {
  const world = terrain()
  const run = context({ world, feet: { ...topLanding } })
  run.ctx.minePorts.mine = async target => { run.order.push(['mine', target.x, target.y, target.z]); return { status: 'blocked', code: 'MINE_DIG_UNCONFIRMED' } }
  for (let i = 0; i < 5; i++) assert.equal(await clearTopHeadroom(run.ctx, run.branch, topLanding), null)
  assert.equal(run.order.length, 3, JSON.stringify(run.order))
  assert.equal(run.branch.shaft.headroomTries, 3)
  assert.notEqual(run.branch.shaft.headroom, true)
})
