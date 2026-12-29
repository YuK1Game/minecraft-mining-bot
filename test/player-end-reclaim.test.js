'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { recoverDragon } = require('../src/modes/dragon-recovery')
const { runDragonEndStep } = require('../src/modes/dragon-end')
const { arrivalLoss, rememberLoss, retrieve } = require('../src/modes/dragon-end-reclaim')

function outpost () {
  const portal = { x: 0, y: 8, z: 0 }, bed = { x: 5, y: 6, z: 2 }
  const record = { stage: 'end', stronghold: { prepared: true, portal, bed, spawnAt: 1, outpostChest: { x: 4, y: 6, z: 2 } }, end: {},
    recovery: { fromStage: 'end', dimension: 'end', at: Date.now(), observedEmpty: true, lootChecked: true,
      deathInventory: { known: true, valuedCount: 4 }, position: { x: 94, y: 51, z: 0 },
      gather: { name: 'iron_helmet', count: 1 }, repeated: true } }
  const state = { dimension: 'overworld', health: 20, inventory: { known: true, items: [] } }
  const ctx = { runtime: { raw: () => state }, shared: {}, cancelled: () => false, getFeet: () => bed,
    getBlock: (x, y, z) => ({ known: true, name: y === 8 && Math.abs(x) <= 1 && Math.abs(z) <= 1
      ? 'minecraft:end_portal' : x === 5 && y === 6 ? 'minecraft:bed' : 'minecraft:air' }) }
  return { record, state, ctx }
}

test('an exhausted outpost can send an empty survivor to a fresh arrival loss without claiming inventory', async () => {
  const { record, state, ctx } = outpost()
  await recoverDragon(ctx, record)
  assert.deepEqual(record.end.reclaim.position, { x: 94, y: 51, z: 0 })
  assert.equal(record.recovery, null)
  assert.deepEqual(state.inventory.items, [])
})

test('a remote, stale, ambiguous or incomplete loss never bypasses ordinary rearming', () => {
  for (const change of [
    f => { f.record.recovery.at -= 300001 },
    f => { f.record.recovery.position.y = -30 },
    f => { f.state.inventory.known = false },
    f => { f.state.inventory.uncertain = true },
    f => { f.record.recovery.gather = null },
    f => { f.record.recovery.deathInventory.valuedCount = 0 },
    f => { f.record.stronghold.spawnAt = null },
    f => { f.ctx.getBlock = () => ({ known: false }) },
    f => { f.ctx.getFeet = () => ({ x: 29, y: 7, z: 18 }) },
    f => { f.state.inventory.items = [{ name: 'minecraft:diamond_pickaxe', count: 1 }] }
  ]) {
    const f = outpost()
    change(f)
    assert.equal(arrivalLoss(f.ctx, f.record, f.state), false)
    assert.ok(f.record.recovery)
    assert.equal(f.record.end.reclaim, undefined)
  }
})

test('an optional spare behind breath does not keep an equipped sword fighter away from the dragon', async () => {
  const at = { x: 15, y: 50, z: 3 }
  const f = island(at)
  f.raw.inventory.items = ['diamond_sword', 'diamond_pickaxe', 'bow'].map(name => ({ name: 'minecraft:' + name, count: 1 }))
  f.ctx.runtime.armor = () => ({ known: true, worn: ['helmet', 'chestplate', 'leggings', 'boots'].map(p => ({ name: 'minecraft:diamond_' + p })) })
  const record = { reclaim: { at: Date.now(), position: at } }
  assert.equal(await retrieve(f.ctx, record, [drop('bow', 12, 3, 'b')], () => true), null)
  assert.equal(f.moves.length, 0)
  const ammo = await retrieve(f.ctx, record, [drop('arrow', 12, 3, 'a')], () => false)
  assert.equal(ammo.phase, 'working')
  assert.equal(f.moves.length, 1)
})

test('a cloud over a narrow arrival tunnel yields to supported ground beyond it', async () => {
  const fire = { alive: true, positionKnown: true, kind: 'entity', dimension: 'end', entityType: 'minecraft:area_effect_cloud',
    position: { x: 60.5, y: 53, z: 0.5 } }
  const f = island({ x: 62.5, y: 50, z: 0.5 }, [fire])
  f.ctx.getBlock = (x, y, z) => ({ known: true, name: z === 0 && y >= 50 && y < 52 ? 'minecraft:air' : 'minecraft:end_stone' })
  await runDragonEndStep(f.ctx, {})
  assert.equal(f.moves.length, 1)
  assert.ok(f.moves[0].point.x < fire.position.x)
  assert.deepEqual(f.moves[0].options, { sprint: true, throughDamage: true })
})

test('an empty survivor follows a recent loss across the island until a still-unseen drop enters view', async () => {
  const f = island({ x: 49.5, y: 50, z: 0.5 })
  const record = { reclaim: { position: { x: 4, y: 50, z: -55 }, at: Date.now() } }
  await retrieve(f.ctx, record, [], () => false)
  assert.equal(f.moves.length, 1)
  assert.ok(f.moves[0].point.z < -1)
  assert.ok(record.reclaim)
  assert.deepEqual(f.raw.inventory.items, [])
  record.reclaim.at -= 310000
  await retrieve(f.ctx, record, [], () => false)
  assert.equal(f.moves.length, 1)
})

function drop (name, x, z, id) {
  return { kind: 'item', dimension: 'end', positionKnown: true, alive: true, name: 'minecraft:' + name, count: 1,
    uniqueId: id, position: { x, y: 50, z } }
}

function island (feet, actors = []) {
  const raw = { dimension: 'end', health: 20, inventory: { known: true, items: [] } }
  const moves = []
  const ctx = { runtime: { raw: () => raw, host: () => ({ entities: { snapshot: () => actors } }), inventory: () => raw.inventory },
    getFeet: () => feet, getBlock: (x, y, z) => ({ known: true, name: y === 49 ? 'minecraft:end_stone' : 'minecraft:air' }),
    operations: { food: { snapshot: () => ({ hunger: 20 }), preview: () => ({ ready: false }) } },
    hands: { walk: (point, options) => { moves.push({ point, options }); return true } } }
  return { raw, ctx, moves }
}

test('the End arrival follows actual gear on solid ground while a dragon is sweeping the tunnel', async () => {
  const record = { reclaim: { at: Date.now(), position: { x: 93, y: 51, z: 0 } } }
  const f = island({ x: 100.5, y: 50, z: 0.5 }, [drop('diamond_pickaxe', 94, 0, 'p')])
  f.raw.health = 10
  await runDragonEndStep(f.ctx, record)
  assert.ok(f.moves[0].point.x < 100)
  assert.ok(f.moves[0].options.throughDamage)
  assert.ok(record.reclaim)
  assert.deepEqual(f.raw.inventory.items, [])
})

test('an extra loss in the entrance tunnel keeps the first gear cluster until a full recovery is observed', async () => {
  const { record, ctx, state } = outpost()
  const previous = { ...record.recovery, at: Date.now() - 70000, position: { x: 30, y: 50, z: 22 }, repeated: false }
  rememberLoss(record, previous)
  assert.ok(arrivalLoss(ctx, record, state))
  const drops = ['diamond_chestplate', 'diamond_sword', 'bow'].map((name, i) => drop(name, 21 + i, 15, 'd' + i))
  const f = island({ x: 31.5, y: 50, z: 15.5 })
  await retrieve(f.ctx, record.end, drops, () => false, null)
  assert.ok(f.moves[0].point.x < 31)
  assert.deepEqual(f.raw.inventory.items, [])
  f.raw.inventory.items = ['bow', 'diamond_sword', 'diamond_pickaxe', 'arrow', 'cooked_beef'].map(name => ({ name: 'minecraft:' + name, count: 1 }))
  f.ctx.runtime.armor = () => ({ known: true, worn: ['helmet', 'chestplate', 'leggings', 'boots'].map(p => ({ name: 'minecraft:diamond_' + p })) })
  await retrieve(f.ctx, record.end, drops, () => false, null)
  assert.equal(record.end.reclaim, undefined)
  assert.equal(f.moves.length, 1)
})

test('a second empty loss can retry a recently observed kit but never an expired or future hint', () => {
  for (const age of [20000, 181000, -60000, null]) {
    const { record, ctx, state } = outpost()
    const now = Date.now()
    record.recovery.deathInventory.valuedCount = 0
    record.end.reclaim = { at: now - 301000, position: { x: 2, y: 62, z: 6 }, gear: { x: 1, y: 62, z: 6 },
      seenAt: age === null ? undefined : now - age }
    assert.equal(arrivalLoss(ctx, record, state), age === 20000, String(age))
    assert.equal(record.recovery === null, age === 20000)
  }
})

test('recovery can clear a received dry dirt obstruction without touching a tower, a gap or protected blocks', async () => {
  for (const type of ['dirt', 'obsidian', 'end_stone', 'protected', 'gap', 'wet', 'hazard', 'unknown', 'unknown side']) {
    const at = { x: 0.5, y: 50, z: 0.5 }
    const f = island(at), attempts = []
    const goal = drop('diamond_sword', 3.5, 0.5, 's')
    const record = { reclaim: { position: goal.position, at: Date.now() } }
    let mined = false
    const get = (x, y, z) => {
      const obstacle = !mined && x === 1 && y === 50
      if (Math.abs(z) === 1 && x === 1 && y === 50 && type !== 'unknown side') {
        return { known: true, name: 'minecraft:obsidian', boundingBox: 'block', extra: [] }
      }
      if (z !== 0 || x < 0 || x > 4 || y < 49 || y > 52 || (obstacle && type === 'unknown')) return { known: false }
      const name = y === 49 ? x === 1 && type === 'gap' ? 'air' : 'end_stone'
        : y === 52 ? 'obsidian' : obstacle ? ['obsidian', 'end_stone'].includes(type) ? type : 'dirt' : 'air'
      return { known: true, name: 'minecraft:' + name, boundingBox: name === 'air' ? 'empty' : 'block',
        protected: obstacle && type === 'protected', extra: obstacle && type === 'wet' ? [{ name: 'minecraft:water' }] : [] }
    }
    f.ctx.getBlock = get
    f.ctx.hands = { block: get, feet: () => at, canMine: () => true, mine: q => {
      attempts.push([q.x, q.y, q.z])
      mined = true
      return true
    }, walk: p => { Object.assign(at, p); return true },
    freeBody: () => assert.fail('ordinary tree clearance is not part of an End pickup'),
    footing: () => assert.fail('no independent movement outside the approved route') }
    await retrieve(f.ctx, record, [goal], p => type === 'hazard' && Math.floor(p.x) === 1)
    assert.deepEqual(attempts, type === 'dirt' ? [[1, 50, 0]] : [], type)
    assert.equal(at.x > 1, type === 'dirt', type)
    assert.ok(record.reclaim)
    assert.deepEqual(f.raw.inventory.items, [])
  }
})

test('a nearby player, breath over the drops or a gap without received support prevents a pickup walk', async () => {
  const position = { x: 20, y: 50, z: -12 }
  for (const reason of ['other player', 'breath', 'unreceived']) {
    const f = island({ x: 25, y: 50, z: -10 })
    const actors = [drop('diamond_sword', 20, -12, 's')]
    if (reason === 'other player') actors.push({ kind: 'player', position })
    if (reason === 'unreceived') f.ctx.getBlock = () => ({ known: false })
    const record = { reclaim: { position, at: Date.now() } }
    await retrieve(f.ctx, record, actors, () => reason === 'breath', null)
    assert.equal(f.moves.length, 0, reason)
  }
})
