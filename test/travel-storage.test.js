'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createRequire } = require('node:module')
const { createTravelStorage, travelScope, resumable } = require('../src/travel/travel-storage')
const { createLongTravel } = require('../src/travel/long-travel')
const { createRuntimeOperations } = require('../src/runtime/runtime-operations')
const { createLongTravelRuntime } = require('../src/runtime/long-travel-runtime')
const { collectDiagnostics } = require('../src/common/diagnose-report')
const state = { phase: 'spawned', profile: 'demo', realm: { id: 1 }, dimension: 'overworld', worldSeed: 42n }
const destination = { x: 24, y: -48, z: 48 }
const route = () => ({ phase: 'moving', legs: 4, startedAt: new Date(Date.now() - 10000).toISOString(), savedAt: new Date().toISOString(), destination })

async function fixture (t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'travel-store-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  return root
}

test('reconnect requires an identified world, exact XYZ and a fresh in-progress trip', () => {
  const scope = travelScope(state), doc = { ...route(), scope }
  assert.ok(resumable(doc, scope, destination))
  assert.equal(travelScope({ ...state, worldSeed: null }), null)
  for (const change of [{ profile: 'second' }, { realm: { id: 2 } }, { dimension: 'nether' }, { worldSeed: 43n }]) {
    assert.equal(resumable(doc, travelScope({ ...state, ...change })), false)
  }
  for (const change of [{ x: 24.1 }, { y: 64 }, { z: 47 }, { y: null }]) assert.equal(resumable(doc, scope, { ...destination, ...change }), false)
  for (const change of [{ scope: null }, { phase: 'arrived' }, { phase: 'stopped' }, { phase: 'cancelled', cancelReason: 'MANUAL_STOP' },
    { reason: 'MANUAL_STOP' }, { legs: 600 }, { legs: -1 }, { savedAt: 'invalid' }]) assert.equal(resumable({ ...doc, ...change }, scope), false)
  assert.equal(resumable(doc, scope, destination, Date.parse(doc.savedAt) + 900000), false)
  assert.ok(resumable({ ...doc, phase: 'cancelled', cancelReason: 'RELOAD' }, scope))
})

test('real travel operation reads scoped progress, starts fresh after manual stop, preserves older files', async t => {
  const root = await fixture(t)
  const base = path.join(root, '.local', 'long-travel')
  await fs.mkdir(base, { recursive: true })
  await fs.writeFile(path.join(base, 'current.json'), 'legacy')
  let scope = travelScope(state)
  const storage = createTravelStorage({ root, scope: () => scope })
  const doc = route()
  await storage.save(doc, scope)
  const native = createRequire(require.resolve('../src/runtime'))
  const runtime = {
    host: { shared: {} }, travelRuntime: { storage }, ensureLongTravel: () => ({ start: input => input }),
    require: name => name === './modes/mode-runtime' ? { attachModeOperations () {} } : name === './modes/dragon-ports' ? { createDragonRuntimePorts: () => ({}) } : name === './modes/player-workstation-runtime' ? { createPlayerWorkstationRuntime: () => ({}) } : native(name)
  }
  const { quarry } = createRuntimeOperations(runtime).operations
  assert.equal((await quarry.travelTo({ destination })).resume.legs, 4)
  assert.equal((await quarry.travelTo({ destination: { ...destination, y: 40 } })).resume, null)
  scope = travelScope({ ...state, realm: { id: 2 } })
  assert.equal((await quarry.travelTo({ destination })).resume, null)
  scope = travelScope(state)
  await quarry.cancelTravel()
  assert.equal((await quarry.travelTo({ destination })).resume, null)
  assert.equal(collectDiagnostics({ root }).longTravel.phase, 'stopped')
  assert.equal(await fs.readFile(path.join(base, 'current.json'), 'utf8'), 'legacy')
})

test('reload hands off all coordinates and progress once, never across dimensions', async t => {
  const root = await fixture(t)
  const native = createRequire(require.resolve('../src/runtime'))
  const shared = {}, resumed = [], callbacks = []
  t.mock.method(global, 'setInterval', fn => { callbacks.push(fn); return { unref () {} } })
  t.mock.method(global, 'clearInterval', () => {})
  let current = state
  const rt = { __dirname: path.join(root, 'src'), raw: () => current, host: { shared, log () {} },
    require: name => name === './travel/long-travel' ? { createLongTravel: () => ({
      status: () => ({ ...route(), scope: travelScope(state), busy: true }), cancel: async () => {}
    }) } : native(name), operations: { quarry: { travelTo: async (input, options) => resumed.push({ input, options }) } } }
  const old = createLongTravelRuntime(rt)
  old.ensureLongTravel()
  await old.retireTravel()
  const next = createLongTravelRuntime(rt)
  await callbacks.at(-1)()
  assert.equal(resumed.length, 1)
  assert.deepEqual(resumed[0].input.destination, destination)
  assert.equal(resumed[0].options.handoff.legs, 4)
  assert.equal(shared.longTravelResume, null)
  await next.retireTravel()
  await old.retireTravel()
  current = { ...state, dimension: 'nether' }
  createLongTravelRuntime(rt)
  await callbacks.at(-1)()
  assert.equal(resumed.length, 1)
})

test('a danger expires, is recorded again and cannot leak across worlds or downgrade a lasting zone', async t => {
  const root = await fixture(t)
  let scope = travelScope(state), now = 0
  const store = createTravelStorage({ root, scope: () => scope, now: () => now })
  const spot = () => ({ x: 1, z: 1, r: 48, kind: 'skeleton', at: new Date(now).toISOString() })
  store.addDanger(spot())
  now += 61 * 60 * 1000
  store.addDanger(spot())
  assert.deepEqual(store.danger(), [spot()])
  store.addDanger({ ...spot(), kind: 'pillager', r: 120 })
  assert.equal(store.addDanger(spot()), false)
  await store.drain()
  scope = travelScope({ ...state, worldSeed: 100n })
  assert.deepEqual(store.danger(), [])
  scope = travelScope(state)
  assert.equal(store.danger()[0].r, 120)
})

test('checkpoint failure is reported to the caller and log, not confused with arrival failure', async () => {
  const messages = []
  const travel = createLongTravel({ getState: () => ({ ...state, position: { ...destination, y: destination.y + 1.62 }, health: 20 }),
    chunkTravel: { start () {}, status () {} }, log: (...args) => messages.push(args),
    save: async () => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }) } })
  travel.start({ destination })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(travel.status().phase, 'arrived')
  assert.equal(travel.status().saveFailed, true)
  assert.equal(messages.filter(([, options]) => options?.level === 'WARN').length, 1)
})

test('without a world seed danger is ephemeral and resets on a dimension change', async t => {
  const root = await fixture(t)
  let current = { ...state, worldSeed: null }
  const rt = { __dirname: path.join(root, 'src'), raw: () => current, host: { shared: {}, log () {} },
    require: createRequire(require.resolve('../src/runtime')) }
  const runtime = createLongTravelRuntime(rt)
  const store = runtime.storage
  store.addDanger({ x: 1, z: 1, r: 48, kind: 'skeleton', at: new Date().toISOString() })
  assert.equal(store.danger().length, 1)
  current = { ...current, dimension: 'nether' }
  assert.deepEqual(store.danger(), [])
  await runtime.retireTravel()
  assert.deepEqual(await fs.readdir(root), [])
})
