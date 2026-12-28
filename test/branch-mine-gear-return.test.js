'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { mineLoot, recoverMineLoot } = require('../src/modes/mining/mine-loot')
const { createMineWorld } = require('./helpers/branch-mine-world')
const { ensureShaft } = require('../src/modes/mining/mine-shaft')
const { leaveMine } = require('../src/modes/mining/mine-route')

test('only fresh visible equipment near a death at an installed mine landing starts the ladder return', () => {
  const position = { x: 20, y: 19, z: -30 }
  const drop = { kind: 'item', name: 'minecraft:iron_pickaxe', uniqueId: '3', positionKnown: true, count: 1, position, alive: true, dimension: 'overworld' }
  const raw = { profile: 'p', realm: { id: 'r' }, dimension: 'overworld', health: 20 }
  const runtime = { raw: () => raw, host: () => ({ entities: { snapshot: () => [drop] } }), inventory: () => ({ known: true, items: [{ name: 'minecraft:wooden_sword', count: 1 }] }) }
  const branch = { plan: { scope: { profile: 'p', realmId: 'r', dimension: 'overworld' }, layers: [{ id: 'lower', y: 18 }], shaft: { ladder: { x: 20, z: -32 } } }, shaft: { landings: { lower: true } } }
  const r = { stage: 'early', lastDeath: { at: Date.now(), dimension: 'overworld', position, mineDrops: { misses: [] } }, early: { mine: { branch } } }
  assert.equal(mineLoot(r, runtime).layer, 'lower')
  drop.positionKnown = false
  assert.equal(mineLoot(r, runtime), null)
  drop.positionKnown = true
  raw.realm.id = 'other'
  assert.equal(mineLoot(r, runtime), null)
  raw.realm.id = 'r'
  runtime.host = () => ({ entities: { snapshot: () => [drop, { ...drop, kind: 'player', uniqueId: '6' }] } })
  assert.equal(mineLoot(r, runtime), null)
  runtime.host = () => ({ entities: { snapshot: () => [drop] } })
  r.lastDeath.at -= 300001
  assert.equal(mineLoot(r, runtime), null)
})

test('a Nether refit that died on a finished overworld branch can use the ladder beyond the lobby', async t => {
  const { ctx, drop, w } = await landed(t)
  const { createMineGeometry, mineSteps, stepCells } = require('../src/modes/mining/mine-geometry')
  const plan = createMineGeometry({ scope: w.plan.scope, anchor: w.plan.site.anchor, direction: 'east', surfaceY: 70, upperY: 66, width: 64, length: 64 })
  const steps = mineSteps(plan, { layer: 'upper' })
  const cursor = steps.findIndex(s => s.kind === 'branch' && s.offset === 18)
  w.branch.plan = plan
  w.branch.progress.upper.cursor = cursor + 1
  ctx.memory.stage = 'nether'
  ctx.memory.lastDeath.position = drop.position = stepCells(plan, steps[cursor]).clear[0]
  ctx.memory.lastDeath.stage = 'nether'
  assert.equal(mineLoot(ctx.memory, ctx.runtime)?.layer, 'upper')
  ctx.memory.stage = ctx.memory.lastDeath.stage = 'stronghold'
  ctx.memory.stronghold = {}
  assert.equal(mineLoot(ctx.memory, ctx.runtime)?.layer, 'upper')
  const host = ctx.runtime.host
  ctx.runtime.host = () => ({ entities: { snapshot: () => [drop, { dimension: 'overworld', entityType: 'minecraft:warden',
    positionKnown: true, position: { ...drop.position, y: drop.position.y + 11 } }] } })
  assert.equal(mineLoot(ctx.memory, ctx.runtime), null)
  ctx.runtime.host = host
  ctx.memory.stronghold.departed = true
  assert.equal(mineLoot(ctx.memory, ctx.runtime), null)
  ctx.memory.stronghold.departed = false
  w.branch.progress.upper.cursor = cursor
  assert.equal(mineLoot(ctx.memory, ctx.runtime), null)
  w.branch.progress.upper.cursor++
  ctx.memory.lastDeath.dimension = 'nether'
  assert.equal(mineLoot(ctx.memory, ctx.runtime), null)
})

async function landed (t) {
  const w = createMineWorld(t)
  const { ctx, branch } = w
  assert.equal((await ensureShaft(ctx, branch, 'upper')).code, 'MINE_SHAFT_READY')
  const position = w.plan.shaft.landings.find(l => l.layer === 'upper').stand
  const drop = { kind: 'item', name: 'minecraft:diamond', uniqueId: '3', positionKnown: true, count: 1, position, alive: true, dimension: 'overworld' }
  w.give('wooden_sword')
  const host = ctx.runtime.host()
  const actors = [drop]
  ctx.runtime.host = () => ({ ...host, entities: { snapshot: () => actors } })
  ctx.memory.lastDeath = { stage: 'early', at: Date.now(), position, dimension: 'overworld', mineDrops: { misses: [] } }
  return { w, ctx, actors, drop }
}

test('a reserve trip resumed partway up the last rung uses the shaft before seeking the house', async t => {
  const { w, ctx } = await landed(t)
  const { recoverDragon } = require('../src/modes/dragon-recovery')
  const { shaft } = w.plan, moves = []
  const pending = { fromStage: 'nether', lootChecked: true, rearm: true, dimension: 'overworld', at: Date.now() }
  Object.assign(ctx.memory, { stage: 'nether', stronghold: {}, lastDeath: null, recovery: pending })
  Object.assign(ctx.memory.early, { reserveReady: true, reserveAt: { x: 28, y: 72, z: 8 } })
  ctx.shared.playerHouse = { origin: { x: 26, y: 71, z: 6 } }
  const real = ctx.getFeet
  let rung = true
  ctx.getFeet = () => rung ? { x: shaft.ladder.x + 0.5, y: shaft.topY - 0.7, z: shaft.ladder.z + 0.5 } : real()
  ctx.minePorts.ladderMove = async ({ to }) => {
    moves.push('ladder')
    w.setFeet(to)
    rung = false
    return { status: 'completed', serverConfirmed: true }
  }
  ctx.travelTo = async () => moves.push('surface')
  ctx.operations.quarry = { travelStatus: () => ({ busy: false }) }
  ctx.supplies.reserve = async () => { moves.push('reserve'); return { done: true } }
  const out = await recoverDragon(ctx, ctx.memory)
  assert.deepEqual(moves, ['ladder'])
  assert.equal(ctx.memory.recovery, pending)
  assert.ok(real().y >= shaft.topY)
  assert.match(out.reason, /採掘場|はしご/)
})

test('gear recovery uses the existing shaft and only reports an inventory increase after the peer supplied it', async t => {
  const { w, ctx, actors } = await landed(t)
  const exit = await leaveMine(ctx, w.branch)
  assert.equal(exit.status, 'completed', JSON.stringify(exit))
  const climbs = w.climbs.length
  const descend = ctx.runtime.mineLadderMove
  ctx.runtime.mineLadderMove = async request => {
    const receipt = await descend(request)
    if (receipt.serverConfirmed && actors.pop()) w.give('diamond')
    return receipt
  }
  const step = await recoverMineLoot(ctx, ctx.memory)
  assert.ok(w.climbs.length > climbs, JSON.stringify(step))
  assert.match(step.reason, /diamond.*1個回収/)
})

test('a disappearing actor and a pickup without receipts cannot claim recovered gear', async t => {
  const { ctx, actors } = await landed(t)
  const confirm = ctx.runtime.mineConfirmPosition
  ctx.runtime.mineConfirmPosition = async to => { actors.pop(); return confirm(to) }
  const step = await recoverMineLoot(ctx, ctx.memory)
  assert.doesNotMatch(step?.reason ?? '', /個回収/)
  assert.equal(await recoverMineLoot(ctx, ctx.memory), null)
})

test('an armed player on the same floor can retrieve the lost workbench, but avoids a guarded drop', async t => {
  const { ctx, actors, drop } = await landed(t)
  drop.name = 'minecraft:crafting_table'
  ctx.memory.stage = 'nether'
  assert.equal(mineLoot(ctx.memory, ctx.runtime)?.drops[0].name, drop.name)
  actors.push({ ...drop, kind: 'mob', hostile: true, entityType: 'minecraft:skeleton' })
  assert.equal(mineLoot(ctx.memory, ctx.runtime), null)
})

test('a stalled drop yields to mining, while a new item is considered separately', async t => {
  const { ctx, actors, drop } = await landed(t)
  for (let i = 0; i < 3; i++) await recoverMineLoot(ctx, ctx.memory)
  assert.equal(mineLoot(ctx.memory, ctx.runtime), null)
  actors.push({ ...drop, uniqueId: '4' })
  assert.equal(mineLoot(ctx.memory, ctx.runtime).drops[0].uniqueId, '4')
})

test('no ladder errand after keepInventory, with an uncertain pack, or across lives', async t => {
  const { w, ctx } = await landed(t)
  w.raw.gameRules = { keepinventory: true }
  assert.equal(mineLoot(ctx.memory, ctx.runtime), null)
  w.raw.gameRules = {}
  w.inv.uncertain = true
  assert.equal(mineLoot(ctx.memory, ctx.runtime), null)
  w.inv.uncertain = false
  const confirm = ctx.runtime.mineConfirmPosition
  ctx.runtime.mineConfirmPosition = async to => { w.raw.lifecycle.deathId++; w.give('diamond'); return confirm(to) }
  const step = await recoverMineLoot(ctx, ctx.memory)
  assert.doesNotMatch(step?.reason ?? '', /個回収/)
})
