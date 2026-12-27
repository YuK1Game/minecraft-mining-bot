'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { stepNether, portalProof, eyeBudget } = require('../src/modes/dragon-nether')
const { framePlan, nearestGate } = require('../src/modes/dragon-nether-portal')
const { createEntities } = require('../src/host/entities')
const { createState } = require('../src/host/state')

const gate = { x: 0, y: 60, z: 0 }
const obsidian = { known: true, boundingBox: 'block', name: 'minecraft:obsidian', extra: [] }
const portal = { known: true, boundingBox: 'empty', name: 'minecraft:portal', extra: [] }
const empty = { known: true, boundingBox: 'empty', name: 'minecraft:air', extra: [] }
function fixture (dimension = 'nether', cargo = {}) {
  const server = createState('dragon-test')
  server.applyPacket('start_game', { dimension: 'overworld', runtime_entity_id: 1n, player_position: { x: 2.5, y: 61.62, z: 0.5 } })
  server.applyPacket('change_dimension', { dimension: dimension === 'nether' ? 1 : 0, position: { x: 2.5, y: 61.62, z: 0.5 } })
  const actors = createEntities({})
  actors.applyPacket('start_game', { dimension, runtime_entity_id: 1n })
  const items = Object.entries({ carrot: 32, arrow: 64, cobblestone: 64, ...cargo }).map(([name, count], slot) => ({ name: 'minecraft:' + name, count, slot }))
  const memory = { nether: { gate, homeGate: gate, sheltered: true, roundTrip: true }, lastLife: { connectionId: 'a', deathId: 0 } }
  return { memory, shared: {}, cancelled: () => false, getFeet: () => ({ x: 2.5, y: 60, z: 0.5 }), where: () => ({ x: 2.5, y: 61.62, z: 0.5 }),
    getBlock: (x, y, z) => y === 59 ? obsidian : x === 0 && [60, 61].includes(y) && z === 0 ? portal : empty,
    runtime: { raw: () => ({ dimension: server.snapshot().dimension, health: 20, connectionId: 'a' }), inventory: () => ({ known: true, items }), host: () => ({ entities: actors, world: {} }), armor: () => ({ known: true, worn: [{ name: 'minecraft:golden_boots' }] }) },
    supplies: { countPotion: () => 0, prepare: async () => ({ done: true }), remainingEffect: () => 0 }, hands: { walk: async () => true } }
}

test('respawning at a bed after a Nether death starts resupply without a portal exit or cooldown', async () => {
  const ctx = fixture('overworld')
  ctx.memory.lastTransition = { position: { x: 23.5, y: 97, z: -10.5 }, from: 'nether', to: 'overworld', connectionId: 'a', deathId: 1, sequence: 4, respawn: true }
  ctx.memory.lastLife.deathId = 1
  ctx.memory.nether.departure = { from: 'overworld', connectionId: 'a', deathId: 0, sequence: 2 }
  ctx.getFeet = () => ({ x: 23.5, y: 96, z: -10.5 })
  ctx.supplies.prepare = async () => ({ done: false, reason: 'supply' })
  assert.equal((await stepNether(ctx)).reason, 'supply')
  assert.equal(ctx.memory.nether.arrival, undefined)
})

test('an interrupted home crossing resumes for actual pearls only in the same life and dimension sequence', async () => {
  for (const change of [{}, { deathId: 1 }, { connectionId: 'b' }, { sequence: 2 }, { from: 'overworld' }, { empty: true }]) {
    const ctx = fixture('nether', { ender_pearl: change.empty ? 0 : 2 })
    const n = ctx.memory.nether
    ctx.memory.lastTransition = { from: 'overworld', to: 'nether', sequence: 3, connectionId: 'a', deathId: 0 }
    n.arrival = { key: 'a:3', cleared: true }
    n.departure = { from: 'nether', connectionId: 'a', sequence: 3, deathId: 0, ...change }
    n.pearlGoal = 14
    n.warped = { x: 0, z: 0 }
    n.fortressTunnel = { goal: n.warped, done: true, dug: [] }
    n.returningFor = 'health'
    await stepNether(ctx)
    assert.equal(n.returning === 'secure_pearls', !Object.keys(change).length, JSON.stringify(change))
    assert.equal(n.stashSeen?.ender_pearl ?? 0, 0)
  }
})

test('a second fortress trip makes a spare stone sword under cover before the iron sword breaks', async () => {
  const ctx = fixture('nether', { iron_sword: 1, stick: 2, crafting_table: 1, iron_pickaxe: 1 })
  const bag = ctx.runtime.inventory().items
  Object.assign(bag.find(i => i.name === 'minecraft:iron_sword'), { durabilityKnown: true, durabilityRemaining: 62 })
  ctx.shared.expeditionStarterOnly = true
  const n = ctx.memory.nether
  n.fortress = { x: 240, y: 61, z: 80 }
  n.firstReturned = true
  n.fortressTunnel = { v: 4, goal: { x: 240, z: 80 }, dug: ['2,60,0', '2,61,0'] }
  const before = ctx.getBlock
  ctx.getBlock = (x, y, z) => y === 62 ? { ...obsidian, name: 'minecraft:netherrack' } : before(x, y, z)
  const asks = []
  ctx.supplies.acquire = async (name, amount) => {
    asks.push([name, amount, ctx.stationKeepOut({ x: 2, y: 60, z: 0 })])
    bag.push({ slot: bag.length, name: 'minecraft:stone_sword', count: 1, durabilityKnown: true, durabilityRemaining: 131 })
    return { done: true }
  }
  const out = await stepNether(ctx)
  assert.deepEqual(asks, [['stone_sword', 1, true]])
  assert.match(out.reason, /石の剣/)
  assert.equal(ctx.stationKeepOut, undefined)
})

test('portal plan builds ten obsidian with grounded access steps and an empty 2 by 3 opening', () => {
  const plan = framePlan(gate), occupied = new Set(plan.map(s => JSON.stringify(s.position)))
  const obs = plan.filter(p => p.item === 'minecraft:obsidian')
  assert.equal(obs.length, 10)
  assert.equal(occupied.size, plan.length)
  for (let y = 61; y <= 63; y++) for (const x of [1, 2]) assert.equal(occupied.has(JSON.stringify({ x, y, z: 0 })), false)
  const ctx = fixture()
  assert.deepEqual(nearestGate(ctx.getBlock, { x: 3, y: 61, z: 1 }), gate)
  assert.equal(nearestGate(() => ({ known: false }), gate), null)
})

test('two witnessed rods lead back immediately, even with no brewing ingredients and only carrots as provisions', async () => {
  const ctx = fixture('nether', { blaze_rod: 2 })
  ctx.memory.nether.fortress = { x: 20, y: 60, z: 4 }
  const result = await stepNether(ctx)
  assert.equal(result.done, false)
  assert.equal(ctx.memory.nether.returning, 'first_rods')
})

test('a recorded departure and the same living connection distinguish portal travel from respawn or an old transition', () => {
  const ctx = fixture()
  ctx.memory.nether.departure = { from: 'nether', sequence: 2, connectionId: 'a', deathId: 3 }
  ctx.memory.lastTransition = { position: gate, from: 'nether', to: 'overworld', connectionId: 'a', deathId: 3, sequence: 3, respawn: false }
  const check = () => portalProof(ctx.memory, { connectionId: 'a' }, 'overworld')
  assert.equal(check(), true)
  for (const changed of [{ respawn: true }, { deathId: 4 }, { connectionId: 'b' }, { sequence: 2 }, { position: { ...gate, z: 30 } }]) {
    const save = ctx.memory.lastTransition
    ctx.memory.lastTransition = { ...save, ...changed }
    assert.equal(check(), false)
    ctx.memory.lastTransition = save
  }
})

test('remaining rods, powder and existing eyes are counted only after a confirmed trip back from the fortress', async () => {
  const ctx = fixture('overworld', { blaze_rod: 6, blaze_powder: 7, ender_eye: 1 })
  const n = ctx.memory.nether
  Object.assign(n, { brewed: true, returning: 'rods', departure: { from: 'nether', sequence: 1, connectionId: 'a', deathId: 0 } })
  ctx.memory.lastTransition = { position: gate, from: 'nether', to: 'overworld', sequence: 2, connectionId: 'a', deathId: 0, respawn: false }
  assert.equal(eyeBudget(ctx), 20)
  const out = await stepNether(ctx)
  assert.equal(out.done, true)
  assert.equal(n.fortressReturn, true)
  assert.equal(ctx.shared.dragonGoldBoots, false)
})

// The plan does not wait on the brew: no potion left is no reason to walk home.
test('rod farming goes on when no fire resistance remains', async () => {
  const ctx = fixture('nether', { blaze_rod: 1 })
  Object.assign(ctx.memory.nether, { firstReturned: true, brewed: true })
  const actors = ctx.runtime.host().entities
  actors.applyPacket('add_entity', { runtime_id: 45n, unique_id: 83n, entity_type: 'minecraft:blaze', position: { x: 8.5, y: 60, z: 0.5 } })
  assert.equal(actors.nearby(ctx.where(), { kind: 'all', radius: 40 })[0].entityType, 'minecraft:blaze')
  await stepNether(ctx)
  assert.equal(ctx.memory.nether.returning ?? null, null)
})

test('a manually stopped expedition sends no navigation or item use', async () => {
  const ctx = fixture()
  ctx.signal = AbortSignal.abort()
  ctx.runtime.host = () => { throw new Error('unexpected world access') }
  assert.equal((await stepNether(ctx)).phase, 'waiting')
})

test('the final forest load also leaves the portal toward home before the stronghold stage', async () => {
  const ctx = fixture('overworld', { ender_pearl: 14 })
  const n = ctx.memory.nether, walked = []
  let feet = { x: 0.5, y: 60, z: 0.5 }
  ctx.getFeet = () => feet
  ctx.where = () => ({ ...feet, y: 61.62 })
  ctx.hands.walk = async (p, options) => { feet = p; walked.push({ p, options }); return true }
  ctx.shared.playerBase = { x: -12, y: 60, z: 1 }
  ctx.supplies.store = async () => assert.fail('the last load goes to the eye-crafting stage')
  Object.assign(n, { returning: 'pearls', pearlGoal: 14, warped: { x: 22, z: 50 },
    departure: { from: 'nether', sequence: 1, connectionId: 'a', deathId: 0 } })
  ctx.memory.lastTransition = { position: gate, from: 'nether', to: 'overworld', sequence: 2, connectionId: 'a', deathId: 0, respawn: false }
  assert.equal((await stepNether(ctx)).done, false)
  assert.equal(n.pearlGoal, 14)
  assert.equal(walked.length, 1)
  assert.ok(feet.x < 0)
  assert.equal(walked[0].options.sprint, true)
  assert.equal((await stepNether(ctx)).done, true)
  assert.equal(n.pearlGoal, undefined)
})

test('fresh pearls can be deposited before the portal cooldown ends, without permitting another immediate crossing', async () => {
  const ctx = fixture('overworld', { ender_pearl: 5 })
  const n = ctx.memory.nether, deposits = []
  ctx.shared.playerHouse = { origin: { x: 0, y: 58, z: 10 } }
  ctx.shared.playerBase = { x: 2, y: 60, z: 0 }
  ctx.operations = { interactions: { useDoor () {} } }
  Object.assign(n, { returning: 'secure_pearls', pearlGoal: 14, warped: { x: 22, z: 50 },
    departure: { from: 'nether', sequence: 1, connectionId: 'a', deathId: 0 } })
  ctx.memory.lastTransition = { position: gate, from: 'nether', to: 'overworld', sequence: 2, connectionId: 'a', deathId: 0, respawn: false }
  ctx.supplies.store = async (p, item, amount) => { deposits.push([item, amount]); return { done: false, reason: 'pending receipt' } }
  ctx.supplies.prepare = async () => assert.fail('must not start a new trip yet')
  await stepNether(ctx)
  assert.ok(n.arrival.leftAt)
  assert.equal((await stepNether(ctx)).reason, 'pending receipt')
  assert.deepEqual(deposits, [['ender_pearl', 5]])
  assert.equal(n.stashSeen?.ender_pearl ?? 0, 0)
  assert.ok(!n.arrival.cleared)
  ctx.runtime.inventory().items.find(i => i.name === 'minecraft:ender_pearl').count = 0
  assert.match((await stepNether(ctx)).reason, /再使用/)
})

test('first cargo banks before another outing and is withdrawn only when the brewing ingredients have arrived', async () => {
  const ctx = fixture('overworld', { blaze_rod: 2 })
  const calls = [], cargo = ctx.runtime.inventory().items
  ctx.shared.playerHouse = { origin: { x: 0, y: 58, z: 10 } }
  ctx.shared.playerBase = { x: 2, y: 60, z: 0 }
  ctx.operations = { interactions: { useDoor: () => {} } }
  const n = ctx.memory.nether
  n.firstReturned = true
  ctx.supplies.store = async (p, id, amount) => { calls.push(['deposit', id, amount]); cargo.find(i => i.name === 'minecraft:blaze_rod').count = 0; return { done: true, reason: 'deposited' } }
  ctx.supplies.withdraw = async (p, id, amount) => { calls.push(['withdraw', id, amount]); cargo.find(i => i.name === 'minecraft:blaze_rod').count = 2; return { done: true, reason: 'withdrawn' } }
  await stepNether(ctx)
  assert.equal(n.banked, true)
  await stepNether(ctx)
  assert.deepEqual(calls, [['deposit', 'blaze_rod', 2]])
  cargo.push(...['nether_wart', 'magma_cream'].map((name, i) => ({ name: 'minecraft:' + name, count: 1, slot: i + 6 })))
  await stepNether(ctx)
  assert.deepEqual(calls.at(-1), ['withdraw', 'blaze_rod', 2])
  assert.equal(n.brewing, true)
})

test('Bedrock 1.26.60 walks up onto the obsidian, crosses a real portal block and holds neutral input inside it', async () => {
  const { createNavigator } = require('../src/movement/navigation')
  const { useGate } = require('../src/modes/dragon-nether-portal')
  const lower = { x: 1, y: 61, z: 0 }
  const basalt = { ...obsidian, name: 'minecraft:netherrack', properties: {} }
  const world = { getBlock (x, y, z) {
    if (y < 60) return basalt
    if (z === 0 && x >= 0 && x <= 3 && (y === 60 || y === 64 || (x === 0 || x === 3) && y < 64)) return { ...obsidian, properties: {} }
    if (z === 0 && [1, 2].includes(x) && y >= 61 && y < 64) return { ...portal, properties: { portal_axis: 'x' } }
    return { ...empty, properties: {} }
  } }
  const nav = createNavigator({ world, version: '1.26.60' })
  let physics = nav.physics.fromServer({ position: { x: 1.5, y: 61.62, z: 2.5 }, rotation: { yaw: 180, pitch: 0 }, gameMode: 'survival' })
  let walks = 0
  const ctx = { getBlock: world.getBlock, getFeet: () => physics.position, hands: { walk: async target => {
    walks++
    const path = nav.plan(physics, target, { maxDistance: 16 })
    assert.equal(path.ready, true, path.reason)
    const stepper = nav.createStepper(path, physics)
    for (let frame = 0; frame < 160; frame++) {
      const step = stepper.next()
      if (step.phase === 'moving' || step.phase === 'settling') continue
      assert.equal(step.phase, 'awaiting_server_confirmation', step.reason)
      physics = step.predictedState
      return true
    }
    assert.fail('portal entry timed out')
  } } }
  assert.equal((await useGate(ctx, lower, 'nether')).done, false)
  for (let tick = 0; tick < 100; tick++) {
    physics = nav.physics.step(physics, {})
    const p = physics.position
    assert.equal(world.getBlock(Math.floor(p.x), Math.floor(p.y + 0.001), Math.floor(p.z)).name, 'minecraft:portal')
  }
  assert.equal((await useGate(ctx, lower, 'nether')).done, false)
  assert.equal(walks, 1, 'no extra movement before the host confirms a dimension change')
})

test('a suspended Nether portal builds only toward a visible supported floor cell and holds on unknown or lava', () => {
  const { landingStep } = require('../src/modes/dragon-nether')
  const ctx = { getBlock: (x, y, z) => y === gate.y && x === 0 && z === 0 ? { ...portal, properties: { portal_axis: 'x' } } :
    y === gate.y - 1 && x === 0 && z === 0 ? obsidian : empty }
  assert.deepEqual(landingStep(ctx, gate), { x: 0, y: 59, z: 1 })
  const read = ctx.getBlock
  ctx.getBlock = (x, y, z) => y === 59 && z === 1 ? { ...empty, name: 'minecraft:lava' } : y === 59 && z === -1 ? { known: false } : read(x, y, z)
  assert.equal(landingStep(ctx, gate), null)
})

test('nether gate relink detects 1/8 drift, avoids lava sites, and records extra overworld gates', async () => {
  const { isGateLinked, idealNetherCoords, findSafeNetherPortalSite, recordOverworldArrivalGate, relinkNetherGate } = require('../src/modes/dragon-nether-relink')
  const homeGate = { x: 15330, y: 80, z: 11520 }
  const driftedNetherGate = { x: 1932, y: 73, z: 1456 }
  assert.deepEqual(idealNetherCoords(homeGate), { x: 1916, z: 1440 })
  assert.equal(isGateLinked(homeGate, driftedNetherGate), false)
  assert.equal(isGateLinked(homeGate, { x: 1916, y: 73, z: 1440 }), true)

  // A site near lava must never be selected.
  const lava = { known: true, boundingBox: 'empty', name: 'minecraft:lava', extra: [] }
  const netherrack = { known: true, boundingBox: 'block', name: 'minecraft:netherrack', extra: [] }
  const siteCtx = {
    getFeet: () => ({ x: 1916.5, y: 70, z: 1440.5 }),
    getBlock: (x, y, z) => {
      if (x === 1918 && y === 70 && z === 1440) return lava
      return y < 70 ? netherrack : empty
    }
  }
  const safeSite = findSafeNetherPortalSite(siteCtx, { x: 1916, z: 1440 }, { maxRadius: 8 })
  assert.ok(safeSite)
  assert.ok(Math.max(Math.abs(safeSite.x + 1 - 1918), Math.abs(safeSite.z - 1440)) > 3)

  // Without obsidian in the Nether, relink marks relinkNeeded and requests return to restock.
  const nCtx = fixture('nether', { cobblestone: 128, flint_and_steel: 1 })
  nCtx.memory.nether.homeGate = homeGate
  nCtx.memory.nether.gate = driftedNetherGate
  nCtx.getFeet = () => ({ x: 1932.5, y: 73, z: 1456.5 })
  nCtx.getBlock = (x, y, z) => y < 73 ? netherrack : empty
  const relinkResult = await relinkNetherGate(nCtx, nCtx.memory.nether)
  assert.equal(relinkResult, null)
  assert.equal(nCtx.memory.nether.relinkNeeded, true)
  assert.equal(nCtx.memory.nether.returning, 'relink')

  // Returning to a newly generated overworld gate 190m away records it and certifies portalProof.
  const extraGate = { x: 15462, y: 73, z: 11654 }
  const owCtx = fixture('overworld', {})
  owCtx.memory.nether.homeGate = homeGate
  owCtx.memory.nether.gate = driftedNetherGate
  owCtx.memory.nether.departure = { from: 'nether', sequence: 1, connectionId: 'a', deathId: 0 }
  owCtx.memory.lastTransition = { position: extraGate, from: 'nether', to: 'overworld', connectionId: 'a', deathId: 0, sequence: 2, respawn: false }
  owCtx.getFeet = () => ({ x: extraGate.x + 0.5, y: extraGate.y, z: extraGate.z + 0.5 })
  owCtx.getBlock = (x, y, z) => x === extraGate.x && y === extraGate.y && z === extraGate.z ? portal
    : y < extraGate.y ? obsidian : empty
  const arrived = recordOverworldArrivalGate(owCtx, owCtx.memory.nether)
  assert.deepEqual(arrived, extraGate)
  assert.equal(owCtx.memory.nether.extraOverworldGates.length, 1)
  assert.deepEqual({ x: owCtx.memory.nether.extraOverworldGates[0].x, y: owCtx.memory.nether.extraOverworldGates[0].y, z: owCtx.memory.nether.extraOverworldGates[0].z }, extraGate)
  assert.equal(portalProof(owCtx.memory, { connectionId: 'a' }, 'overworld', arrived), true)
})

test('a return through the nether gate that comes out at another overworld gate still proves the probe trip', () => {
  const ctx = fixture()
  const far = { x: gate.x + 130, y: gate.y, z: gate.z + 130 }
  ctx.memory.nether.departure = { from: 'nether', sequence: 2, connectionId: 'a', deathId: 3 }
  ctx.memory.lastTransition = { position: far, from: 'nether', to: 'overworld', connectionId: 'a', deathId: 3, sequence: 3, respawn: false }
  assert.equal(portalProof(ctx.memory, { connectionId: 'a' }, 'overworld'), false)
  assert.equal(portalProof(ctx.memory, { connectionId: 'a' }, 'overworld', far), true)
  ctx.memory.nether.extraOverworldGates = [far]
  assert.equal(portalProof(ctx.memory, { connectionId: 'a' }, 'overworld'), true)
})

test('the way back in is the nearer linked overworld gate, never one whose portal is gone', () => {
  const { entryGate } = require('../src/modes/dragon-nether')
  const home = { x: 0, y: 64, z: 0 }, extra = { x: 130, y: 64, z: 130, fromNetherGate: { x: 16, y: 70, z: 16 } }
  const blocks = new Map()
  const ctx = { getFeet: () => ({ x: 128, y: 64, z: 128 }), getBlock: (x, y, z) => blocks.get(`${x},${y},${z}`) ?? { known: false } }
  const n = { homeGate: home, gate: { x: 16, y: 70, z: 16 }, extraOverworldGates: [extra] }
  assert.equal(entryGate(ctx, n), extra)
  blocks.set('130,64,130', { known: true, name: 'minecraft:portal' })
  assert.equal(entryGate(ctx, n), extra)
  blocks.set('130,64,130', { known: true, name: 'minecraft:air' })
  assert.equal(entryGate(ctx, n), home)
  blocks.clear()
  assert.equal(entryGate(ctx, { ...n, gate: { x: 200, y: 70, z: 200 } }), home)
  assert.equal(entryGate({ ...ctx, getFeet: () => ({ x: 2, y: 64, z: 2 }) }, n), home)
})

// Live 2026-12-08 03:16-03:28 JST: the home gate (15330, 80, 11520) had been replaced by the base's cobblestone and air,
// and the Bot waited beside it for a portal block that would never be received.
test('with the home gate gone, the overworld step takes the linked gate, and with none forgets it', async () => {
  const run = async extras => {
    const ctx = fixture('overworld')
    ctx.getBlock = () => empty
    ctx.memory.nether = { homeGate: { x: 0, y: 60, z: 0 }, site: { x: -1, y: 60, z: 0 }, gate: { x: 16, y: 70, z: 16 }, sheltered: true, extraOverworldGates: extras }
    const lines = []
    ctx.log = line => lines.push(line)
    await stepNether(ctx)
    return { n: ctx.memory.nether, lines }
  }
  const extra = { x: 130, y: 64, z: 130, fromNetherGate: { x: 16, y: 70, z: 16 } }
  // The extra gate's cell is received as air over air too here, so only an unreceived one survives: use a getBlock
  // that leaves it unreceived.
  const ctx = fixture('overworld')
  ctx.getBlock = (x, y, z) => x === 130 && z === 130 ? { known: false } : empty
  ctx.memory.nether = { homeGate: { x: 0, y: 60, z: 0 }, site: { x: -1, y: 60, z: 0 }, gate: { x: 16, y: 70, z: 16 }, sheltered: true, extraOverworldGates: [extra] }
  await stepNether(ctx)
  assert.deepEqual(ctx.memory.nether.homeGate, { x: 130, y: 64, z: 130 })
  assert.equal(ctx.memory.nether.site, undefined)
  const none = await run([])
  assert.equal(none.n.homeGate, undefined)
  assert.equal(none.n.site, undefined)
  assert.ok(none.lines.some(line => /home gate \(0, 60, 0\) は受信した地形にもう無い/.test(line)), none.lines.join('\n'))
})

// Live 2026-12-07 22:42-22:46 JST: a departure kept from an earlier trip sent the Bot out of the door every tick
// while the kit's supply walked it back to a chest inside.
test('inside the house with a gate known, the nether kit comes before the way out', async () => {
  const ctx = fixture('overworld', {})
  ctx.memory.nether.departure = { from: 'overworld', sequence: 1, connectionId: 'a', deathId: 0 }
  ctx.shared.playerHouse = { origin: { x: -1, y: 59, z: -2 } }
  ctx.supplies.prepare = async () => ({ done: false, reason: 'cobblestone を準備しています' })
  const result = await stepNether(ctx)
  assert.equal(result.reason, 'cobblestone を準備しています')
})

// The plan after 2026-12-09: the brew is not waited on, fourteen eyes are asked for (stronghold/eye-plan.js), and the
// first two rods are carried home at once only where a death would lose them.
test('under keepInventory two rods do not lead back; the rods for the eyes do', async () => {
  const keep = ctx => { const host = ctx.runtime.host; ctx.runtime.host = () => ({ ...host(), meta: { startGame: { gamerules: [{ name: 'keepInventory', value: true }] } } }) }
  const few = fixture('nether', { blaze_rod: 2 })
  keep(few)
  few.memory.nether.fortress = { x: 20, y: 60, z: 4 }
  await stepNether(few)
  assert.equal(few.memory.nether.returning ?? null, null)
  const enough = fixture('nether', { blaze_rod: 7 })
  keep(enough)
  enough.memory.nether.fortress = { x: 20, y: 60, z: 4 }
  await stepNether(enough)
  assert.equal(enough.memory.nether.returning, 'rods')
})

test('after the first rods the rods go on without a trip for wart nobody has seen', async () => {
  const ctx = fixture('nether', { blaze_rod: 7 })
  Object.assign(ctx.memory.nether, { firstReturned: true, fortress: { x: 20, y: 60, z: 4 } })
  await stepNether(ctx)
  assert.equal(ctx.memory.nether.returning, 'rods', 'seven rods are fourteen eyes: home, with no brew made')
  const seen = fixture('nether', { blaze_rod: 7, nether_wart: 1, magma_cream: 1 })
  Object.assign(seen.memory.nether, { firstReturned: true, fortress: { x: 20, y: 60, z: 4 } })
  await stepNether(seen)
  assert.equal(seen.memory.nether.returning, 'ingredients', 'wart that is carried is still brought home for the brew')
})

test('rods for fourteen eyes carried on the overworld end the nether stage with no brew and no gate receipt', async () => {
  const ctx = fixture('overworld', { blaze_rod: 7 })
  const out = await stepNether(ctx)
  assert.equal(out.done, true)
  assert.equal(ctx.shared.dragonGoldBoots, false)
  const short = fixture('overworld', { blaze_rod: 6 })
  assert.notEqual((await stepNether(short)).done, true)
})

test('a brew that does not come within thirty minutes is let go', async () => {
  const ctx = fixture('overworld', { blaze_rod: 2, nether_wart: 1, magma_cream: 1 })
  const n = ctx.memory.nether, lines = []
  Object.assign(n, { firstReturned: true, banked: true, rodsBack: true, brewing: true, brewingSince: Date.now() - 31 * 60000 })
  ctx.log = line => lines.push(line)
  ctx.supplies.brew = async () => { throw new Error('the brew is not tried again') }
  await stepNether(ctx)
  assert.equal(n.brewGivenUp, true)
  assert.equal(n.brewing, false)
  assert.match(lines.join('\n'), /醸造を待たずに/)
})

// Live 2026-12-09 17:32:53-17:33:12 JST: sixteen seconds 「ゲートの外で再使用できるまで待機しています」 on the rim by the
// gate, then a magma cube's knock and a 25-block fall. The rest is the gate's, for the way back only.
test('a Bot that goes on from the arrival gate does not stand the gate rest out; one that turns back does', async () => {
  const ctx = fixture('nether', { blaze_rod: 2 })
  const lines = []
  ctx.log = line => lines.push(line)
  ctx.memory.nether.fortress = { x: 20, y: 60, z: 4 }
  ctx.memory.lastTransition = { position: gate, from: 'overworld', to: 'nether', connectionId: 'a', deathId: 0, sequence: 2, respawn: false }
  // The fight stands down for the walk out and has its turn back after it (live 2026-12-10 09:42 JST: fought inside
  // the gate, the Bot was sent back to the overworld after fourteen seconds).
  const given = []
  let turn
  Object.defineProperty(ctx.shared, 'gateRetreat', { configurable: true, get: () => turn, set: value => { turn = value; given.push(value?.until > Date.now()) } })
  assert.equal((await stepNether(ctx)).reason, '到着ゲートから一度外へ出ます')
  assert.deepEqual(given, [true], 'given once for the walk out')
  assert.equal('gateRetreat' in ctx.shared, false, 'and taken back after it')
  assert.ok(Number.isFinite(ctx.memory.nether.arrival.leftAt))
  assert.ok(lines.some(line => /ネザーのゲートを出ました（足元 2, 60, 0・落ちる側 \d\/8/.test(line)), lines.join('\n'))
  // Going on: the next step is the hunt's own (two rods carried turn it back), not the wait.
  const on = await stepNether(ctx)
  assert.notEqual(on.reason, 'ゲートの外で再使用できるまで待機しています')
  assert.equal(ctx.memory.nether.returning, 'first_rods')
  assert.notEqual(ctx.memory.nether.arrival.cleared, true)
  // Turned back within the sixteen seconds: the rest is stood out before the gate is used.
  assert.equal((await stepNether(ctx)).reason, 'ゲートの外で再使用できるまで待機しています')
  ctx.memory.nether.arrival.leftAt -= 17000
  assert.notEqual((await stepNether(ctx)).reason, 'ゲートの外で再使用できるまで待機しています')
  assert.equal(ctx.memory.nether.arrival.cleared, true)
})

// A wither skeleton close by is the fight's, not a reason for 650 m of tunnel and a kit judged again.
test('a wither skeleton within five blocks sends the Bot home only while it has no tunnel of its own', async () => {
  const withSkeleton = () => {
    const ctx = fixture('nether', { cooked_beef: 16 })
    ctx.runtime.host().entities.applyPacket('add_entity', { runtime_id: 9n, unique_id: -9n, entity_type: 'minecraft:wither_skeleton', position: { x: 5.5, y: 60, z: 0.5 } })
    ctx.memory.nether.fortress = { x: 3, y: 60, z: 0 }
    ctx.memory.nether.blazeSite = { x: 3, y: 60, z: 0 }
    return ctx
  }
  const bare = withSkeleton()
  await stepNether(bare)
  assert.equal(bare.memory.nether.returning, 'supplies')
  const dug = withSkeleton()
  dug.memory.nether.fortressTunnel = { v: 4, goal: { x: 3, z: 0 }, done: true, dug: Array.from({ length: 40 }, (_, i) => `${-i - 3},60,0`) }
  await stepNether(dug)
  assert.equal(dug.memory.nether.returning ?? null, null)
})

// The mark for the walk back stayed until the overworld: healed on the way, the Bot still walked out through the gate.
test('a walk back begun for health is let go once the health is back; one for food is not', async () => {
  const healed = fixture('nether', { cooked_beef: 16 })
  const said = []
  healed.log = line => said.push(line)
  Object.assign(healed.memory.nether, { returning: 'supplies', returningFor: 'health', fortress: { x: 3, y: 60, z: 0 }, blazeSite: { x: 3, y: 60, z: 0 } })
  await stepNether(healed)
  assert.equal(healed.memory.nether.returning, null)
  assert.equal(healed.memory.nether.returningFor, undefined)
  assert.match(said.join('\n'), /体力が 20 まで戻ったため、ゲートへは戻らずネザーの作業を続けます/)

  const hurt = fixture('nether', { cooked_beef: 16 })
  const raw = hurt.runtime.raw
  hurt.runtime.raw = () => ({ ...raw(), health: 14 })
  Object.assign(hurt.memory.nether, { returning: 'supplies', returningFor: 'health' })
  await stepNether(hurt)
  assert.equal(hurt.memory.nether.returning, 'supplies', 'still hurt: the walk back goes on')

  const hungry = fixture('nether', { carrot: 2 })
  Object.assign(hungry.memory.nether, { returning: 'supplies', returningFor: 'health' })
  await stepNether(hungry)
  assert.equal(hungry.memory.nether.returning, 'supplies', 'food under the line is its own reason')

  const forFood = fixture('nether', { cooked_beef: 16 })
  Object.assign(forFood.memory.nether, { returning: 'supplies' })
  await stepNether(forFood)
  assert.equal(forFood.memory.nether.returning, 'supplies', 'a return not begun for health is kept')
})

// Live 2026-12-10 05:23:29 JST: a kit committed for a way back in was done with no gold boots carried, the waiver was
// refused, and the step stood on 「金のブーツを装備枠で確認しています」 by the gate with nothing making the boots.
test('gold boots that are owed and not carried are asked of the supplies, not waited for at the armour slot', async () => {
  const ctx = fixture('overworld')
  ctx.memory.nether.roundTrip = false
  ctx.runtime.armor = () => ({ known: true, worn: [] })
  const asked = []
  let equips = 0
  ctx.operations = { armor: { equipBest: async () => { equips++ } } }
  ctx.supplies.acquire = async (name, count) => { asked.push([name, count]); return { done: false, reason: 'golden_boots を用意しています' } }
  const result = await stepNether(ctx)
  assert.equal(result.done, false)
  assert.deepEqual(asked, [['golden_boots', 1]])
  assert.equal(equips, 0)
  assert.match(result.reason, /golden_boots を用意しています/)
})
