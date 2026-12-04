'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createScaffoldLedger } = require('../src/modes/scaffold-ledger')
const { createScaffoldPorts } = require('../src/modes/player-scaffold-ports')
const { scaffoldLeftovers } = require('../src/modes/house/waterguard-scaffold-sweep')
const { waterguardWorld, received } = require('./helpers/waterguard-world')

// User 2026-12-05 01:57 JST: 「仮ブロック設置した場所を記録してまだ仮ブロックがあれば回収する仕様？」
function ledger ({ realm = 'r1', dimension = 'overworld', stored = null } = {}) {
  const writes = []
  const state = { realm: { id: realm }, dimension }
  const made = createScaffoldLedger({ root: '/nowhere', state: () => state, write: async (file, value) => { writes.push([file, structuredClone(value)]) },
    read: (file, realmId) => stored ? structuredClone(stored) : { version: 1, realmId, cells: {} }, now: () => 5000 })
  return { ledger: made, writes, state }
}

test('the ledger keeps each placed cell per server and dimension, written to its file', async () => {
  const { ledger: l, writes, state } = ledger()
  await l.note({ x: 1, y: 65, z: 2 }, 'minecraft:dirt')
  await l.note({ x: 1, y: 66, z: 2 }, 'minecraft:cobblestone')
  assert.deepEqual(l.cells().map(c => [c.position.y, c.name]), [[65, 'minecraft:dirt'], [66, 'minecraft:cobblestone']])
  assert.match(writes.at(-1)[0], /scaffold-ledger[\\/]realm-r1\.json$/)
  assert.equal(Object.keys(writes.at(-1)[1].cells).length, 2)
  state.dimension = 'nether'
  assert.deepEqual(l.cells(), [], 'another dimension holds none of them')
  state.dimension = 'overworld'
  await l.drop({ x: 1, y: 65, z: 2 })
  assert.deepEqual(l.cells().map(c => c.position.y), [66])
})

test('after a restart the cells are read back from the file', () => {
  const stored = { version: 1, realmId: 'r1', cells: { 'overworld:4,70,4': { dimension: 'overworld', position: { x: 4, y: 70, z: 4 }, name: 'minecraft:dirt', purpose: 'scaffold', placedAt: 1 } } }
  const { ledger: l } = ledger({ stored })
  assert.deepEqual(l.cells().map(c => c.position), [{ x: 4, y: 70, z: 4 }])
})

test('a confirmed pillar step writes down the block it stood up on', async () => {
  const blocks = new Map(), noted = []
  const getBlock = (x, y, z) => ({ known: true, name: blocks.get(`${x},${y},${z}`) ?? 'minecraft:air', boundingBox: blocks.has(`${x},${y},${z}`) ? 'block' : 'empty' })
  const ports = createScaffoldPorts({ operations: {}, getBlock, getFeet: () => ({ x: 3.5, y: 64, z: 3.5 }), getInventory: () => ({ known: true, items: [{ slot: 0, name: 'minecraft:dirt', count: 5 }] }), getMotion: () => ({}),
    noteScaffold: (at, name) => noted.push([at.x, at.y, at.z, name]),
    pillarStep: async step => { blocks.set(`${step.column.x},${step.feetY},${step.column.z}`, 'minecraft:dirt'); return { status: 'completed', serverConfirmed: true } } })
  assert.deepEqual(await ports.pillar({ x: 3, z: 3 }, 64), { ok: true })
  assert.deepEqual(noted, [[3, 64, 3, 'minecraft:dirt']])
  const refused = createScaffoldPorts({ operations: {}, getBlock, getFeet: () => null, getInventory: () => ({ known: true, items: [] }), getMotion: () => ({}), noteScaffold: () => noted.push('no'), pillarStep: async () => ({ status: 'failed', reason: 'BLOCKED' }) })
  assert.equal((await refused.pillar({ x: 9, z: 9 }, 64)).ok, false)
  assert.equal(noted.length, 1, 'a refused step is not written down')
})

test('the finished base takes back every recorded block still standing as placed, also cobblestone and outside the plot', async () => {
  const origin = { x: 15325, y: 78, z: 11505, blueprint: 'waterguard-storage-rooftop', rotation: 0 }
  const f = waterguardWorld({ origin })
  const { ledger: l } = ledger()
  const pillar = [[15350, 79, 11510], [15350, 80, 11510], [15350, 81, 11510]] // 7 blocks east of the plot
  for (const [x, y, z] of pillar) { f.set({ x, y, z }, received('cobblestone')); await l.note({ x, y, z }, 'minecraft:cobblestone') }
  await l.note({ x: 15351, y: 79, z: 11510 }, 'minecraft:dirt') // mined since: air now
  await l.note({ x: 15420, y: 79, z: 11510 }, 'minecraft:dirt'); f.set({ x: 15420, y: 79, z: 11510 }, received('dirt')) // far from the base
  const found = scaffoldLeftovers(origin, f.getBlock, l)
  assert.deepEqual(found.map(s => [s.position.x, s.position.y, s.position.z]), pillar.map(p => [...p]).reverse(), 'highest first')
  assert.ok(!l.cells().some(c => c.position.x === 15351), 'a cell no longer holding the placed block leaves the ledger')
  assert.ok(l.cells().some(c => c.position.x === 15420), 'away from the base it stays recorded')
  f.set({ x: 15350, y: 79, z: 11510 }, received('stone'))
  assert.equal(scaffoldLeftovers(origin, f.getBlock, l).length, 2, 'a block that is not the placed one is never taken')
})
