'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createWorkingStateReader } = require('../src/runtime/working-state')
const { describeWork } = require('../src/runtime/event-loop-stall')
const { normalizeFootOrigin } = require('../src/modes/foot-normalize')
const { createWaterguardApproach } = require('../src/modes/house/waterguard-approach')
const { scanLocalHygiene, applyLocalHygiene } = require('../scripts/clean-local')
const { waterguardWorld } = require('./helpers/waterguard-world')

test('working-state reuses snapshot within the same turn only while fingerprint is identical and invalidates on microtask or mutation', async () => {
  let getStateCalls = 0
  const shared = {
    prediction: { position: { x: 1, y: 65.62, z: 2 } },
    equipment: null,
    inventoryUncertain: false,
    inventoryStore: { revision: 10 },
    vitals: { hunger: 16 }
  }
  const fields = {
    connectionId: 'conn-1',
    phase: 'spawned',
    dead: false,
    spawnPending: false,
    health: 20,
    positionUpdatedAt: '2026-12-02T08:00:00.000Z',
    selectedSlot: 0
  }
  const host = {
    shared,
    entities: { stats: () => ({ total: 3 }) },
    getServerFields: () => ({ ...fields }),
    getState: () => {
      getStateCalls++
      return {
        ...fields,
        position: { ...shared.prediction.position },
        rawServerPosition: { x: 1, y: 65.62, z: 2 },
        inventory: { known: true, items: [{ slot: 0, name: 'minecraft:iron_pickaxe', count: 1, stackId: 7 }] },
        heldItem: { slot: 0, name: 'minecraft:iron_pickaxe', count: 1, stackId: 7 }
      }
    }
  }
  const read = createWorkingStateReader({
    host,
    offhandTotem: () => false,
    emptyHandedPrep: () => false,
    getReadDurability: () => (item) => ({ ...item, durabilityKnown: true, durabilityRemaining: 200 }),
    craftInventory: () => ({ inventoryKnown: true, inventory: [] }),
    rawItem: () => null,
    threatFields: () => ({ threatPolicy: 'default' }),
    depotMission: { isEnabled: () => true }
  })

  const a = read()
  const b = read()
  assert.equal(getStateCalls, 1, 'second synchronous read with unchanged state reuses cached snapshot')
  assert.equal(a.rawChickenAllowed, true)
  assert.equal(a.spawnRangedClearance, true)
  assert.equal(a.survivalWorkClearance, true)
  // Mutating caller copy never pollutes cached copy
  a.inventory.items.push({ slot: 1, name: 'minecraft:bread', count: 2, stackId: 8 })
  assert.equal(b.inventory.items.length, 1)

  // Updating prediction invalidates immediately within the same turn
  shared.prediction = { position: { x: 2, y: 65.62, z: 2 } }
  const c = read()
  assert.equal(getStateCalls, 2)
  assert.equal(c.position.x, 2)

  // Crossing a microtask clears the turn cache
  await Promise.resolve()
  read()
  assert.equal(getStateCalls, 3)
})

test('describeWork includes active player-mode goal key when present', () => {
  assert.deepEqual(
    describeWork({ player: 'early.base_finish' }),
    { player: 'early.base_finish' }
  )
  assert.deepEqual(
    describeWork({ behavior: 'combat', player: 'early.diamond' }),
    { behavior: 'combat', player: 'early.diamond' }
  )
})

test('normalizeFootOrigin recovers airborne landing into a rim footing in one pipeline', async () => {
  const feet = { x: 0.79, y: 64.17, z: 0.33 }
  const events = []
  const ok = await normalizeFootOrigin({
    target: { x: 3.5, y: 64, z: 0.5 },
    startWalk: async () => {
      events.push(`walk@${feet.y}`)
      if (feet.y > 64.01) return false
      if (feet.x > 0.7) return false
      return true
    },
    readFailure: () => ({
      said: feet.y > 64.01 ? 'Low block step-down lacks bounded known support' : 'The starting footprint has no known safe support',
      why: ''
    }),
    getFeet: () => ({ ...feet }),
    offGrid: p => Math.abs(p.y * 2 - Math.round(p.y * 2)) > 0.02,
    freeBody: async () => false,
    stepOff: async () => false,
    land: async () => { events.push('land'); feet.y = 64; return true },
    footing: async () => { events.push('footing'); feet.x = 0.5; return true }
  })
  assert.equal(ok, true)
  assert.deepEqual(events, ['walk@64.17', 'land', 'walk@64', 'footing', 'walk@64'])
})

test('waterguard approach short-circuits repeated origin-stuck ground walks from an unchanged foot position', async () => {
  const f = waterguardWorld()
  const feet = { x: f.origin.x + 20.5, y: f.origin.y, z: f.origin.z + 14.5 }
  let walkCalls = 0
  const approach = createWaterguardApproach({
    getBlock: f.getBlock,
    getFeet: () => ({ ...feet }),
    hands: {
      walk: async () => { walkCalls++; return false },
      why: () => 'Low block step-down lacks bounded known support'
    },
    operations: { interactions: { useDoor: async () => false } },
    house: { useBlock: async () => false }
  }, f.origin)

  for (let z = 11; z <= 15; z++) {
    const ok = await approach.go({ x: f.origin.x + 19.5, y: f.origin.y, z: f.origin.z + z + 0.5 })
    assert.equal(ok, false)
  }
  assert.equal(walkCalls, 1, 'subsequent candidates skip redundant walk attempts when feet remain stuck on the same unsupported origin')
})

test('clean-local removes only aged non-protected scratch files while preserving active state and trimming oversized keep-alive logs', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-clean-local-'))
  try {
    const local = path.join(tmp, '.local')
    fs.mkdirSync(path.join(local, 'incidents'), { recursive: true })
    fs.mkdirSync(path.join(local, 'dragon-expedition'), { recursive: true })
    const protectedFile = path.join(local, 'incidents', 'latest.json')
    const staleScratch = path.join(local, 'old-probe-dump.json')
    const freshScratch = path.join(local, 'recent-probe.json')
    const bigLog = path.join(local, 'keep-alive-console.log')
    fs.writeFileSync(protectedFile, '{}')
    fs.writeFileSync(staleScratch, 'x'.repeat(2048))
    fs.writeFileSync(freshScratch, '{}')
    fs.writeFileSync(bigLog, ('line-data\n').repeat(400))

    const tenDaysAgo = Date.now() - 10 * 86400 * 1000
    fs.utimesSync(protectedFile, tenDaysAgo / 1000, tenDaysAgo / 1000)
    fs.utimesSync(staleScratch, tenDaysAgo / 1000, tenDaysAgo / 1000)

    const plan = scanLocalHygiene(tmp, { maxAgeDays: 7, maxLogBytes: 1024 })
    assert.deepEqual(plan.staleEntries.map(e => e.name), ['old-probe-dump.json'])
    assert.equal(plan.oversizedLogs.length, 1)

    const res = applyLocalHygiene(plan)
    assert.equal(res.removed, 1)
    assert.equal(res.trimmed, 1)
    assert.equal(fs.existsSync(staleScratch), false)
    assert.equal(fs.existsSync(protectedFile), true)
    assert.equal(fs.existsSync(freshScratch), true)
    assert.ok(fs.statSync(bigLog).size <= 512)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
