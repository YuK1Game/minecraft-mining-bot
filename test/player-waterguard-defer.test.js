'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { earlyObjective } = require('../src/modes/dragon-early')
const { canDeferWaterguard, deferWaterguardOnStall, syncWaterguardDefer } = require('../src/modes/house/waterguard-defer')

const armouredKit = {
  inventory: {
    known: true,
    items: [
      { name: 'minecraft:iron_pickaxe', count: 1, durabilityRemaining: 120 },
      { name: 'minecraft:cobblestone', count: 32 },
      { name: 'minecraft:cooked_beef', count: 8 }
    ]
  },
  worn: {
    known: true,
    offhand: { name: 'minecraft:shield', count: 1 },
    worn: [
      { name: 'minecraft:iron_helmet', count: 1, durabilityRemaining: 100 },
      { name: 'minecraft:iron_chestplate', count: 1, durabilityRemaining: 100 },
      { name: 'minecraft:iron_leggings', count: 1, durabilityRemaining: 100 },
      { name: 'minecraft:iron_boots', count: 1, durabilityRemaining: 100 }
    ]
  }
}

test('stalled early.base_finish defers to diamond mining while closed starter is operational, and resumes only after a real mine return', () => {
  const memory = {
    early: {
      spawnReady: true,
      waterguard: {
        operational: true,
        done: false,
        failures: { 'step-1': { tries: 3 } },
        visit: { exhausted: false },
        starter: { ready: true, upgrade: { started: false, completed: false } }
      }
    }
  }
  const shared = {}
  const house = { origin: { x: 0, y: 64, z: 0 }, done: true, spawn: true }

  const before = earlyObjective({ ...armouredKit, house, memory, diamondFirst: true, waterguardAutoBuild: true })
  assert.equal(before.id, 'base_finish')

  const handoff = deferWaterguardOnStall(memory, shared)
  assert.equal(handoff.deferred, true)
  assert.deepEqual(memory.early.waterguard.failures, {})
  assert.equal(memory.early.waterguard.visit.exhausted, true)

  const during = earlyObjective({ ...armouredKit, house, memory, diamondFirst: true, waterguardAutoBuild: true })
  assert.equal(during.id, 'diamond', 'yields ownership to diamond mining instead of repeating stalled base_finish')

  // Merely standing near home before entering the mine does not clear the deferral
  assert.equal(syncWaterguardDefer(memory.early.waterguard, { inMine: false, nearHome: true }), false)
  assert.equal(memory.early.waterguard.deferredUntilReturn, true)

  // Entering the mine marks the trip, and returning near home afterwards re-enables base_finish
  assert.equal(syncWaterguardDefer(memory.early.waterguard, { inMine: true, nearHome: false }), false)
  assert.equal(memory.early.waterguard.deferredSawMine, true)
  assert.equal(syncWaterguardDefer(memory.early.waterguard, { inMine: false, nearHome: true }), true)
  assert.equal(memory.early.waterguard.deferredUntilReturn, undefined)

  const afterReturn = earlyObjective({ ...armouredKit, house, memory, diamondFirst: true, waterguardAutoBuild: true })
  assert.equal(afterReturn.id, 'base_finish')
})

test('never defers waterguard while an upgrade partition removal is open', () => {
  const openUpgrade = {
    operational: true,
    done: false,
    failures: { 'wall-1': { tries: 3 } },
    starter: { ready: true, upgrade: { started: true, completed: false } }
  }
  assert.equal(canDeferWaterguard(openUpgrade), false)
  const handoff = deferWaterguardOnStall({ early: { waterguard: openUpgrade } }, {})
  assert.equal(handoff.deferred, false)
  assert.equal(handoff.clearedFailures, true, 'still resets exhausted step failure counters so open closure can retry')
  assert.equal(openUpgrade.deferredUntilReturn, undefined)
})
