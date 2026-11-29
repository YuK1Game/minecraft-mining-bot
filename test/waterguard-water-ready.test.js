'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createMineWorld } = require('./helpers/branch-mine-world')
const model = require('../src/modes/house/waterguard-blueprint')
const starter = require('../src/modes/house/waterguard-starter-blueprint')
const { planWaterCheck, recordWaterCheck } = require('../src/modes/house/waterguard-water-ready')
const { executeWaterguardStep } = require('../src/modes/house/waterguard-place')
const { journal } = require('../src/modes/house/waterguard-journal')
const { accessLayout, waterguardRoom, doorState } = require('../src/modes/house/waterguard-access')
const { reachWaterguard } = require('../src/modes/house/waterguard-home')

function fixture (t, { filled = true } = {}) {
  const w = createMineWorld(t), origin = { x: -30, y: 69, z: -4, rotation: 0, blueprint: model.ID, constructionStage: 'starter' }
  const full = model.plan(origin), dry = starter.plan(origin), phase = { full }, source = { x: -11, y: 69, z: -4 }
  for (const step of [...full.floor, ...dry.placements]) for (const cell of step.expectedCells) w.put(cell.position, cell.nativeItem.replace(/^minecraft:/, ''), model.propertiesFor(cell))
  for (const x of [-12, -11, -10]) w.put({ ...source, x }, 'water', { liquid_depth: 0 })
  w.items.splice(0)
  w.give(filled ? 'water_bucket' : 'bucket')
  const state = { origin, starter: { ready: true, upgrade: { started: false, waterSource: source } } }
  w.ctx.memory.early.waterguard = state
  Object.assign(w.ctx.shared, { playerHouse: { origin }, playerWaterguard: state })
  w.ctx.getInventory = () => w.inv
  const layout = accessLayout(origin), uses = [], doors = []
  let acknowledged = true
  w.ctx.operations.interactions.useDoor = async at => {
    assert.deepEqual(at, layout.outer.step.position)
    const b = w.getBlock(at.x, at.y, at.z), open = ![true, 1].includes(b.properties.open_bit)
    w.put(at, b.name.replace(/^minecraft:/, ''), { ...b.properties, open_bit: Number(open) })
    doors.push(open)
    return true
  }
  w.ctx.house = {
    useBlock: async request => {
      const b = w.getBlock(request.position.x, request.position.y, request.position.z), bucket = w.items[0]
      uses.push({ ...request, feet: w.feet() })
      if (request.action === 'waterlog') {
        assert.equal(bucket.name, 'minecraft:water_bucket')
        assert.equal(b.name, 'minecraft:cobblestone_slab')
        b.extra = [{ known: true, name: 'minecraft:water', properties: { liquid_depth: 0 } }]
        bucket.name = 'minecraft:bucket'
      } else {
        assert.equal(request.action, 'refill')
        assert.deepEqual(request.position, source)
        assert.equal(bucket.name, 'minecraft:bucket')
        bucket.name = 'minecraft:water_bucket'
      }
      return acknowledged
    }, interactionRetrySafe: () => false
  }
  w.setFeet(layout.inner.inside)
  const log = journal(w.ctx, state, full)
  const execute = async step => {
    const out = await executeWaterguardStep(w.ctx, step, { origin, prepared: full, beforeAction: log.beforeAction, waterSources: [source] })
    await log.afterAction(out)
    recordWaterCheck(w.ctx, state, out)
    return out
  }
  return { w, state, phase, source, layout, uses, doors, log, execute, acknowledge: value => { acknowledged = value }, plan: () => planWaterCheck(w.ctx, state, phase) }
}

test('a single already-filled bucket is safely emptied into the outside final floor, refilled by a real walk, and brought back through the closed starter door', async t => {
  const f = fixture(t), probe = f.plan().probeStep
  assert.equal(probe.kind, 'waterlog')
  assert.ok(probe.local.x < 1 || probe.local.x > 12 || probe.local.z < 7 || probe.local.z > 11)
  assert.equal((await f.execute(probe)).status, 'completed')
  assert.equal(f.w.items[0].name, 'minecraft:bucket')
  assert.equal(f.state.starter.upgrade.waterProof, undefined)
  const refill = f.plan().probeStep
  assert.equal(refill.kind, 'refill')
  const out = await f.execute(refill)
  assert.equal(out.status, 'completed', JSON.stringify(out))
  assert.equal(f.state.starter.upgrade.waterProof.kind, 'refill')
  assert.equal(f.plan().returnHome, true, 'a refill alone does not prove the return route')
  assert.equal(await reachWaterguard(f.w.ctx, f.state), true)
  assert.equal(waterguardRoom(f.state.origin, f.w.feet()), true)
  assert.equal(doorState(f.w.getBlock, f.layout.outer.step), 'closed')
  assert.equal(f.plan().done, true)
  assert.deepEqual(f.uses.map(use => use.action), ['waterlog', 'refill'])
  assert.equal(f.w.items.length, 1, 'no second bucket or extra iron is required')
  assert.equal(f.state.starter.upgrade.started, false)
})

test('unreachable or unknown source terrain cannot turn a carried bucket into readiness', async t => {
  const f = fixture(t, { filled: false }), step = f.plan().probeStep
  f.w.ctx.hands.walk = async () => false
  f.w.ctx.hands.approach = async () => false
  assert.notEqual((await f.execute(step)).status, 'completed')
  assert.equal(f.uses.length, 0)
  assert.equal(f.state.starter.upgrade.waterProof, undefined)
  const get = f.w.ctx.getBlock
  f.w.ctx.getBlock = (x, y, z) => x === f.source.x - 1 && y === f.source.y && z === f.source.z ? { known: false } : get(x, y, z)
  assert.equal(f.plan().code, 'WATERGUARD_WATER_SOURCE_UNCONFIRMED')
})

test('an ambiguous refill reconciles its actual conversion durably, while another connection requires a new source trip', async t => {
  const f = fixture(t, { filled: false })
  f.acknowledge(false)
  const out = await f.execute(f.plan().probeStep)
  assert.equal(out.ambiguous, true)
  assert.equal(f.state.pending.stepId, 'upgrade:refill')
  assert.equal(f.state.starter.upgrade.waterProof, undefined)
  assert.equal(await f.log.reconcile(), true)
  assert.equal(f.state.pending, undefined)
  assert.equal(f.state.starter.upgrade.waterProof.kind, 'refill')
  assert.equal(f.plan().returnHome, true)
  f.w.raw.connectionId = 'reconnected'
  assert.equal(f.plan().probeStep.kind, 'waterlog', 'old-life refill history is not a current route receipt')
})

test('after all outside floors are already wet, the existing full bucket requires a received source-position trip and return without another iron bucket', async t => {
  const f = fixture(t)
  for (const step of f.phase.full.waterlogging.filter(step => step.group === 'floor_and_bridge')) {
    const b = f.w.getBlock(step.position.x, step.position.y, step.position.z)
    b.extra = [{ known: true, name: 'minecraft:water', properties: { liquid_depth: 0 } }]
  }
  assert.equal(f.plan().probeStep.kind, 'source-check')
  f.w.proof(false)
  assert.equal((await f.execute(f.plan().probeStep)).code, 'WATERGUARD_WATER_POSITION_UNCONFIRMED')
  assert.equal(f.state.starter.upgrade.waterProof, undefined)
  f.w.proof(true)
  assert.equal((await f.execute(f.plan().probeStep)).status, 'completed')
  assert.equal(f.state.starter.upgrade.waterProof.kind, 'carried_source_trip')
  assert.equal(f.plan().returnHome, true)
  assert.equal(await reachWaterguard(f.w.ctx, f.state), true)
  assert.equal(f.plan().done, true)
  assert.equal(f.uses.length, 0)
  assert.deepEqual(f.w.items.map(({ name, count }) => ({ name, count })), [{ name: 'minecraft:water_bucket', count: 1 }])
})
