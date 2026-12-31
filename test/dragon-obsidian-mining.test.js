'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createMining } = require('../src/actions/mining')
const { classifyObsidian, standSafeForObsidian, findObsidianStands } = require('../src/actions/obsidian-mining-safety')
const { collectObsidian } = require('../src/modes/dragon-obsidian')
const { cellRest } = require('../src/modes/supply-cell-rest')

const block = (name, box = 'block', properties = {}, runtimeId = 1) => ({
  known: true,
  name: name.startsWith('minecraft:') ? name : `minecraft:${name}`,
  boundingBox: box,
  properties,
  extra: [],
  diggable: box === 'block',
  runtimeId
})

function makeWorld (overrides = new Map(), defaultFloorY = -56) {
  const getBlock = (x, y, z) => {
    const hit = overrides.get(`${x},${y},${z}`)
    if (hit) return hit
    if (y <= defaultFloorY) return block('deepslate', 'block')
    return block('cave_air', 'empty', {}, 0)
  }
  return { getBlock }
}

function makeState (feet, { held = { name: 'minecraft:diamond_pickaxe', slot: 0, count: 1, durabilityKnown: true, durabilityRemaining: 100 } } = {}) {
  return {
    phase: 'spawned',
    gameMode: 'survival',
    dimension: 'overworld',
    dead: false,
    isDead: false,
    health: 20,
    maxHealth: 20,
    position: { x: feet.x, y: feet.y + 1.62, z: feet.z },
    selectedSlot: held ? held.slot : 0,
    heldItem: held,
    inventory: { known: true, uncertain: false, items: held ? [held] : [] }
  }
}

test('obsidian_mine allows mining lava-bordered obsidian from an isolated elevated stand and refuses unsafe stances', () => {
  // Obsidian at (10, -55, 10), lava beside at (9, -55, 10) and below at (10, -56, 10).
  // Dry deepslate bank at (11, -55, 10), (12, -55, 10), (11, -55, 11).
  const cells = new Map([
    ['10,-55,10', block('obsidian', 'block', {}, 42)],
    ['9,-55,10', block('lava', 'empty', { liquid_depth: 0 }, 10)],
    ['10,-56,10', block('lava', 'empty', { liquid_depth: 0 }, 10)],
    ['11,-55,10', block('deepslate', 'block')],
    ['12,-55,10', block('deepslate', 'block')],
    ['11,-55,11', block('deepslate', 'block')],
    ['10,-55,11', block('deepslate', 'block')],
    ['10,-55,9', block('deepslate', 'block')]
  ])
  const world = makeWorld(cells)
  const target = {
    x: 10, y: -55, z: 10,
    accessPreparation: 'obsidian_mine',
    expectedName: 'minecraft:obsidian',
    expectedRuntimeId: 42,
    requiredTool: { kind: 'pickaxe', tier: 4, reserve: 1 }
  }

  // Safe: elevated (+1) and Manhattan distance 2 (12, -54, 10) -> allowed.
  let state = makeState({ x: 12.5, y: -54, z: 10.5 })
  const mining = createMining({ getState: () => state, world, getInput: () => ({}) })
  const okPlan = mining.preview([target])
  assert.equal(okPlan.ready, true, okPlan.errors.join('; '))

  // Safe: elevated (+1) diagonal (11, -54, 11) -> Manhattan distance 2 -> allowed.
  state = makeState({ x: 11.5, y: -54, z: 11.5 })
  assert.equal(mining.preview([target]).ready, true)

  // Unsafe: elevated (+1) but Manhattan distance 1 (11, -54, 10) when lava is beside target -> refused.
  state = makeState({ x: 11.5, y: -54, z: 10.5 })
  assert.equal(mining.preview([target]).ready, false)

  // Unsafe: same Y as obsidian (12, -55, 10) -> refused.
  cells.set('12,-55,10', block('cave_air', 'empty', {}, 0))
  state = makeState({ x: 12.5, y: -55, z: 10.5 })
  assert.equal(mining.preview([target]).ready, false)

  // Unsafe: standing adjacent to lava at (13, -55, 10) -> refused.
  cells.set('12,-55,10', block('deepslate', 'block'))
  cells.set('13,-55,10', block('lava', 'empty', { liquid_depth: 0 }, 10))
  state = makeState({ x: 12.5, y: -54, z: 10.5 })
  assert.equal(mining.preview([target]).ready, false)
})

test('classifyObsidian rejects hazards above and portal frames, and orders solid-below before lava-below', () => {
  const cells = new Map([
    ['0,-55,0', block('obsidian', 'block')],
    ['0,-54,0', block('lava', 'empty', { liquid_depth: 0 })],
    ['2,-55,0', block('obsidian', 'block')],
    ['2,-54,0', block('nether_portal', 'empty')],
    ['4,-55,0', block('obsidian', 'block')],
    ['5,-55,0', block('lava', 'empty', { liquid_depth: 0 })],
    ['6,-55,0', block('obsidian', 'block')],
    ['6,-56,0', block('lava', 'empty', { liquid_depth: 0 })]
  ])
  const { getBlock } = makeWorld(cells)
  assert.equal(classifyObsidian(getBlock, { x: 0, y: -55, z: 0 }).eligible, false)
  assert.equal(classifyObsidian(getBlock, { x: 2, y: -55, z: 0 }).eligible, false)

  const sideLavaOnly = classifyObsidian(getBlock, { x: 4, y: -55, z: 0 })
  const belowLava = classifyObsidian(getBlock, { x: 6, y: -55, z: 0 })
  assert.equal(sideLavaOnly.eligible, true)
  assert.equal(belowLava.eligible, true)
  assert.ok(sideLavaOnly.tier < belowLava.tier)
})

test('the obsidian scan finds exposed sources past a buried pocket, rejecting a nearby shrieker', async () => {
  const lava = block('lava', 'empty', { liquid_depth: 0 })
  const cells = new Map([
    ['3,-55,3', lava], ['3,-54,3', block('stone')],
    ['-6,-55,2', lava], ['-6,-55,5', block('sculk_shrieker')],
    ['38,-55,3', lava], ['39,-55,3', block('flowing_lava', 'empty', { liquid_depth: 4 })]
  ])
  const { getBlock } = makeWorld(cells)
  const { scanObsidian, coolingSurvey } = require('../src/modes/dragon-obsidian')
  const ctx = { getBlock, getFeet: () => ({ x: 0.5, y: -54, z: 0.5 }) }
  const cooling = coolingSurvey(ctx)
  assert.deepEqual(await scanObsidian(ctx, { cooling, rested: { resting: () => false }, skip: () => false }), [])
  assert.deepEqual(cooling.sources(), [{ x: 38, y: -55, z: 3 }])
  const nearby = coolingSurvey({ ...ctx, runtime: { hostiles: () => [{ entityType: 'minecraft:warden', position: { x: 24, y: -37, z: 5 } }] } })
  nearby.visit(lava, 38, -55, 3)
  assert.deepEqual(nearby.sources(), [], 'the observed Warden also excludes work on the floor below it')
})

test('2026-12-31 17:49 JST: the dug ways to a lava keep off sculk and a shrieker, and end once a warden comes', async () => {
  const { deepDark } = require('../src/modes/deep-dark')
  const { coolingSurvey } = require('../src/modes/dragon-obsidian')
  const { coolLava } = require('../src/modes/dragon-early-quarry')
  const { getBlock } = makeWorld(new Map([['60,-55,0', block('sculk_shrieker')], ['0,-55,5', block('sculk')], ['0,-55,6', block('sculk_vein')]]))
  let mobs = []
  const ctx = { getBlock, getFeet: () => ({ x: 0.5, y: -54, z: 0.5 }), shared: {}, log: () => {}, cancelled: () => false,
    runtime: { hostiles: () => mobs, inventory: () => ({ known: true, items: [] }) }, memory: { early: { mine: {} } } }
  coolingSurvey(ctx).visit(getBlock(60, -55, 0), 60, -55, 0)
  const dark = deepDark(ctx)
  assert.equal(dark.canStep({ x: 43, y: -54, z: 0 }, { x: 45, y: -54, z: 0 }), false, 'toward the shrieker a scan came across')
  assert.equal(dark.canStep({ x: 50, y: -54, z: 0 }, { x: 49, y: -54, z: 0 }), true, 'the way out')
  assert.equal(dark.canStep({ x: 0, y: -54, z: 4 }, { x: 0, y: -54, z: 5 }), false, 'onto sculk')
  assert.equal(dark.canStep({ x: 0, y: -54, z: 6 }, { x: 0, y: -54, z: 5 }), true, 'off a patch it stands on')
  assert.equal(dark.appeared(), false)
  mobs = [{ runtimeId: 7, entityType: 'minecraft:warden', position: { x: 0.5, y: -54, z: 20.5 } }]
  assert.equal(dark.appeared(), true)
  const after = deepDark(ctx)
  assert.equal(after.appeared(), false, 'the way out from it is dug to its end')
  assert.equal(after.canStep({ x: 0, y: -54, z: 0 }, { x: 0, y: -54, z: -1 }), true)
  assert.equal(after.canStep({ x: 0, y: -54, z: 0 }, { x: 0, y: -54, z: 1 }), false)
  ctx.memory.early.mine.pond = { stand: { x: 0, y: -54, z: 10 }, lava: { x: 0, y: -55, z: 12 }, water: { x: 0, y: -54, z: 11 }, waits: 0 }
  assert.equal(await coolLava(ctx, []), false)
  assert.equal(ctx.memory.early.mine.pond, undefined, 'a basin beside the warden is left')
})

test('collectObsidian prioritizes solid-below obsidian, walks to safe elevated stand, and never steps into fluid-adjacent hole', async () => {
  const cells = new Map([
    // Closer obsidian (10,-55,10) has lava directly below (Tier 3).
    ['10,-55,10', block('obsidian', 'block', {}, 101)],
    ['10,-56,10', block('lava', 'empty', { liquid_depth: 0 }, 10)],
    // Slightly farther obsidian (10,-55,12) has solid deepslate below and water beside (Tier 1).
    ['10,-55,12', block('obsidian', 'block', {}, 102)],
    ['9,-55,12', block('water', 'empty', { liquid_depth: 0 }, 11)],
    // Elevated dry bank at y=-55 (feet at y=-54).
    ['11,-55,10', block('deepslate', 'block')],
    ['11,-55,11', block('deepslate', 'block')],
    ['11,-55,12', block('deepslate', 'block')],
    ['12,-55,12', block('deepslate', 'block')]
  ])
  const { getBlock } = makeWorld(cells)
  let feet = { x: 11.5, y: -54, z: 10.5 }
  const items = [{ name: 'minecraft:diamond_pickaxe', slot: 0, count: 1, durabilityKnown: true, durabilityRemaining: 200 }]
  const mined = [], postWalks = []

  const ctx = {
    shared: {},
    now: () => 1000,
    sleep: async () => {},
    cancelled: () => false,
    log: () => {},
    getBlock,
    getFeet: () => feet,
    walk: async p => { postWalks.push(p); return true },
    runtime: {
      inventory: () => ({ known: true, items }),
      raw: () => ({ dimension: 'overworld', heldItem: items[0] })
    },
    operations: {
      inventory: { equip: async () => ({ slot: 0 }) }
    },
    hands: {
      walk: async p => { feet = { ...p }; return true },
      canMine: target => {
        const info = classifyObsidian(getBlock, target)
        return standSafeForObsidian(getBlock, { x: Math.floor(feet.x), y: Math.floor(feet.y), z: Math.floor(feet.z) }, feet.y, target, info) &&
          Math.hypot(target.x + 0.5 - feet.x, target.y - feet.y, target.z + 0.5 - feet.z) <= 3.5
      },
      mine: async target => {
        mined.push(target)
        cells.set(`${target.x},${target.y},${target.z}`, block('cave_air', 'empty', {}, 0))
        items.push({ name: 'minecraft:obsidian', slot: 1, count: 1 })
        return true
      }
    }
  }

  const rested = cellRest(ctx.shared, 'overworld', { now: ctx.now })
  const acted = await collectObsidian(ctx, { rested, skip: () => false })
  assert.equal(acted, true)
  assert.equal(mined.length, 1)
  assert.deepEqual({ x: mined[0].x, y: mined[0].y, z: mined[0].z }, { x: 10, y: -55, z: 12 })
  assert.equal(mined[0].accessPreparation, 'obsidian_mine')
  assert.equal(postWalks.length, 0, 'must never walk into a fluid-adjacent broken obsidian cell')
  assert.ok(findObsidianStands(getBlock, { x: 10, y: -55, z: 10 }, classifyObsidian(getBlock, { x: 10, y: -55, z: 10 }), feet).length > 0)
})

test('collectObsidian uses equipForMining to sync server hand to diamond pickaxe before mining and refuses iron hand', async () => {
  const cells = new Map([
    ['10,-55,10', block('obsidian', 'block', {}, 101)],
    ['11,-55,10', block('deepslate', 'block')]
  ])
  const { getBlock } = makeWorld(cells)
  const feet = { x: 11.5, y: -54, z: 10.5 }
  const ironPick = { name: 'minecraft:iron_pickaxe', slot: 0, count: 1, durabilityKnown: true, durabilityRemaining: 120 }
  const diamondPick = { name: 'minecraft:diamond_pickaxe', slot: 2, count: 1, durabilityKnown: true, durabilityRemaining: 200 }
  const items = [ironPick, diamondPick]
  let selectedSlot = 0
  const equipCalls = []
  const mined = []

  const ctx = {
    shared: {},
    now: () => 1000,
    sleep: async () => {},
    cancelled: () => false,
    log: () => {},
    getBlock,
    getFeet: () => feet,
    runtime: {
      inventory: () => ({ known: true, items }),
      raw: () => ({ dimension: 'overworld', selectedSlot, rawSelectedSlot: selectedSlot, heldItem: items.find(i => i.slot === selectedSlot) ?? null })
    },
    operations: {
      inventory: {
        equip: async () => { throw new Error('expected equipForMining instead of equip') },
        equipForMining: async slot => {
          equipCalls.push(slot)
          selectedSlot = slot
          return { phase: 'completed', slot, sourceSlot: slot, selectionSent: true }
        }
      }
    },
    hands: {
      walk: async () => true,
      canMine: () => selectedSlot === 2,
      mine: async target => {
        assert.equal(selectedSlot, 2, 'must hold diamond pickaxe when mining obsidian')
        mined.push(target)
        cells.set(`${target.x},${target.y},${target.z}`, block('cave_air', 'empty', {}, 0))
        items.push({ name: 'minecraft:obsidian', slot: 3, count: 1 })
        return true
      }
    }
  }

  const rested = cellRest(ctx.shared, 'overworld', { now: ctx.now })
  const acted = await collectObsidian(ctx, { rested, skip: () => false })
  assert.equal(acted, true)
  assert.ok(equipCalls.length >= 2 && equipCalls.every(slot => slot === 2))
  assert.equal(mined.length, 1)

  // If equip leaves an iron pickaxe in hand, collectObsidian must abort instead of breaking obsidian with iron.
  selectedSlot = 0
  cells.set('10,-55,10', block('obsidian', 'block', {}, 102))
  ctx.operations.inventory.equipForMining = async () => ({ phase: 'completed', slot: 0, sourceSlot: 0, selectionSent: true })
  const actedBad = await collectObsidian(ctx, { rested, skip: () => false })
  assert.equal(actedBad, false)
  assert.equal(mined.length, 1)
})

test('enterMine from deep underground (Y-51) reenters a nearby opened mine layer or rises even when cave ceiling is unreceived', async () => {
  const { enterMine } = require('../src/modes/mining/mine-route')
  const scope = { profile: 'test', realmId: 'one', dimension: 'overworld' }
  const plan = {
    version: 1,
    id: 'deep-mine',
    scope,
    segments: [],
    site: { anchor: { x: 0, z: 0 }, direction: 'east', length: 32, width: 16 },
    shaft: {
      topY: 101,
      bottomY: -55,
      approach: { x: 0.5, y: 101, z: 0.5 },
      columns: [{ x: 0, z: 1 }, { x: 1, z: 1 }],
      landings: [{ layer: 'deep', clear: [{ x: 2, y: -55, z: 1 }] }]
    },
    layers: [{ id: 'deep', y: -55 }]
  }
  const branch = { plan, shaft: { landings: { deep: true } }, progress: { deep: { cursor: 0 } } }
  let feet = { x: 10.5, y: -51, z: 1.5 }
  const walks = []
  const getBlock = (x, y, z) => {
    if (y === -56) return block('deepslate', 'block')
    if (y >= -55 && y <= -50) return block('cave_air', 'empty', {}, 0)
    return { known: false }
  }
  const rawState = {
    profile: 'test',
    realm: { id: 'one' },
    dimension: 'overworld',
    connectionId: 'c1',
    startedAt: 't1',
    runtimeEntityId: '1',
    lifecycle: { deathId: 0 },
    phase: 'spawned',
    health: 20
  }
  const ctx = {
    shared: {},
    cancelled: () => false,
    log: () => {},
    getBlock,
    getFeet: () => feet,
    runtime: {
      raw: () => rawState,
      mineState: () => rawState,
      inventory: () => ({ known: true, uncertain: false, items: [] })
    },
    hands: {
      walk: async target => {
        walks.push(target)
        feet = { x: target.x, y: target.y, z: target.z }
        return true
      }
    }
  }

  const out = await enterMine(ctx, branch)
  assert.equal(out.status, 'completed')
  assert.equal(out.code, 'MINE_INSIDE')
  assert.ok(walks.length >= 1)

  // When no nearby opened layer stand exists and the cave ceiling is unreceived, enterMine falls back to rise().
  let rises = 0
  feet = { x: 80.5, y: -51, z: 80.5 }
  ctx.rise = async () => { rises++; return { rose: false, code: 'TRYING' } }
  await enterMine(ctx, branch)
  assert.equal(rises, 1)

  // With climbUp available far underground (190m from entrance, Y=-51.4), enterMine passes force:true and returns MINE_UNDERGROUND_RISING when height increases.
  let climbOpts = null
  let travelCalls = 0
  feet = { x: 162.5, y: -51.4, z: -99.5 }
  ctx.climbUp = async opts => {
    climbOpts = opts
    feet = { x: 162.5, y: -35, z: -99.5 }
    return { rose: true, code: 'CLIMBED' }
  }
  ctx.travelTo = async () => { travelCalls++; return { phase: 'failed' } }
  const rising = await enterMine(ctx, branch)
  assert.equal(climbOpts?.force, true)
  assert.equal(rising.status, 'partial')
  assert.equal(rising.code, 'MINE_UNDERGROUND_RISING')
  assert.equal(travelCalls, 0)
})

test('deep underground climbTarget avoids lava-adjacent ledges and decideNow clears spent failures', () => {
  const { climbTarget } = require('../src/modes/player-stair-out')
  const { createGoalLedger } = require('../src/modes/goal/goal-ledger')
  const { createProgress } = require('../src/modes/dragon-progress')

  const air = { known: true, name: 'minecraft:cave_air', boundingBox: 'empty' }
  const stone = { known: true, name: 'minecraft:deepslate', boundingBox: 'block' }
  const lava = { known: true, name: 'minecraft:lava', boundingBox: 'empty' }
  const block = (x, y, z) => {
    // Higher ledge at (3, -44, 0) has lava right beside it at (4, -44, 0) -> must be rejected.
    if (x === 4 && y === -44 && z === 0) return lava
    if (x === 3 && z === 0 && (y === -44 || y === -43)) return air
    if (x === 3 && z === 0 && y === -45) return stone
    // Safe dry ledge at (-4, -46, 0) with no lava nearby -> must be selected.
    if (x === -4 && z === 0 && (y === -46 || y === -45)) return air
    if (x === -4 && z === 0 && y === -47) return stone
    if (y === -51 || y === -50) return air
    return stone
  }
  const picked = climbTarget({ block, feet: { x: 0.5, y: -51.4, z: 0.5 } })
  assert.ok(picked)
  assert.deepEqual(picked.target, { x: -4, y: -46, z: 0 })

  const shared = {}
  const ledger = createGoalLedger({ shared, now: () => 1000 })
  ledger.open('early.diamond')
  ledger.look({ value: 2, scope: 's/0' })
  const failure = { stage: 'rise', code: 'STILL_COVERED', state: { cell: '0,-51,0' } }
  for (let i = 0; i < 3; i++) ledger.fail(failure)
  assert.equal(ledger.spent(failure), true)
  const progress = createProgress({ shared, ledger, now: () => 1000 })
  progress.decideNow('60 秒')
  progress.decideNow('120 秒')
  assert.equal(ledger.spent(failure), true)
  progress.decideNow('180 秒')
  assert.equal(ledger.spent(failure), false)
})

test('climbOut with force rises under unreceived cave ceiling and stops once open sky is confirmed', async () => {
  const { climbOut } = require('../src/modes/player-climb')
  const cells = new Map()
  const at = { x: 0.5, y: -51, z: 0.5 }
  let dirt = 10
  const block = (x, y, z) => {
    const key = `${x},${y},${z}`
    if (cells.has(key)) return cells.get(key)
    // Until feet reach y=-49, ceiling above y=-45 is unreceived; once at y=-49, open sky is received.
    if (at.y < -49 && y > -45) return { known: false }
    if (y >= -51) return { known: true, name: 'minecraft:air', boundingBox: 'empty' }
    return { known: true, name: 'minecraft:deepslate', boundingBox: 'block' }
  }
  const ports = {
    feet: () => ({ ...at }),
    block,
    dirt: () => dirt,
    walk: async () => true,
    why: () => null,
    canMine: () => true,
    mine: async () => true,
    pillar: async (column, y) => {
      cells.set(`${column.x},${y},${column.z}`, { known: true, name: 'minecraft:dirt', boundingBox: 'block' })
      at.y = y + 1
      dirt--
      return { ok: true }
    }
  }
  const out = await climbOut({ ports, force: true, sleep: async () => {} })
  assert.equal(out.ok, true)
  assert.equal(at.y, -49)
  assert.equal(out.steps, 2)
})
