'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { uses, needsSpare, bestFirst } = require('../src/modes/stronghold/bow-reserve')
const bow = slot => ({ name: 'minecraft:bow', slot, known: true, count: 1, stackId: slot + 1 })
function raw (slot, damage) {
  return { has_stack_id: true, stack_id: slot + 1, count: 1, network_id: 123, metadata: 0,
    extra: { has_nbt: true, nbt: { nbt: { type: 'compound', value: { Damage: { type: 'int', value: damage } } } } } }
}
const runtime = { raw: () => ({ version: '1.26.70' }), dragonItems: {
  name: id => id === 123 ? 'minecraft:bow' : null, rawItem: slot => raw(slot, 359)
} }

test('Nether supply storage ranks the actual received bow stacks when the item list omits wear', () => {
  const { stashableStacks } = require('../src/modes/dragon-pack-stash')
  const durability = [20, 163, 100]
  const inventory = { known: true, items: durability.map((_, i) => bow(i)) }
  const ctx = { memory: { stage: 'nether' }, shared: {}, runtime: {
    ...runtime, dragonItems: { ...runtime.dragonItems, rawItem: slot => raw(slot, 384 - durability[slot]) }
  } }
  const stored = () => stashableStacks(ctx, inventory).map(item => item.slot).sort()
  assert.deepEqual(stored(), [0, 2])
  inventory.items[1].stackId += 40
  assert.deepEqual(stored(), [0, 1], 'the previous stack in slot 1 no longer proves its durability')
})

test('a single bow with 25 uses left asks for a spare, with room and an exact stack match', () => {
  const ctx = { runtime, shared: {} }
  assert.equal(uses(bow(5), raw(5, 359), runtime), 25)
  assert.equal(needsSpare(ctx, [bow(5)]), true)
  assert.equal(needsSpare(ctx, [bow(5), bow(6)]), false)
  assert.equal(needsSpare(ctx, [{ ...bow(5), stackId: 53 }]), false)
  assert.equal(uses(bow(5), { ...raw(5, 359), extra: {} }, runtime), null)
  assert.equal(needsSpare(ctx, [bow(5), ...Array.from({ length: 33 }, () => ({ count: 1 }))]), false)
})

test('only a stronger received bow with the same current item and stack is selected in the open chest', () => {
  const stacks = [0, 1, 2, 3, 4].map(bow)
  const slots = [raw(0, 369), raw(1, 100), raw(2, 13), raw(5, 0), { ...raw(4, 0), network_id: 124 }]
  const ctx = { runtime, operations: { chest: { rawItem: index => slots[index] } } }
  assert.deepEqual(bestFirst(ctx, stacks).map(i => i.slot), [2, 1])
})

test('bank duplicate bows only after two verified weapons and the full End shooting budget are retained', () => {
  const { surplus } = require('../src/modes/stronghold/refit')
  const inventory = { known: true, items: [0, 1, 2, 3].map(bow) }
  const remaining = [25, 90, 47, 41]
  const ctx = { shared: {}, runtime: { ...runtime, dragonItems: { ...runtime.dragonItems, rawItem: slot => raw(slot, 384 - remaining[slot]) } } }
  const spare = () => surplus(ctx, inventory).map(item => item.slot).sort()
  assert.deepEqual(spare(), [0, 3])
  remaining[1] = 70
  assert.deepEqual(spare(), [0])
  remaining[1] = 40
  assert.deepEqual(spare(), [])
  remaining[1] = 90
  inventory.items[2].stackId++
  assert.deepEqual(spare(), [0])
  ctx.shared.inventoryUncertain = true
  assert.deepEqual(spare(), [])
})

test('a local replacement bow takes priority on the outpost supply walk and only a received item ends the pickup', async () => {
  const { localBow } = require('../src/modes/stronghold/local-bow')
  function scene () {
    let at = { x: 0.5, y: 60, z: 0.5 }
    const item = { kind: 'item', name: 'minecraft:bow', count: 1, runtimeId: 'a', position: { x: 4.5, y: 60.1, z: 0.5 } }
    const raw = { phase: 'spawned', health: 20, dimension: 'overworld', profile: 'p', realm: { id: 'r' },
      connectionId: 's', startedAt: 'start', runtimeEntityId: '1', lifecycle: { deathId: 1 } }
    const ctx = { shared: {}, getFeet: () => at, cancelled: () => false,
      runtime: { raw: () => raw, mineState: () => raw, hostiles: () => [], host: () => ({ entities: { snapshot: () => [item] } }) },
      hands: { feet: () => at, fill: () => 8, block: (x, y, z) => ({ name: y < 60 ? 'minecraft:stone' : 'minecraft:air',
        known: true, boundingBox: y < 60 ? 'block' : 'empty', extra: [] }), walk: async p => { at = p; return true } } }
    return ctx
  }
  const ctx = scene()
  const s = { kitReady: true, departed: true, spawnAt: 2, bed: {}, outpostChest: {}, portal: { x: 0, y: 8, z: 0 },
    stair: { entered: true, top: 60, x: 0, z: 0, turn: 1, phase: 0 } }
  const bag = { known: true, items: [bow(1)] }
  assert.match(await localBow(ctx, s, bag), /弓/)
  assert.ok(ctx.getFeet().x > 3)
  assert.equal(s.reserve, undefined)
  assert.equal(bag.items.length, 1)
  bag.items.push(bow(2))
  await localBow(ctx, s, bag)
  assert.ok(ctx.getFeet().x < 2)
  assert.equal(s.reserve, undefined)
})

test('an outpost stores the worn bow first regardless of slot order and keeps the better received stack', () => {
  const { reserveFirst } = require('../src/modes/stronghold/bow-reserve')
  const ctx = { runtime: { ...runtime, dragonItems: { ...runtime.dragonItems, rawItem: i => raw(i, i === 5 ? 362 : 31) } } }
  const rows = [bow(1), bow(5)]
  assert.deepEqual(reserveFirst(ctx, rows).map(i => i.slot), [5, 1])
  assert.deepEqual(rows.map(i => i.slot), [1, 5])
  assert.deepEqual(reserveFirst(ctx, rows.slice().reverse()).map(i => i.slot), [5, 1])
})

test('a new bow drop interrupts only the active outpost bow run and does not require a reload', async () => {
  const { bowStop } = require('../src/modes/stronghold/local-bow')
  const { expeditionTrip } = require('../src/modes/dragon-trip')
  const items = [bow(4)]
  let dropped = [], at = { x: 4, y: 60, z: 0 }
  const raw = { phase: 'spawned', health: 20, dimension: 'overworld', profile: 'p', realm: { id: 'r' },
    connectionId: 's', startedAt: 'start', runtimeEntityId: '1', lifecycle: { deathId: 1 } }
  const s = { kitReady: true, departed: true, spawnAt: 1, bed: {}, outpostChest: {}, portal: { x: 0, y: 10, z: 0 },
    stair: { entered: true, x: 4, z: 0, top: 60 } }
  const ctx = { memory: { stage: 'stronghold', stronghold: s }, shared: { mineFetch: { name: 'bow', target: 2 } },
    getFeet: () => at, cancelled: () => false, runtime: { raw: () => raw, mineState: () => raw,
      inventory: () => ({ known: true, items }), host: () => ({ entities: { snapshot: () => dropped } }) } }
  let running = false, turns = 0
  const out = await expeditionTrip({ start: async () => { running = true }, status: () => ({ busy: running }),
    cancel: async () => { running = false }, until: bowStop(ctx),
    sleep: async () => {
      dropped = [{ kind: 'item', runtimeId: '1', name: 'minecraft:bow', count: 1, position: { x: 6, y: 60, z: 4 } }]
      if (++turns > 1) running = false
    } })
  assert.equal(out.ended, 'found')
  assert.equal(turns, 1)
  assert.equal(items.length, 1)
  assert.equal(s.reserve, undefined)
  at = { x: 201, y: 60, z: 0 }
  dropped[0].position = { ...at }
  assert.equal(bowStop(ctx)(), false, 'a distant journey cannot be redirected to a local stair')
  at = { x: 4, y: 60, z: 0 }
  dropped[0].position = { ...at }
  const next = bowStop(ctx)
  raw.lifecycle.deathId++
  assert.equal(next(), false)
  const old = () => false
  ctx.shared.mineFetch.name = 'food'
  assert.equal(bowStop(ctx, old), old)
})
