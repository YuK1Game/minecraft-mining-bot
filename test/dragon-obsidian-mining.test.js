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
