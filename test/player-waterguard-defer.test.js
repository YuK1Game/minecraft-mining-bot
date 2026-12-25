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

test('the survival route mines from an adopted dry starter, but never leaves an open upgrade', () => {
  const wg = { operational: true, adopted: true, starter: { ready: true, upgrade: { started: false } } }
  const memory = { early: { spawnReady: true, waterguard: wg } }
  const house = { origin: { x: 0, y: 64, z: 0, blueprint: 'waterguard-storage-rooftop' }, operational: true, spawn: true }
  const next = () => earlyObjective({ ...armouredKit, house, memory, diamondFirst: true, waterguardAutoBuild: true, starterOnly: true }).id
  assert.equal(next(), 'diamond')
  memory.early.spawnReady = false
  assert.equal(next(), 'home_spawn')
  memory.early.spawnReady = true
  wg.starter.upgrade.started = true
  assert.equal(next(), 'base_finish')
})

// User 2026-12-03 01:20 JST: the base before the diamond mine; a stall is mended, not handed to the next goal.
test('a stalled base_finish stays the goal: its failures are cleared and an old deferral is lifted, with the shell closed too', () => {
  const memory = {
    early: {
      spawnReady: true,
      waterguard: {
        operational: true,
        done: false,
        deferredUntilReturn: true,
        failures: { 'step-1': { tries: 3 } },
        visit: { exhausted: true },
        starter: { ready: true, upgrade: { started: true, completed: true } }
      }
    }
  }
  const shared = {}
  const house = { origin: { x: 0, y: 64, z: 0 }, done: true, spawn: true }
  assert.equal(earlyObjective({ ...armouredKit, house, memory, diamondFirst: true, waterguardAutoBuild: true }).id, 'base_finish', 'the closed shell is not the finished base')
  const handoff = deferWaterguardOnStall(memory, shared)
  assert.equal(handoff.deferred, false)
  assert.equal(handoff.clearedFailures, true)
  assert.deepEqual(memory.early.waterguard.failures, {})
  assert.equal(memory.early.waterguard.deferredUntilReturn, undefined)
  assert.equal(memory.early.waterguard.visit.exhausted, false)
  assert.equal(earlyObjective({ ...armouredKit, house, memory, diamondFirst: true, waterguardAutoBuild: true }).id, 'base_finish')
  memory.early.waterguard.done = true
  assert.notEqual(earlyObjective({ ...armouredKit, house, memory, diamondFirst: true, waterguardAutoBuild: true }).id, 'base_finish')
  assert.equal(syncWaterguardDefer({}, {}), false)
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

// Live 2026-12-03 01:44-01:48 JST: the three y81 curbs were put back first after each stall and failed again.
test('a stall keeps the count of a curb set aside in the last 10 minutes, and clears the rest', () => {
  const now = Date.now()
  const wg = { operational: true, done: false, failures: {
    'ground:15341,81,11522': { tries: 3, at: now - 60_000 },
    'ground:15324,81,11505': { tries: 3, at: now - 11 * 60_000 },
    'ground:15330,77,11510': { tries: 1, at: now - 60_000 },
    'wall-16-2-0': { tries: 3, at: now - 60_000 }
  } }
  deferWaterguardOnStall({ early: { waterguard: wg } }, {})
  assert.deepEqual(Object.keys(wg.failures), ['ground:15341,81,11522'])
})
