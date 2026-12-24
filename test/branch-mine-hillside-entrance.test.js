'use strict'

// Hillside mine entrance clearance (src/modes/mining/mine-shaft.js `clearEntrance`) and
// bounded stall release for unstarted shaft entries (src/modes/goal/stall-release.js).
// Live 2026-12-06 14:59 JST: at a hillside shaft entrance (15319, 101, 11382) (stone, with open air
// at (15317..15318, 101, 11382) and y=102), Bot stood nearby at (15318.5, 102.6, 11384) and looped on
// 「縦坑を施工します（入口の (15319,101,11382) に届く足場がありません。）」 without digging or retiring.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { ensureShaft } = require('../src/modes/mining/mine-shaft')
const { releaseStalledTargets } = require('../src/modes/goal/stall-release')
const { selectVisibleBlockFace } = require('../src/combat/aim')

const SCOPE = { profile: 'test', realmId: 'one', dimension: 'overworld' }
const LIVE_STATE = {
  profile: 'test',
  realm: { id: 'one' },
  dimension: 'overworld',
  connectionId: 'conn-1',
  startedAt: '2026-12-06T06:00:00Z',
  runtimeEntityId: '1',
  lifecycle: { deathId: 0 },
  phase: 'spawned',
  health: 20
}

function makeBlock (name, extra = {}) {
  const isAir = /^minecraft:(?:air|cave_air|void_air)$/.test(name)
  return {
    known: true,
    name,
    boundingBox: isAir ? 'empty' : 'block',
    diggable: !isAir,
    natural: true,
    protected: false,
    extra: [],
    properties: {},
    ...extra
  }
}

function makeEntranceFixture ({ feetStart, heldSlot = 0, blocks = new Map(), pickWorks = true } = {}) {
  let feet = { ...feetStart }
  let activeSlot = heldSlot
  const items = [
    { slot: 0, name: 'minecraft:iron_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 200 },
    { slot: 1, name: 'minecraft:ladder', count: 64 },
    { slot: 2, name: 'minecraft:cobblestone', count: 64 }
  ]
  const mined = []
  const walked = []
  const picked = []
  const logs = []

  const getBlock = (x, y, z) => {
    const key = `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`
    if (blocks.has(key)) return blocks.get(key)
    if (y <= 100) return makeBlock('minecraft:stone')
    return makeBlock('minecraft:air')
  }
  const world = { getBlock }

  const plan = {
    id: 'hillside-plan',
    scope: SCOPE,
    site: { anchor: { x: 15319, z: 11382 }, direction: 'south', width: 16, length: 16, surfaceY: 101 },
    layers: [{ id: 'upper', y: 32 }, { id: 'lower', y: -55 }],
    shaft: {
      topY: 101,
      bottomY: -55,
      columns: [
        { x: 15319, z: 11382 },
        { x: 15320, z: 11382 },
        { x: 15319, z: 11383 },
        { x: 15320, z: 11383 }
      ],
      ladder: { x: 15319, z: 11382, face: 3, support: { x: 15319, z: 11381 } },
      approach: { x: 15319.5, y: 101, z: 11384.5 },
      topLanding: { x: 15319.5, y: 101, z: 11381.5 },
      entranceClear: [{ x: 15319, y: 101, z: 11382 }]
    }
  }
  const branch = {
    version: 1,
    plan,
    shaft: { depth: 101, landings: {} },
    progress: { upper: { cursor: 0, confirmedSteps: 0 }, lower: { cursor: 0, confirmedSteps: 0 } },
    storage: { pairs: {} },
    failures: {}
  }

  const ctx = {
    cancelled: () => false,
    getFeet: () => ({ ...feet }),
    getBlock,
    log: line => logs.push(line),
    shared: {},
    memory: { early: { mine: { branch } } },
    saveMine: async () => true,
    runtime: {
      raw: () => ({ ...LIVE_STATE, heldItem: items.find(i => i.slot === activeSlot) ?? null }),
      inventory: () => ({ known: true, uncertain: false, items })
    },
    hands: {
      canMine: target => {
        const held = items.find(i => i.slot === activeSlot)
        if (!held || held.name !== 'minecraft:iron_pickaxe') return false
        return !!selectVisibleBlockFace({ eye: { x: feet.x, y: feet.y + 1.62, z: feet.z }, target, world, maxReach: 4.5 })
      },
      pick: async target => {
        picked.push({ ...target })
        if (!pickWorks) return false
        activeSlot = 0
        return true
      },
      reason: () => {
        const held = items.find(i => i.slot === activeSlot)
        if (!held || held.name !== 'minecraft:iron_pickaxe') return '適切なツルハシの装備を確認できません: stone'
        return '射程内の採掘面への視線が遮られているか、未取得です。'
      }
    },
    minePorts: {
      walk: async target => {
        feet = { ...target }
        walked.push({ ...target })
        return { status: 'completed', code: 'MINE_POSITION_RECEIVED', serverConfirmed: true }
      },
      confirmPosition: async target => ({ status: 'completed', code: 'MINE_POSITION_RECEIVED', serverConfirmed: true, target }),
      mine: async target => {
        const k = `${target.x},${target.y},${target.z}`
        blocks.set(k, makeBlock('minecraft:air'))
        mined.push({ ...target })
        return { status: 'completed', code: 'MINE_AIR_RECEIVED', serverConfirmed: true }
      },
      observe: async () => {}
    }
  }
  return { ctx, branch, blocks, mined, walked, picked, logs }
}

test('clearEntrance equips pickaxe when a non-pickaxe is held and digs the hillside entrance stone', async () => {
  const blocks = new Map()
  blocks.set('15319,101,11382', makeBlock('minecraft:stone'))
  // Bot stands beside the entrance with ladder held (slot 1), while iron pickaxe is in slot 0.
  const f = makeEntranceFixture({
    feetStart: { x: 15318.5, y: 101, z: 11383.5 },
    heldSlot: 1,
    blocks
  })
  // After clearing entrance, stop at ladder supply so ensureShaft returns quickly without needing full shaft descent.
  f.ctx.runtime.inventory = () => ({
    known: true,
    uncertain: false,
    items: [{ slot: 0, name: 'minecraft:iron_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 200 }]
  })

  const out = await ensureShaft(f.ctx, f.branch, 'upper')
  assert.notEqual(out.code, 'MINE_ENTRANCE_DIG_REFUSED', JSON.stringify({ out, logs: f.logs }))
  assert.equal(f.picked.length, 1, 'pickaxe was equipped before mining')
  assert.equal(f.mined.length, 1, 'entrance stone was dug')
  assert.deepEqual(f.mined[0], { x: 15319, y: 101, z: 11382 })
})

test('clearEntrance moves to an adjacent open hillside stand outside planned columns when planned stands are blocked', async () => {
  const blocks = new Map()
  // Target stone at (15319, 101, 11382).
  blocks.set('15319,101,11382', makeBlock('minecraft:stone'))
  // Block line of sight from approach (15319.5, 101, 11384.5) and other planned columns at z=11383.
  blocks.set('15319,101,11383', makeBlock('minecraft:stone'))
  blocks.set('15319,102,11383', makeBlock('minecraft:stone'))
  blocks.set('15320,101,11383', makeBlock('minecraft:stone'))
  blocks.set('15320,102,11383', makeBlock('minecraft:stone'))
  blocks.set('15320,101,11382', makeBlock('minecraft:stone'))
  blocks.set('15320,102,11382', makeBlock('minecraft:stone'))
  blocks.set('15319,101,11381', makeBlock('minecraft:stone'))
  blocks.set('15319,102,11381', makeBlock('minecraft:stone'))
  // West side (15317..15318, 101, 11382) and y=102 above are open air with solid stone floor at y=100.

  const f = makeEntranceFixture({
    feetStart: { x: 15319.5, y: 101, z: 11384.5 },
    heldSlot: 0,
    blocks
  })
  f.ctx.runtime.inventory = () => ({
    known: true,
    uncertain: false,
    items: [{ slot: 0, name: 'minecraft:iron_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 200 }]
  })

  const out = await ensureShaft(f.ctx, f.branch, 'upper')
  assert.notEqual(out.code, 'MINE_ENTRANCE_DIG_REFUSED', JSON.stringify({ out, walked: f.walked, logs: f.logs }))
  assert.ok(f.walked.length >= 1, 'walked to an open hillside stand outside planned columns')
  assert.equal(f.mined.length, 1, 'dug the hillside entrance stone from the adjacent stand')
  assert.deepEqual(f.mined[0], { x: 15319, y: 101, z: 11382 })
})

test('stall-release retires an unstarted shaft entry after repeated stalls or prior entrance failure', () => {
  const record = {
    early: {
      mine: {
        branch: {
          plan: { shaft: { topY: 101 } },
          shaft: { depth: 101, landings: {} }
        }
      }
    }
  }
  const first = releaseStalledTargets(record)
  assert.deepEqual(first, ['mine shaft entry retry'])
  assert.equal(record.early.mine.branch.retiring, undefined)

  const second = releaseStalledTargets(record)
  assert.deepEqual(second, ['mine shaft entry retire'])
  assert.equal(record.early.mine.branch.retiring, 'MINE_ENTRANCE_STALLED')

  const withFailure = {
    early: {
      mine: {
        branch: {
          plan: { shaft: { topY: 101 } },
          shaft: { depth: 101, landings: {}, entryFailures: 1 }
        }
      }
    }
  }
  const immediate = releaseStalledTargets(withFailure)
  assert.deepEqual(immediate, ['mine shaft entry retire'])
  assert.equal(withFailure.early.mine.branch.retiring, 'MINE_ENTRANCE_STALLED')
})

// Live 2026-12-25 01:03-01:13 JST: the shaft at 308,46 (top Y115, the layer Y48) was dug down to Y98 with its ladder
// before dusk; the night's stalls then retired the site as an entrance never begun (MINE_ENTRANCE_STALLED).
test('stall-release leaves a shaft dug down a block or more: it is begun, whatever its confirmed depth', () => {
  const branch = { plan: { shaft: { topY: 115 } }, shaft: { depth: 115, landings: {}, entry: true, dugDepth: 98 } }
  const record = { early: { mine: { branch } } }
  assert.deepEqual(releaseStalledTargets(record), [])
  assert.deepEqual(releaseStalledTargets(record), [])
  assert.equal(branch.retiring, undefined)
  assert.equal(branch.shaft.entryStalled, undefined)
  // Its entry torch not yet placed, still begun once a block is dug.
  const early = { plan: { shaft: { topY: 115 } }, shaft: { depth: 115, landings: {}, dugDepth: 114 } }
  assert.deepEqual(releaseStalledTargets({ early: { mine: { branch: early } } }), [])
  // A depth that is not below the top (nothing dug) is no beginning.
  const none = { plan: { shaft: { topY: 115 } }, shaft: { depth: 115, landings: {}, entry: true, dugDepth: 115 } }
  const noneRecord = { early: { mine: { branch: none } } }
  assert.deepEqual(releaseStalledTargets(noneRecord), ['mine shaft entry retry'])
  assert.deepEqual(releaseStalledTargets(noneRecord), ['mine shaft entry retire'])
})

// Live 2026-12-24 17:20 to 12-25 02:48 JST: six sites retired with MINE_ENTRANCE_STALLED, four never reached; the stalls
// were spent on the materials, the trips and the nights.
test('stall-release charges the entrance only with a stall at the shaft\'s own work (shared.mineShaftStage)', () => {
  const { SHAFT_STAGE_MS } = require('../src/modes/goal/stall-release')
  const make = () => ({ early: { mine: { branch: { plan: { id: 'site-5', shaft: { topY: 101 } }, shaft: { depth: 101, landings: {} } } } } })
  const at = 60 * 60000, now = () => at
  const away = make()
  for (const shared of [{}, { mineShaftStage: { plan: 'site-5', at: at - SHAFT_STAGE_MS - 1 } }, { mineShaftStage: { plan: 'another-site', at } }]) {
    assert.deepEqual(releaseStalledTargets(away, { now, shared }), [], JSON.stringify(shared))
  }
  assert.equal(away.early.mine.branch.shaft.entryStalled, undefined, 'nothing charged')
  assert.equal(away.early.mine.branch.retiring, undefined)
  const stuck = make(), shared = { mineShaftStage: { plan: 'site-5', at: at - 60000 } }
  assert.deepEqual(releaseStalledTargets(stuck, { now, shared }), ['mine shaft entry retry'])
  assert.deepEqual(releaseStalledTargets(stuck, { now, shared }), ['mine shaft entry retire'])
  assert.equal(stuck.early.mine.branch.retiring, 'MINE_ENTRANCE_STALLED')
})
