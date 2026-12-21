'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createDimensionHandoff } = require('../src/host/dimension-handoff')
const { runDragonEndStep } = require('../src/modes/dragon-end')
const { fountain } = require('../src/modes/dragon-end-terrain')

const block = name => ({ known: true, name: 'minecraft:' + name, extra: [] })

function trip () {
  const life = { deathId: 9, connectionId: 'live', dead: false }
  const state = { connectionId: life.connectionId, phase: 'spawned', dimension: 'end', health: 20 }
  const bed = { x: 100, y: -39, z: 30 }
  const record = { dragon: 'd', engagedDragon: 'd', closed: true,
    victory: { by: 'active_exit_after_observed_fight', dragon: 'd', participated: true, finalBlow: 'unknown' } }
  const shared = {}, memory = { stage: 'end', end: record, lastLife: { ...life },
    stronghold: { bed, prepared: true, spawnAt: Date.now() - 100000 } }
  const handoff = createDimensionHandoff({ state, shared, getLife: () => life, queue: () => {},
    terrainKnown: () => true, stopActions: () => {}, ready: () => {} })
  const hand = (from, to, position, respawn) => {
    state.dimension = to
    handoff.begin(from, { dimension: to, position, respawn })
    memory.lastTransition = structuredClone(shared.dragonDimensionTransition)
  }
  hand('overworld', 'end', { x: 100, y: 50, z: 0 }, false)
  let opened = true, position = { x: 4.5, y: 63, z: 0.5 }, entered = 0
  const get = (x, y, z) => {
    if (x === bed.x && y === bed.y && z === bed.z) return block('bed')
    if (y === 65 && z === 0 && [0, 3, -3].includes(x)) return block('bedrock')
    if (y === 65 && z === 0 && Math.abs(x) === 2 && opened) return block('end_portal')
    // Three blocks below the eastern rim. The sides rise gradually
    // around it to the level ground on the west.
    return block(y < (x > 3 ? (Math.abs(z) < 2 ? 63 : 64) : 65) ? 'end_stone' : 'air')
  }
  const ctx = {
    memory, shared, getFeet: () => position, getBlock: get,
    runtime: { raw: () => state, host: () => ({ getLife: () => life, entities: { snapshot: () => [] } }),
      enterEndPortal: p => {
        assert.equal(p.x, -2)
        entered++
        hand('end', 'overworld', { x: bed.x - 1, y: bed.y, z: bed.z }, true)
      } },
    hands: { walk: p => { position = { ...p }; return true } }
  }
  return { ctx, record, life, shared, state, memory, entered: () => entered, close: () => { opened = false }, step: () => runDragonEndStep(ctx, record) }
}

test('the return uses a walkable rim on a sloping island and confirms an End transfer to the bed on the same living connection', async () => {
  const f = trip()
  assert.equal(fountain(f.ctx.getBlock, f.ctx.getFeet()).rim.x, -3)
  await f.step()
  assert.deepEqual(f.ctx.getFeet(), { x: -2.5, y: 66, z: 0.5 })
  await f.step()
  assert.equal(f.record.returnAttempt.sequence, 1)
  assert.equal(f.entered(), 0)
  await f.step()
  assert.equal(f.entered(), 1)
  assert.equal(f.memory.lastTransition.respawn, true)
  assert.equal((await f.step()).phase, 'complete')
  assert.equal(f.record.returned, true)
  assert.equal(f.record.returnEvidence.by, 'live_exit_to_confirmed_bed')
  assert.equal(f.record.returnEvidence.sequence, 2)
  assert.equal(f.record.returnEvidence.deathId, 9)
  assert.equal(f.memory.lastTransition.respawn, true)
})

test('live outpost arrival rejects a death, another handoff, a different spawn, a missing witness, or an unrelated kill', async () => {
  const changes = {
    death: f => { f.life.deathId++ },
    dead: f => { f.life.dead = true },
    saved: f => { f.memory.lastLife.deathId++ },
    hostileDeath: f => { f.memory.lastDeath = { at: f.memory.lastTransition.at + 1 } },
    recovery: f => { f.memory.recovery = { deathId: 9 } },
    connection: f => { f.state.connectionId = 'new' },
    session: f => { f.life.connectionId = 'new' },
    old: f => { f.record.returnAttempt.sequence++ },
    skipped: f => { f.record.returnAttempt.sequence-- },
    dimension: f => { f.memory.lastTransition.from = 'nether' },
    noPacket: f => { delete f.shared.dragonDimensionTransition },
    altered: f => { f.memory.lastTransition.at++ },
    noBed: f => { f.ctx.getBlock = () => ({ known: false }) },
    badSpawn: f => { f.memory.stronghold.bed.x += 40 },
    lateSpawn: f => { f.memory.stronghold.spawnAt = Date.now() + 5000 },
    unsetSpawn: f => { f.memory.stronghold.spawnAt = 0 },
    missingVictorySource: f => { delete f.record.victory.by },
    otherDragon: f => { f.record.engagedDragon = 'other' },
    notOurs: f => { f.record.victory.participated = false },
    preexisting: f => { f.record.preexisting = true },
    noClosed: f => { f.record.closed = false }
  }
  for (const [name, change] of Object.entries(changes)) {
    const f = trip()
    for (let n = 0; n < 3; n++) await f.step()
    change(f)
    assert.equal((await f.step()).phase, 'waiting', name)
    assert.equal(f.record.returned, undefined, name)
    assert.equal(f.record.returnEvidence, undefined, name)
  }
})

test('after the fight the dragon disappearing cannot send a player onto the still closed portal', async () => {
  const f = trip()
  f.close()
  delete f.record.victory
  const get = f.ctx.getBlock
  const { neighborhoods, observeSpikes } = require('../src/modes/dragon-end-spikes')
  f.ctx.getBlock = (x, y, z) => neighborhoods.some(p => p.x === x && p.z === z) && [70, 79, 80].includes(y)
    ? block(y === 80 ? 'bedrock' : 'obsidian') : get(x, y, z)
  const feet = f.ctx.getFeet
  for (const [n, p] of neighborhoods.entries()) {
    f.ctx.getFeet = () => ({ x: p.x + 2, y: 65, z: p.z })
    f.state.position = f.ctx.getFeet()
    observeSpikes(f.ctx, f.record, [], n * 2000)
    observeSpikes(f.ctx, f.record, [], n * 2000 + 1800)
  }
  f.ctx.getFeet = feet
  assert.equal(observeSpikes(f.ctx, f.record, [], 22000).cleared, 10)
  for (let n = 0; n < 3; n++) await f.step()
  assert.deepEqual(f.ctx.getFeet(), { x: -2.5, y: 66, z: 0.5 })
  assert.equal(f.entered(), 0)
  assert.equal(f.record.returnAttempt, undefined)
  assert.equal(f.record.victory, undefined)
})
