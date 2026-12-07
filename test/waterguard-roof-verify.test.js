'use strict'

// Regression tests for the 2026-12-04 19:05-19:20 JST roof-hatch ladder loop
// (.local/incidents/ladder-loop-1905-1920.log): after all 1376 placements and
// 613 waterlogs finished, roofAccess(down) failed to close the hatch, verifyPairs
// forced a redundant descent even with all 30 pairs already verified, and
// toggle:roof-hatch climbed back up to the roof because shaftGround (dy=-5) was
// outside nearbyStands.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const model = require('../src/modes/house/waterguard-blueprint')
const { waterguardWorld, received, key } = require('./helpers/waterguard-world')
const { accessLayout, roofAccess } = require('../src/modes/house/waterguard-access')
const { nearbyStands } = require('../src/modes/house/waterguard-placement-plan')
const { createWaterguardApproach } = require('../src/modes/house/waterguard-approach')
const { runWaterguard } = require('../src/modes/house/waterguard-runtime')
const { liveScope } = require('../src/modes/house/waterguard-journal')

test('roofAccess descent retries closing the hatch after recentering at shaftGround and logs failures', async () => {
  const world = waterguardWorld({ rotation: 0 })
  const layout = accessLayout(world.origin)
  const shaftGround = { x: layout.column.x + 0.5, y: world.origin.y + 1, z: layout.column.z + 0.5 }
  let feet = { ...layout.roof }, clock = 1000, closeAttempts = 0
  const walks = [], logs = []
  const args = {
    origin: world.origin,
    getBlock: world.getBlock,
    getFeet: () => feet,
    aborted: () => false,
    now: () => clock,
    sleep: async ms => { clock += ms },
    log: msg => logs.push(msg),
    walk: async to => { walks.push({ ...to }); feet = { ...to }; return true },
    ladderMove: async () => {
      feet = { x: shaftGround.x + 0.06, y: shaftGround.y, z: shaftGround.z }
      return { status: 'completed', serverConfirmed: true }
    },
    useBlock: async options => {
      if (options.open === true) { world.setOpen(layout.hatch, true); return true }
      closeAttempts++
      if (closeAttempts === 1) return false
      world.setOpen(layout.hatch, false)
      return true
    }
  }
  assert.equal(await roofAccess({ ...args, direction: 'down' }), true)
  assert.equal(closeAttempts, 2, 'retries closing the hatch once after recentering on shaftGround')
  assert.equal(world.getBlock(layout.hatch.position.x, layout.hatch.position.y, layout.hatch.position.z).properties.open_bit, 0)
  assert.deepEqual(feet, layout.bottom)

  // Persistent close refusal logs the reason instead of failing silently.
  feet = { ...layout.roof }
  logs.length = 0
  assert.equal(await roofAccess({
    ...args,
    direction: 'down',
    useBlock: async options => {
      if (options.open === true) { world.setOpen(layout.hatch, true); return true }
      return false
    }
  }), false)
  assert.ok(logs.some(line => line.includes('ハッチを閉められません')))
})

test('nearbyStands includes shaftGround (dy=-5) under roof-hatch so closing from the room does not climb up', () => {
  const world = waterguardWorld({ rotation: 0 })
  const layout = accessLayout(world.origin)
  world.setOpen(layout.hatch, true)
  const shaftGround = { x: layout.column.x + 0.5, y: world.origin.y + 1, z: layout.column.z + 0.5 }
  const stands = nearbyStands(world.getBlock, layout.hatch.position, layout.bottom)
  const groundIndex = stands.findIndex(p => p.x === shaftGround.x && p.y === shaftGround.y && p.z === shaftGround.z)
  const roofIndex = stands.findIndex(p => p.x === layout.roof.x && p.y === layout.roof.y && p.z === layout.roof.z)
  assert.ok(groundIndex >= 0, 'shaftGround at dy=-5 is a valid stand for roof-hatch')
  assert.ok(roofIndex < 0 || groundIndex < roofIndex, 'shaftGround is preferred over climbing up to layout.roof when already in the room')
})

test('approach.finish closes the hatch from the finished roof after exiting the ladder shaft onto layout.roof', async () => {
  const world = waterguardWorld({ rotation: 0 })
  const layout = accessLayout(world.origin)
  world.setOpen(layout.hatch, true)
  let feet = { x: layout.column.x + 0.5, y: world.origin.y + 5, z: layout.column.z + 0.5 }
  const walks = []
  const ctx = {
    getBlock: world.getBlock,
    getFeet: () => feet,
    cancelled: () => false,
    hands: { walk: async to => { walks.push({ ...to }); return false }, why: () => null },
    house: {
      useBlock: async req => {
        if (req.action === 'toggle') { world.setOpen(layout.hatch, req.open); return true }
        return false
      }
    },
    operations: { interactions: { useDoor: async () => true } },
    runtime: {
      mineLadderMove: async request => {
        feet = { ...request.to }
        return { status: 'completed', serverConfirmed: true }
      }
    },
    log: () => {}
  }
  const approach = createWaterguardApproach(ctx, world.origin)
  assert.equal(await approach.go(layout.roof), true)
  assert.deepEqual(feet, layout.roof)
  assert.equal(await approach.finish(), true)
  assert.equal(world.getBlock(layout.hatch.position.x, layout.hatch.position.y, layout.hatch.position.z).properties.open_bit, 0)
  assert.equal(walks.length, 0, 'finish on the finished roof closes the hatch directly instead of walking to shaftGround')
})

test('runWaterguard with 30 verified pairs skips redundant chest descent, preserves roofUpVerified, and completes roof verification', async () => {
  const world = waterguardWorld({ rotation: 0 })
  const origin = world.origin
  const layout = accessLayout(origin)
  const stone = received('stone')
  const getBlock = (x, y, z) => world.blocks.get(`${x},${y},${z}`) ?? (y <= origin.y ? stone : received('air'))
  const pairs = model.chestPairs(origin)
  const mateByPos = new Map()
  for (const pair of pairs) {
    mateByPos.set(key(pair[0].position), pair[1].position)
    mateByPos.set(key(pair[1].position), pair[0].position)
  }
  let feet = { ...layout.roof }, clock = 1000
  let upMoves = 0, downMoves = 0, failFinalDownOnce = true
  const rawState = {
    dimension: 'overworld',
    realm: { id: 'realm-1' },
    connectionId: 'conn-1',
    startedAt: 1,
    runtimeEntityId: '1',
    lifecycle: { deathId: 1 }
  }
  const inv = {
    known: true,
    items: [
      { slot: 0, name: 'minecraft:iron_pickaxe', count: 1, durabilityRemaining: 200 },
      { slot: 1, name: 'minecraft:shield', count: 1 },
      { slot: 2, name: 'minecraft:cooked_beef', count: 8 },
      { slot: 3, name: 'minecraft:iron_helmet', count: 1, durabilityRemaining: 100 },
      { slot: 4, name: 'minecraft:iron_chestplate', count: 1, durabilityRemaining: 100 },
      { slot: 5, name: 'minecraft:iron_leggings', count: 1, durabilityRemaining: 100 },
      { slot: 6, name: 'minecraft:iron_boots', count: 1, durabilityRemaining: 100 }
    ]
  }
  const ctx = {
    shared: {
      waterguardAutoBuild: true,
      playerDiamondFirst: true,
      playerHouse: { origin, operational: true, done: false, spawn: true },
      playerBase: { ...pairs[0][0].position }
    },
    memory: {
      early: {
        spawnReady: true,
        waterguard: {
          version: 1,
          blueprint: model.ID,
          hash: model.HASH,
          origin: { ...origin },
          operational: true,
          done: false,
          adopted: true,
          roofVerified: false,
          verifiedPairs: pairs.map(pair => ({ ...pair[0].position })),
          failures: {},
          wasAway: false,
          confirmedActions: 2000,
          starter: { version: 1, hash: require('../src/modes/house/waterguard-starter-blueprint').HASH, ready: true, upgrade: { started: true, completed: true } }
        }
      }
    },
    cancelled: () => false,
    getBlock,
    getFeet: () => feet,
    getInventory: () => inv,
    now: () => clock,
    sleep: async ms => { clock += ms },
    saveMine: async () => true,
    log: () => {},
    goal: { step: () => {} },
    hands: { walk: async to => { feet = { ...to }; return true }, why: () => null },
    house: {
      chestPair: at => mateByPos.get(key(at)) ?? null,
      useBlock: async req => {
        if (req.action === 'toggle') { world.setOpen(layout.hatch, req.open); return true }
        return false
      },
      why: () => null
    },
    operations: { interactions: { useDoor: async () => true } },
    runtime: {
      raw: () => rawState,
      inventory: () => inv,
      armor: () => ({ known: true, worn: [] }),
      mineLadderMove: async request => {
        if (request.to.y > request.from.y) {
          upMoves++
          feet = { ...request.to }
          return { status: 'completed', serverConfirmed: true }
        }
        downMoves++
        // Fail the final verification descent once after roofAccess(up) has already succeeded.
        if (upMoves >= 1 && failFinalDownOnce) {
          failFinalDownOnce = false
          return { status: 'blocked', reason: 'LADDER_NO_PROGRESS', serverConfirmed: false }
        }
        feet = { ...request.to }
        return { status: 'completed', serverConfirmed: true }
      }
    }
  }
  ctx.memory.early.waterguard.verificationScope = liveScope(ctx)

  const first = await runWaterguard(ctx)
  assert.equal(first.code, 'WATERGUARD_VERIFY_ROOF', 'all 30 verified pairs skip WATERGUARD_VERIFY_STORAGE and enter roof verification')
  assert.equal(ctx.memory.early.waterguard.roofUpVerified, true, 'completed upward climb is preserved across failed descent')
  assert.equal(upMoves, 1)

  // Close the hatch left open by the failed descent, simulating toggle:roof-hatch completing on the roof.
  world.setOpen(layout.hatch, false)
  const second = await runWaterguard(ctx)
  assert.equal(second.code, 'WATERGUARD_ROOF_READY')
  assert.equal(ctx.memory.early.waterguard.roofVerified, true)
  assert.equal(ctx.memory.early.waterguard.roofUpVerified, undefined)
  assert.equal(upMoves, 1, 'does not re-climb up when roofUpVerified is already true on the roof')
  assert.equal(downMoves, 3, 'initial descent to room + failed descent + single retry descent')
})

test('a base finished once does not let a failing roof check hold everything: three tries, then on (live 2026-12-08 01:12-01:24 JST)', async () => {
  const world = waterguardWorld({ rotation: 0 })
  const origin = world.origin
  const layout = accessLayout(origin)
  const stone = received('stone')
  const getBlock = (x, y, z) => world.blocks.get(`${x},${y},${z}`) ?? (y <= origin.y ? stone : received('air'))
  const pairs = model.chestPairs(origin)
  const mateByPos = new Map()
  for (const pair of pairs) {
    mateByPos.set(key(pair[0].position), pair[1].position)
    mateByPos.set(key(pair[1].position), pair[0].position)
  }
  let feet = { ...layout.roof }, clock = 1000
  let upMoves = 0, downMoves = 0
  const rawState = {
    dimension: 'overworld',
    realm: { id: 'realm-1' },
    connectionId: 'conn-1',
    startedAt: 1,
    runtimeEntityId: '1',
    lifecycle: { deathId: 1 }
  }
  const inv = {
    known: true,
    items: [
      { slot: 0, name: 'minecraft:iron_pickaxe', count: 1, durabilityRemaining: 200 },
      { slot: 1, name: 'minecraft:shield', count: 1 },
      { slot: 2, name: 'minecraft:cooked_beef', count: 8 },
      { slot: 3, name: 'minecraft:iron_helmet', count: 1, durabilityRemaining: 100 },
      { slot: 4, name: 'minecraft:iron_chestplate', count: 1, durabilityRemaining: 100 },
      { slot: 5, name: 'minecraft:iron_leggings', count: 1, durabilityRemaining: 100 },
      { slot: 6, name: 'minecraft:iron_boots', count: 1, durabilityRemaining: 100 }
    ]
  }
  const ctx = {
    shared: {
      waterguardAutoBuild: true,
      playerDiamondFirst: true,
      playerHouse: { origin, operational: true, done: false, spawn: true },
      playerBase: { ...pairs[0][0].position }
    },
    memory: {
      early: {
        spawnReady: true,
        waterguard: {
          version: 1,
          blueprint: model.ID,
          hash: model.HASH,
          origin: { ...origin },
          operational: true,
          done: false,
          adopted: true,
          roofVerified: false,
          completedAt: 1,
          verifiedPairs: pairs.map(pair => ({ ...pair[0].position })),
          failures: {},
          wasAway: false,
          confirmedActions: 2000,
          starter: { version: 1, hash: require('../src/modes/house/waterguard-starter-blueprint').HASH, ready: true, upgrade: { started: true, completed: true } }
        }
      }
    },
    cancelled: () => false,
    getBlock,
    getFeet: () => feet,
    getInventory: () => inv,
    now: () => clock,
    sleep: async ms => { clock += ms },
    saveMine: async () => true,
    log: () => {},
    goal: { step: () => {} },
    hands: { walk: async to => { feet = { ...to }; return true }, why: () => null },
    house: {
      chestPair: at => mateByPos.get(key(at)) ?? null,
      useBlock: async req => {
        if (req.action === 'toggle') { world.setOpen(layout.hatch, req.open); return true }
        return false
      },
      why: () => null
    },
    operations: { interactions: { useDoor: async () => true } },
    runtime: {
      raw: () => rawState,
      inventory: () => inv,
      armor: () => ({ known: true, worn: [] }),
      mineLadderMove: async request => {
        if (request.to.y > request.from.y) {
          upMoves++
          feet = { ...request.to }
          return { status: 'completed', serverConfirmed: true }
        }
        downMoves++
        // Fail the final verification descent once after roofAccess(up) has already succeeded.
        if (upMoves >= 1) {
          return { status: 'blocked', reason: 'LADDER_NO_PROGRESS', serverConfirmed: false }
        }
        feet = { ...request.to }
        return { status: 'completed', serverConfirmed: true }
      }
    }
  }
  ctx.memory.early.waterguard.verificationScope = liveScope(ctx)
  const codes = []
  for (let n = 0; n < 3; n++) { world.setOpen(layout.hatch, false); codes.push((await runWaterguard(ctx)).code) }
  assert.deepEqual(codes, ['WATERGUARD_VERIFY_ROOF', 'WATERGUARD_VERIFY_ROOF', 'WATERGUARD_ROOF_READY'])
  assert.equal(ctx.memory.early.waterguard.roofVerified, true)
  assert.equal(ctx.memory.early.waterguard.roofTries, undefined)
})
