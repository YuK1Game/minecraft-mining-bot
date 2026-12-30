'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createPlayerShelter } = require('../src/modes/player-shelter')
const { exitThreat } = require('../src/travel/night-stop')

function scene () {
  let feet = { x: 0.5, y: 60, z: 0.5 }, time = 200, life = 'a'
  const pit = { cover: { x: 0, y: 62, z: 0 }, reason: 'night' }
  const shared = { travelNight: pit, playerWanted: true }
  const actors = [{ entityType: 'minecraft:witch', position: { x: 2, y: 63, z: 0.5 } }]
  const changes = new Map(), digs = [], lids = []
  const block = (x,y,z) => changes.get([x,y,z].join()) ?? (y > 62 || (!x && !z && (y === 60 || y === 61))
    ? { known: true, boundingBox: 'empty', name: 'minecraft:air' }
    : { known: true, boundingBox: 'block', name: 'minecraft:dirt' })
  const hands = { feet: () => feet, block, health: () => 20, buildConditions: () => ({ scope: life, inventory: { known: true, items: [{ name: 'minecraft:dirt', count: 10 }] } }),
    mine: async p => { digs.push(p); changes.set([p.x,p.y,p.z].join(), block(0,70,0)); return true },
    walk: async p => { feet = p; return true } }
  const tick = createPlayerShelter({
    shared, getMode: () => 'player', getClock: () => ({ time, source: 'server_sync_world_clocks' }),
    getVitals: () => ({ health: 20, hunger: 20 }), agent: { running: () => false, start () {} },
    atExit: lid => exitThreat(lid, actors, block, time),
    bypass: () => require('../src/modes/pit-bypass').advance(pit, { hands, block, hostiles: () => actors, cancelled: () => false }),
    uncover: async lid => { lids.push(lid); return true }
  }).tick
  return { pit, hands, block, actors, tick, changes, digs, lids, day: () => { time = 2600 }, die: () => { life = 'b' } }
}

test('a persistent dawn threat leads to another covered exit with a dry floor, keeping the old lid intact', async () => {
  const w = scene()
  await w.tick()
  assert.equal(w.digs.length, 0)
  w.day()
  for (let i = 0; i < 12 && !w.lids.length; i++) await w.tick()
  assert.equal(w.lids.length, 1)
  assert.equal(exitThreat(w.lids[0], w.actors, w.block, 2600), null)
  assert.equal(w.block(0,62,0).name, 'minecraft:dirt')
  assert.ok(w.digs.length >= 6 && w.digs.every(p => p.y < 62 && p.travelStep && p.accessPreparation === 'quarry' && p.expectedName === 'minecraft:dirt'))
})

test('a threat moving with the player cannot cause unlimited tunnelling or an exposed exit', async () => {
  const w = scene()
  w.day()
  for (let i = 0; i < 12; i++) {
    const { x,z } = w.hands.feet()
    w.actors[0] = { entityType: 'minecraft:creeper', position: { x, y: 63, z } }
    await w.tick()
  }
  assert.equal(w.lids.length, 0)
  // A creeper within 10 m of every side exit plans none (night-stop.js NEAR_HOLD_M), so no tunnel need be dug at all.
  assert.ok(w.digs.length <= 16)
})

test('a defence sidestep inside an open tunnel returns to the last confirmed column before digging', async () => {
  const w = scene()
  w.day()
  const start = w.hands.feet()
  await w.tick()
  const lid = w.pit.cover, digs = w.digs.length
  assert.notEqual(lid.x, 0)
  await w.hands.walk(start)
  await w.tick()
  assert.equal(w.digs.length, digs)
  assert.equal(Math.floor(w.hands.feet().x), lid.x)
  assert.equal(w.lids.length, 0)
})

test('an armoured player can expose the feet of a lone pursuer without removing its own roof or the lower wall', async () => {
  const w = scene()
  const { advance } = require('../src/modes/pit-bypass')
  const { hands, block, pit, actors } = w
  const lid = pit.cover
  pit.bypass = { scope: 'a', lid, count: 3, denied: new Set(['-1,0']) }
  actors[0].position = { x: 1.5, y: 63, z: 0.5 }
  const opt = { hands, block, hostiles: () => actors, cancelled: () => false, dayTime: 3000, armed: () => true }
  for (const entityType of ['minecraft:creeper', 'minecraft:enderman']) {
    actors[0].entityType = entityType
    await advance(pit, { ...opt, hands: { ...hands, walk: async () => false }, block: (x,y,z) => Math.abs(x)+Math.abs(z)>2 ? { known:false } : block(x,y,z) })
    assert.equal(w.digs.length, 0)
  }
  actors[0].entityType = 'minecraft:witch'
  for (let i = 0; i < 2; i++) await advance(pit, opt)
  assert.deepEqual(w.digs.map(p => [p.x,p.y,p.z]), [[1,61,0],[1,62,0]])
  assert.equal(block(0,62,0).name, 'minecraft:dirt')
  assert.equal(block(1,60,0).name, 'minecraft:dirt')
})

test('a protected wall, an unknown enemy or an unconfirmed walk never moves the cover record', async () => {
  for (const issue of ['protected','unknown','walk','injured']) {
    const w = scene()
    w.day()
    if (issue === 'protected') for (const [x,z] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      w.changes.set([x,61,z].join(), { known: true, boundingBox: 'block', name: 'minecraft:dirt', houseBlock: true })
    }
    if (issue === 'unknown') w.actors.push({ positionKnown: false })
    if (issue === 'walk') w.hands.walk = async () => false
    if (issue === 'injured') w.hands.health = () => 8
    await w.tick()
    assert.deepEqual(w.pit.cover, { x: 0, y: 62, z: 0 })
    assert.equal(w.digs.length, issue === 'walk' ? 2 : 0)
  }
})

test('unknown terrain, wet walls, unsuccessful digs and life changes do not advance the shelter', async () => {
  for (const issue of ['unknown', 'water', 'unconfirmed', 'death']) {
    const w = scene()
    w.day()
    if (issue === 'unknown' || issue === 'water') for (const [x,z] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      w.changes.set([x,60,z].join(), issue === 'water' ? { known: true, name: 'minecraft:water' } : { known: false })
    }
    if (issue === 'unconfirmed') w.hands.mine = async () => true
    if (issue === 'death') w.hands.mine = async () => { w.die(); return true }
    await w.tick()
    assert.equal(w.digs.length, 0)
    assert.equal(w.lids.length, 0)
    assert.deepEqual(w.pit.cover, { x: 0, y: 62, z: 0 })
  }
})
