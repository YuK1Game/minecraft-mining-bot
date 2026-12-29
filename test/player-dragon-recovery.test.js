'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { recoverDragon } = require('../src/modes/dragon-recovery')

function setup (dimension = 'overworld') {
  const position = { x: 0.5, y: 66.62, z: 0.5 }
  const raw = { dimension, position, health: 20, inventory: { known: true, items: [] } }
  const pos = { x: 1, y: 65, z: 0 }, calls = [], actors = []
  const record = { stage: 'end', early: { reserveReady: true }, stronghold: { outpostChest: pos }, recovery: { dimension: 'end', position: { ...position }, at: Date.now(), repeated: false } }
  const ctx = {
    runtime: { raw: () => raw, host: () => ({ entities: { snapshot: () => actors } }) },
    getBlock: (x, y, z) => Math.abs(x) > 4 || Math.abs(z) > 4 ? { known: false } : { known: true, name: y < 65 ? 'minecraft:end_stone' : 'minecraft:air', boundingBox: y < 65 ? 'block' : 'empty' },
    getFeet: () => ({ ...position, y: 65 }), hands: { walk: async p => calls.push(['walk', p]) },
    supplies: { reserve: async (p, options) => { calls.push(['reserve', options]); return { done: true } } },
    shared: {}, cancelled: () => false
  }
  return { ctx, record, raw, calls, actors }
}

test('after losing a surface kit, the next departure rechecks equipment and eyes without forgetting the seed destination', async () => {
  for (const issue of ['lost', 'unconfirmed', 'portal', 'kept']) {
    const { ctx, record, raw } = setup()
    const guess = { x: 1350, z: -4100 }
    record.stage = 'stronghold'
    record.stronghold = { departed: true, kitReady: true, seedGuess: guess, seedLeft: 150, seedProgressLeft: 174 }
    Object.assign(record.recovery, { fromStage: 'stronghold', dimension: 'overworld', rearm: true, lootChecked: true, observedEmpty: issue !== 'kept' })
    ctx.shared.playerBase = { x: 0, y: 65, z: 0 }
    if (issue === 'unconfirmed') raw.inventory.uncertain = true
    if (issue === 'portal') record.stronghold.portal = { x: 2, y: 20, z: 4 }
    if (issue === 'kept') raw.inventory.items = [{ name: 'minecraft:ender_eye', count: 14 }]
    await recoverDragon(ctx, record)
    assert.equal(record.stronghold.seedGuess, guess)
    assert.equal(!!record.stronghold.departed, issue !== 'lost')
    assert.equal(!!record.stronghold.kitReady, issue !== 'lost')
    if (issue === 'lost') assert.equal(record.stronghold.seedProgressLeft, undefined)
  }
})

test('an auto-equipped shield or armour completes just its own rearm order without mining for a duplicate', async () => {
  for (const name of ['shield', 'iron_chestplate']) {
    const { ctx, record, calls } = setup()
    const gear = { known: true, offhand: { name: 'minecraft:shield', durabilityRemaining: 336 },
      worn: [{ name: 'minecraft:iron_chestplate', durabilityRemaining: 240 }] }
    ctx.runtime.armor = () => gear
    ctx.supplies.acquire = async () => { calls.push('acquire'); return { done: false } }
    Object.assign(record.recovery, { lootChecked: true, rearm: true, gather: { name, count: 1 } })
    gear.known = false
    await recoverDragon(ctx, record)
    assert.ok(record.recovery.gather)
    assert.equal(calls.length, 0)
    gear.known = true
    const before = calls.length
    assert.match((await recoverDragon(ctx, record)).reason, /確認しました/)
    assert.equal(calls.length, before)
    assert.equal(record.recovery.gather, undefined)
    assert.equal(record.recovery.rearm, true)
    record.recovery.gather = { name, count: 1 }
    gear.worn = []
    gear.offhand = { name: 'minecraft:totem_of_undying' }
    await recoverDragon(ctx, record)
    assert.deepEqual(calls, ['acquire'])
    assert.ok(record.recovery.gather)
  }
})

test('rearming before departure can craft the final chestplate from available diamonds and accept its equip receipt', async () => {
  const { ctx, record, raw, calls } = setup()
  Object.assign(record, { stage: 'stronghold', stronghold: {} })
  Object.assign(record.recovery, { dimension: 'overworld', fromStage: 'stronghold', observedEmpty: true,
    lootChecked: true, rearm: true, gather: { name: 'iron_chestplate', count: 1 } })
  ctx.shared.playerHouse = { origin: { x: 0, y: 65, z: 0 } }
  const armor = { known: true, worn: [] }
  ctx.runtime.armor = () => armor
  ctx.runtime.inventory = () => raw.inventory
  ctx.supplies.acquire = async name => { calls.push(name); return { done: false } }
  const gems = { name: 'minecraft:diamond', count: 7 }
  raw.inventory.items.push(gems)
  await recoverDragon(ctx, record)
  gems.count++
  await recoverDragon(ctx, record)
  assert.deepEqual(calls, ['iron_chestplate', 'diamond_chestplate'])
  gems.count = 0
  armor.worn.push({ name: 'minecraft:diamond_chestplate', durabilityRemaining: 400 })
  await recoverDragon(ctx, record)
  assert.equal(record.recovery.gather, undefined)
  assert.equal(calls.length, 2)
})

test('a pre-departure rearm accepts a received diamond sword and spends only available diamonds on its replacement', async () => {
  const { ctx, record, raw, calls } = setup()
  Object.assign(record, { stage: 'stronghold', stronghold: {} })
  Object.assign(record.recovery, { dimension: 'overworld', fromStage: 'stronghold', observedEmpty: true,
    lootChecked: true, rearm: true, gather: { name: 'iron_sword', count: 1 } })
  ctx.shared.playerHouse = { origin: { x: 0, y: 65, z: 0 } }
  ctx.runtime.inventory = () => raw.inventory
  ctx.supplies.acquire = async name => { calls.push(name); return { done: false } }
  raw.inventory.items.push({ name: 'minecraft:diamond', count: 1 })
  ctx.shared.playerChestMemory = { seen: new Map([['1,65,1', [{ name: 'minecraft:diamond', count: 1 }]]]) }
  await recoverDragon(ctx, record)
  assert.deepEqual(calls, ['diamond_sword'])
  assert.equal(record.recovery.gather.name, 'iron_sword')
  raw.inventory.items = [{ name: 'minecraft:diamond_sword', count: 1, durabilityRemaining: 1500 }]
  ctx.shared.inventoryUncertain = true
  await recoverDragon(ctx, record)
  assert.ok(record.recovery.gather)
  ctx.shared.inventoryUncertain = false
  await recoverDragon(ctx, record)
  assert.equal(record.recovery.gather, undefined)
  assert.deepEqual(calls, ['diamond_sword'])
})

function delayedCargo () {
  const f = setup()
  const { ctx, raw, actors, record } = f
  record.stage = 'nether'
  record.early.reserveAt = { x: 1, y: 65, z: 0 }
  ctx.shared.playerBase = record.early.reserveAt
  record.recovery = { fromStage: 'nether', dimension: 'overworld', at: Date.now() - 40000, position: { ...raw.position, x: 2.5 },
    observedEmpty: true, deathInventory: { valuedCount: 5 }, lootChecked: true, rearm: true, gather: { name: 'iron_leggings', count: 1 } }
  raw.inventory.items.push({ name: 'minecraft:iron_sword', count: 1 })
  for (const [name, x] of [['iron_leggings', 1.5], ['ender_pearl', 3.5]]) {
    actors.push({ kind: 'item', alive: true, dimension: 'overworld', uniqueId: String(actors.length + 1), name: 'minecraft:' + name,
      count: name === 'ender_pearl' ? 2 : 1, positionKnown: true, position: { x, y: 65.1, z: 0.5 } })
  }
  ctx.supplies.acquire = async () => ({ done: false, reason: 'refit' })
  return f
}

test('dropped expedition cargo received during refitting is recovered before crafting and needs an inventory receipt', async () => {
  const { ctx, record, raw, calls, actors } = delayedCargo()
  await recoverDragon(ctx, record)
  assert.deepEqual(calls.map(c => c[0]), ['walk'])
  assert.equal(record.lootRecovery.pending.name, 'minecraft:ender_pearl')
  actors.pop()
  assert.match((await recoverDragon(ctx, record)).reason, /反映されるのを待って/)
  raw.inventory.items.push({ name: 'minecraft:ender_pearl', count: 2 })
  assert.match((await recoverDragon(ctx, record)).reason, /持ち物に戻った/)
  assert.equal(record.recovery.gather.name, 'iron_leggings')
})

test('late recovery respects the death site, protection, age and nearby actors', async () => {
  for (const change of [
    f => { f.record.recovery.at -= 300000 },
    f => { f.record.recovery.repeated = true },
    f => { f.record.recovery.cause = 'lava' },
    f => { f.record.recovery.position.x = 19 },
    f => { f.actors.pop() },
    f => { f.actors[1].alive = false },
    f => { f.actors.push({ kind: 'player', alive: true, dimension: 'overworld', positionKnown: true, position: f.raw.position }) },
    f => { f.actors.push({ kind: 'mob', hostile: true, dimension: 'overworld', positionKnown: false }) }
  ]) {
    const f = delayedCargo()
    change(f)
    const result = await recoverDragon(f.ctx, f.record)
    assert.equal(result.reason, 'refit', String(change))
    assert.equal(f.calls.length, 0)
    assert.ok(!f.record.lootRecovery)
  }
})

test('a missing tool from a recent death is taken only on a safe local pass and only a receipt counts', async () => {
  const { passTools } = require('../src/modes/dragon-recovery')
  for (const variant of ['normal', 'no receipt', 'stale', 'unsafe', 'far', 'player']) {
    const { ctx, record, raw, calls, actors } = setup()
    const now = Date.now()
    record.stage = 'nether'
    record.lastDeath = { at: now - (variant === 'stale' ? 300000 : 45000), stage: 'nether', dimension: 'overworld',
      position: { x: variant === 'far' ? 50 : 3, y: 66, z: 0 } }
    ctx.shared.expeditionStarterOnly = true
    ctx.runtime.inventory = () => raw.inventory
    ctx.operations = { perception: { entities: () => actors } }
    ctx.sleep = async () => {}
    for (const name of ['flint_and_steel', 'torch']) actors.push({ kind: 'item', alive: true, positionKnown: true, dimension: 'overworld',
      position: { x: 3.5, y: 65.1, z: 0.5 }, name: 'minecraft:' + name, count: 1 })
    if (variant === 'unsafe' || variant === 'player') actors.push({ kind: variant === 'player' ? 'player' : 'mob',
      dimension: 'overworld', position: raw.position, hostile: variant === 'unsafe', positionKnown: true })
    ctx.hands.walk = async p => {
      calls.push(p)
      if (variant === 'normal') raw.inventory.items.push({ name: 'minecraft:flint_and_steel', count: 1 })
      return true
    }
    const out = await passTools(ctx, record, now)
    assert.equal(calls.length, ['normal', 'no receipt'].includes(variant) ? 1 : 0, variant)
    assert.equal(!!out, variant === 'normal', variant)
  }
})

test('a surface leg never targets an installed iron level in an overworld refit for the Nether', async () => {
  const { ctx, record, calls } = setup()
  const site = { dimension: 'overworld', at: Date.now(), position: { x: 36, y: 22, z: 0 } }
  Object.assign(record, { stage: 'nether', lastDeath: { ...site }, recovery: { ...site, repeated: false } })
  record.early.reserveAt = { x: 1, y: 65, z: 0 }
  ctx.shared.playerHouse = { origin: { x: 0, y: 64, z: 0 } }
  record.early.mine = { branch: { plan: { layers: [{ id: 'upper', y: 21 }], shaft: { ladder: { x: 36, z: 0 } } },
    shaft: { landings: { upper: true } } } }
  ctx.travelTo = async () => calls.push(['surface'])
  await recoverDragon(ctx, record)
  assert.deepEqual(calls.map(c => c[0]), ['reserve'])
  assert.equal(record.lootRecovery, null)
  assert.deepEqual(record.lastDeath.mineDrops, { misses: [] })
})

test('a Nether drop remains eligible along the existing tunnel without dispatching an overworld trip', async () => {
  const { ctx, record, raw, actors, calls } = setup('nether')
  const site = { ...raw.position }
  record.recovery = null
  record.stage = 'nether'
  record.nether = { roundTrip: true, fortress: { x: 5, y: 64, z: 1 } }
  record.lootRecovery = { dimension: 'nether', at: Date.now() - 60000, position: site }
  raw.inventory.items = [{ name: 'minecraft:iron_sword', count: 1 }]
  ctx.travelTo = async () => { calls.push(['trip']); throw Error('overworld only') }
  raw.position.z = site.z + 130
  assert.equal((await recoverDragon(ctx, record)).done, true)
  assert.deepEqual(calls, [])
  assert.ok(record.lootRecovery)
  raw.position.z = site.z
  actors.push({ dimension: 'nether', hostile: true, positionKnown: true, alive: true, entityType: 'minecraft:blaze', position: { ...site, z: 5 } })
  actors.push({ dimension: 'nether', kind: 'item', alive: true, positionKnown: true, name: 'minecraft:diamond_sword', uniqueId: 9, count: 1, position: { x: 1.5, y: 65, z: 0.5 } })
  assert.equal((await recoverDragon(ctx, record)).done, true)
  assert.equal(calls.length, 0, 'the fight must finish first')
  assert.ok(record.lootRecovery)
  actors.shift()
  const collect = await recoverDragon(ctx, record)
  assert.match(collect.reason, /回収/)
  assert.equal(calls[0][0], 'walk')
  assert.match((await recoverDragon(ctx, record)).reason, /反映/)
  raw.inventory.items.push({ name: 'minecraft:diamond_sword', count: 1 })
  assert.match((await recoverDragon(ctx, record)).reason, /持ち物に戻った/)
})

test('coordinates in another dimension neither age nor invalidate a Nether drop', async () => {
  const { ctx, record, raw } = setup('overworld')
  const now = Date.now()
  record.recovery = null
  record.stage = 'nether'
  record.lootRecovery = { dimension: 'nether', position: { ...raw.position }, at: now - 480000, aged: 30000, agedAt: now - 410000 }
  ctx.getBlock = () => ({ known: true, name: 'minecraft:lava' })
  assert.equal((await recoverDragon(ctx, record)).done, true)
  assert.equal(record.lootRecovery?.aged, 30000)
})

test('only an eligible death keeps a ladder pickup option after surface recovery gives up the vertical gap', async () => {
  for (const [repeated, cause, allowed] of [[false, 'slime', true], [false, 'lava', false], [true, 'slime', false]]) {
    const { ctx, record } = setup()
    const site = { dimension: 'overworld', at: Date.now(), position: { x: 0, y: 18, z: 0 } }
    Object.assign(record, { stage: 'early', lastDeath: { ...site }, recovery: { ...site, repeated, cause } })
    await recoverDragon(ctx, record)
    assert.equal(!!record.lastDeath.mineDrops, allowed)
  }
})

test('a deep loss beyond the house starts rearming before any empty-handed surface trip', async () => {
  const { ctx, record, calls } = setup()
  const site = { dimension: 'overworld', at: Date.now(), position: { x: 22, y: -36, z: -98 } }
  Object.assign(record, { stage: 'early', lastDeath: { ...site }, recovery: { ...site, repeated: false } })
  record.early.reserveAt = { x: 1, y: 65, z: 0 }
  ctx.shared.playerHouse = { origin: { x: 0, y: 64, z: 0 } }
  ctx.travelTo = async () => { calls.push(['travel']) }
  await recoverDragon(ctx, record)
  assert.deepEqual(calls.map(row => row[0]), ['reserve'])
  assert.ok(record.lastDeath.mineDrops)
})

test('taking one reserve tool must not be mistaken for retaining the whole pre-death inventory', async () => {
  const { ctx, record, raw } = setup()
  const site = { dimension: 'overworld', at: Date.now(), position: { x: 5, y: -37, z: 0 } }
  Object.assign(record, { stage: 'early', lastDeath: { ...site }, recovery: { ...site, deathInventory: { valuedCount: 6 } } })
  record.early.reserveAt = { x: 1, y: 65, z: 0 }
  ctx.shared.playerHouse = { origin: { x: 0, y: 64, z: 0 } }
  const received = []
  ctx.supplies.reserve = async () => {
    const name = received.length ? 'iron_sword' : 'iron_pickaxe'
    raw.inventory.items.push({ name: 'minecraft:' + name, count: 1 })
    received.push(name)
    return { done: received.length === 2 }
  }
  await recoverDragon(ctx, record)
  assert.ok(record.recovery)
  await recoverDragon(ctx, record)
  assert.deepEqual(received, ['iron_pickaxe', 'iron_sword'])
  assert.equal(record.early.reserveReady, false)
  assert.equal(record.recovery, null)
})

test('a bare starter prefers a nearby dropped kit to a distant wooden tool and never claims another player’s drops', () => {
  const { ctx, record, actors, raw } = setup()
  record.stage = 'early'
  record.early.waterguard = { origin: { x: -8, y: 65, z: -8 }, starter: { ready: false } }
  record.lastDeath = { at: Date.now(), dimension: 'overworld' }
  ctx.shared.expeditionStarterOnly = true
  for (const name of ['stone_pickaxe', 'stone_sword', 'white_wool']) actors.push({ kind: 'item', alive: true, dimension: 'overworld', name: 'minecraft:' + name, count: 1, positionKnown: true, position: { x: 3, y: 65, z: 0 } })
  const kit = () => require('../src/modes/dragon-recovery').starterKit(ctx.shared, record, ctx.runtime, ctx.getFeet())
  assert.equal(kit(), 'stone_sword')
  raw.inventory.items.push({ name: 'minecraft:stone_sword', count: 1 })
  assert.equal(kit(), 'stone_pickaxe')
  actors.push({ kind: 'player', alive: true, position: raw.position, dimension: 'overworld' })
  assert.equal(kit(), null)
})

test('withdraw at respawn outpost, never walk to same XYZ in the wrong world; skip last reserve on repeated death', async () => {
  const { ctx, record, calls } = setup()
  await recoverDragon(ctx, record)
  assert.equal(calls[0][0], 'reserve')
  assert.equal(calls[0][1].kit, 'end')
  assert.equal(record.recovery, null)
  assert.equal(record.lootRecovery.dimension, 'end')
  assert.equal((await recoverDragon(ctx, record)).done, true)
  assert.equal(calls.length, 1)
  record.recovery = { repeated: true, dimension: 'end', at: Date.now() }
  await recoverDragon(ctx, record)
  assert.equal(calls.at(-1)[1].keepReserve, true)
})

test('a received drop in walking reach ends long travel even when the last correction is still far behind', async () => {
  const { ctx, record, actors, calls } = setup()
  record.recovery = null
  record.lootRecovery = { dimension: 'overworld', at: Date.now(), position: { x: 31.5, y: 66.62, z: 0.5 } }
  const sword = { dimension: 'overworld', kind: 'item', alive: true, positionKnown: true, name: 'minecraft:wooden_sword', uniqueId: 1, count: 1, position: { x: 31.5, y: 65.125, z: 0.5 } }
  const terrain = ctx.getBlock
  ctx.getBlock = (x, y, z) => terrain(x - 30, y, z)
  ctx.travelTo = async (input, { until }) => {
    calls.push(['trip'])
    ctx.getFeet = () => ({ x: 29.5, y: 65, z: 0.5 })
    assert.equal(until(), false)
    actors.push(sword)
    assert.equal(until(), true)
  }
  assert.equal((await recoverDragon(ctx, record)).done, false)
  await recoverDragon(ctx, record)
  assert.deepEqual(calls.map(c => c[0]), ['trip', 'walk'])
  assert.equal(record.lootRecovery.pending.name, sword.name)
  assert.equal(record.lootRecovery.pending.before, 0)
})

test('inventory receipts preserve the walk budget for scattered tools, while misses still stop at three', async () => {
  for (const receipts of [false, true]) {
    const { ctx, record, raw, actors, calls } = setup()
    record.stage = 'nether'
    record.recovery = null
    record.lootRecovery = { dimension: 'overworld', position: { ...raw.position }, at: Date.now() }
    const names = ['iron_sword', 'ender_pearl', 'iron_leggings', 'flint_and_steel', 'stone_pickaxe', 'torch',
      'white_wool', 'iron_ingot', 'stick', 'netherrack']
    for (const [i, name] of names.entries()) actors.push({ kind: 'item', dimension: 'overworld', alive: true, positionKnown: true,
      uniqueId: 10 + i, name: 'minecraft:' + name, count: 1, position: { x: 0.5 + i % 4, y: 65.125, z: 0.5 + Math.floor(i / 4) } })
    const picked = new Set()
    for (let i = 0; i < 10; i++) {
      await recoverDragon(ctx, record)
      if (!record.lootRecovery) break
      const pending = record.lootRecovery.pending
      assert.ok(pending && !picked.has(pending.name))
      picked.add(pending.name)
      if (receipts) {
        raw.inventory.items.push({ name: pending.name, count: 1 })
        await recoverDragon(ctx, record)
      } else pending.at -= 2000
    }
    assert.equal(record.lootRecovery, null)
    assert.equal(calls.length, receipts ? 8 : 3)
    if (receipts) for (const name of names.slice(0, 5)) assert.ok(picked.has('minecraft:' + name), name)
  }
})

test('a bare recovery walks onto the sword before nearby litter, then the pickaxe and bed wool', async () => {
  const { ctx, record, raw, actors, calls } = setup('overworld')
  record.stage = 'early'
  record.recovery = null
  record.lootRecovery = { dimension: 'overworld', position: { ...raw.position }, at: Date.now() }
  for (const [i, name] of ['leaf_litter', 'dirt', 'white_wool', 'stone_pickaxe', 'stone_sword'].entries()) {
    actors.push({ dimension: 'overworld', kind: 'item', alive: true, positionKnown: true, name: 'minecraft:' + name, uniqueId: i, count: 1,
      position: { x: i + 0.5, y: 65.125, z: 0.5 } })
  }
  for (const name of ['stone_sword', 'stone_pickaxe', 'white_wool']) {
    await recoverDragon(ctx, record)
    assert.equal(record.lootRecovery.pending.name, 'minecraft:' + name)
    const drop = actors.find(a => a.name === record.lootRecovery.pending.name)
    assert.equal(calls.at(-1)[1].x, drop.position.x)
    raw.inventory.items.push({ name: drop.name, count: 1 })
    assert.match((await recoverDragon(ctx, record)).reason, /確認しました/)
  }
})

test('near a safe death drop, normal pickup requires an actual inventory increase; skip hazardous ground and nearby enemies', async () => {
  const { ctx, record, calls, raw, actors } = setup('end')
  const drop = { kind: 'item', dimension: 'end', name: 'minecraft:diamond_sword', count: 1, uniqueId: '12', alive: true, positionKnown: true, position: { x: 2.2, y: 65, z: 0.5 } }
  actors.push(drop)
  await recoverDragon(ctx, record)
  assert.equal(calls[0][0], 'walk')
  assert.equal(record.lootRecovery.pending.before, 0)
  actors.pop()
  assert.match((await recoverDragon(ctx, record)).reason, /待っています/)
  raw.inventory.items.push({ name: drop.name, count: 1 })
  assert.match((await recoverDragon(ctx, record)).reason, /確認しました/)
  assert.equal(calls.length, 1)
  record.lootRecovery = { dimension: 'end', position: raw.position, at: Date.now() }
  actors.push(drop, { dimension: 'end', hostile: true, alive: true, positionKnown: true, position: raw.position })
  await recoverDragon(ctx, record)
  assert.equal(record.lootRecovery, null)
  assert.equal(calls.length, 1)
  actors.pop()
  record.lootRecovery = { dimension: 'end', position: raw.position, at: Date.now(), cause: 'death.attack.outOfWorld' }
  await recoverDragon(ctx, record)
  assert.equal(calls.length, 1)
})

// Live 2026-11-30 17:01-17:05 JST: 17.7 m from the drops the long trip "arrived" where the Bot stood, 30 times a
// minute, and the drops were gone after five minutes.
test('inside the long trip\'s arrival distance the last metres to the death site are walked, not travelled', async () => {
  const { ctx, record, raw, calls } = setup('overworld')
  record.recovery = null
  record.lootRecovery = { position: { x: 15.5, y: 66.62, z: 9.5 }, dimension: 'overworld', at: Date.now(), cause: 'mob' }
  let trips = 0
  ctx.travelTo = async () => { trips++ }
  ctx.hands.walk = async p => { calls.push(['walk', p]); raw.position.x = p.x; raw.position.z = p.z; return true }
  const out = await recoverDragon(ctx, record)
  assert.equal(trips, 0, '17.5 m away: the trip would arrive at once')
  assert.deepEqual(calls[0], ['walk', { x: 15.5, y: 65, z: 9.5 }])
  assert.match(out.reason, /落とし物を拾いに/)
})

// Live 2026-12-01 18:40:18-18:40:24 JST: respawned at the bed 19 m from the drops, three looks two seconds apart used
// the three tries from indoors, and a full set of iron armour was left to vanish.
test('a death site that cannot be closed in on is given up after three tries, twenty seconds apart; the way begins by leaving the home', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e12 })
  const { ctx, record } = setup('overworld')
  record.recovery = null
  record.lootRecovery = { position: { x: 15.5, y: 66.62, z: 9.5 }, dimension: 'overworld', at: Date.now(), cause: 'mob' }
  ctx.travelTo = async () => {}
  const order = []
  ctx.leaveHome = async () => { order.push('leave'); return true }
  ctx.hands.walk = async () => { order.push('walk'); return false }
  for (let look = 0; look < 5; look++) { assert.equal((await recoverDragon(ctx, record)).done, false, `look ${look}`); t.mock.timers.tick(2000) }
  assert.equal(record.lootRecovery.closeMisses, 1, 'five looks in ten seconds are one try')
  assert.deepEqual(order.slice(0, 2), ['leave', 'walk'])
  t.mock.timers.tick(20000)
  assert.equal((await recoverDragon(ctx, record)).done, false)
  t.mock.timers.tick(20000)
  assert.equal((await recoverDragon(ctx, record)).done, true)
  assert.equal(record.lootRecovery, null)
})

test('while the home cannot be left the walk to the death site is not tried from indoors', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e12 })
  const { ctx, record } = setup('overworld')
  record.recovery = null
  record.lootRecovery = { position: { x: 15.5, y: 66.62, z: 9.5 }, dimension: 'overworld', at: Date.now(), cause: 'mob' }
  ctx.travelTo = async () => {}
  let walks = 0
  ctx.leaveHome = async () => false
  ctx.hands.walk = async () => { walks++; return true }
  assert.equal((await recoverDragon(ctx, record)).done, false)
  assert.equal(walks, 0)
})

// Owner 2026-12-01 18:52 JST: 「基本的にいるでしょ」「手ぶらなら拾いに行っていいよ」. The witch that killed the Bot stood 5 m
// from its iron armour; with an enemy within 12 m the site was given up.
test('empty-handed, the drops are gone for with an enemy by them and at low health; with metal carried the site is given up as before', async () => {
  for (const carried of [[], [{ name: 'minecraft:wooden_sword', count: 1 }, { name: 'minecraft:cobblestone', count: 64 }]]) {
    const { ctx, record, raw, actors, calls } = setup('overworld')
    record.recovery = null
    raw.inventory.items = carried.map(item => ({ ...item }))
    raw.health = 6
    record.lootRecovery = { dimension: 'overworld', position: { ...raw.position }, at: Date.now(), cause: 'mob' }
    const drop = { dimension: 'overworld', kind: 'item', alive: true, positionKnown: true, name: 'minecraft:iron_chestplate', uniqueId: 77, count: 1, position: { x: raw.position.x + 1, y: raw.position.y - 1.62, z: raw.position.z } }
    actors.push(drop, { dimension: 'overworld', hostile: true, alive: true, positionKnown: true, entityType: 'minecraft:witch', position: { x: raw.position.x + 5, y: raw.position.y, z: raw.position.z } })
    const out = await recoverDragon(ctx, record)
    assert.match(out.reason ?? '', /回収/, JSON.stringify(out))
    assert.equal(calls.length, 1, 'walked to the drop')
    assert.equal(record.lootRecovery.pending.name, 'minecraft:iron_chestplate')
  }
  const { ctx, record, raw, actors, calls } = setup('overworld')
  record.recovery = null
  raw.inventory.items = [{ name: 'minecraft:iron_pickaxe', count: 1 }]
  record.lootRecovery = { dimension: 'overworld', position: { ...raw.position }, at: Date.now(), cause: 'mob' }
  actors.push({ dimension: 'overworld', kind: 'item', alive: true, positionKnown: true, name: 'minecraft:iron_chestplate', uniqueId: 78, count: 1, position: { x: raw.position.x + 1, y: raw.position.y - 1.62, z: raw.position.z } },
    { dimension: 'overworld', hostile: true, alive: true, positionKnown: true, entityType: 'minecraft:witch', position: { x: raw.position.x + 5, y: raw.position.y, z: raw.position.z } })
  await recoverDragon(ctx, record)
  assert.equal(record.lootRecovery, null)
  assert.equal(calls.length, 0)
})

// Live 2026-12-08 22:00-22:08 JST: every item was kept by the nether death, and the recovery began smelting six iron
// ingots for the home reserve.
test('a death under keepInventory ends the recovery at once: no reserve trip, no gathering', async () => {
  const { ctx, record, raw, calls } = setup('overworld')
  record.stage = 'nether'
  record.recovery = { dimension: 'nether', position: { x: 0, y: 60, z: 0 }, at: Date.now(), repeated: false, deathInventory: { valuedCount: 3 } }
  raw.inventory.items.push({ name: 'minecraft:iron_sword', count: 1 })
  const out = await recoverDragon(ctx, record)
  assert.equal(record.recovery, null)
  assert.equal(record.lootRecovery ?? null, null)
  assert.equal(calls.length, 0)
  assert.match(out.reason, /予備装備を取りに行かず/)
  record.stage = 'end'
  record.recovery = { rearm: true, cause: 'rearm', lootChecked: true, at: Date.now(), deathInventory: { valuedCount: 3 } }
  await recoverDragon(ctx, record)
  assert.equal(calls[0][0], 'reserve', 'a rearm is no death: its reserve trip stays')
})
