'use strict'

// Production home adoption, upper-mine controller, ladder/segment work,
// received navigation physics and ordinary home storage. Only the server
// peer supplies block, position, spawn and inventory/container receipts.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createMineWorld } = require('./helpers/branch-mine-world')
const model = require('../src/modes/house/waterguard-blueprint')
const starter = require('../src/modes/house/waterguard-starter-blueprint')
const { accessLayout, waterguardRoom } = require('../src/modes/house/waterguard-access')
const { runWaterguard } = require('../src/modes/house/waterguard-runtime')
const { houseFile, loadHouseSync } = require('../src/modes/house/house-build')
const { chestPairs } = require('../src/modes/house/house-large-chests')
const { bedOf, chestOf } = require('../src/modes/house/house-spawn')
const { openDoor } = require('../src/modes/house/house-door')
const { leaveHouse } = require('../src/modes/house/house-exit')
const { earlyObjective } = require('../src/modes/dragon-early')
const { requestMine } = require('../src/modes/mining/mine-controller')
const { insideMine } = require('../src/modes/mining/mine-location')
const { mineSteps, stepCells } = require('../src/modes/mining/mine-geometry')
const { approachHome } = require('../src/modes/dragon-early-home')
const { createOpenStand } = require('../src/modes/open-stand')
const { createWaterguardApproach } = require('../src/modes/house/waterguard-approach')
const { facility } = require('../src/modes/house/house-facilities')
const { createWaterguardChestEvidence } = require('../src/modes/house/waterguard-chest-evidence')
const { createContainerPorts } = require('../src/modes/return/container-ports')
const { createMinePorts } = require('../src/modes/mining/mine-ports')
const { openAccess } = require('../src/actions/open-face')

test('with zero iron a registered dry home allows first branch ore, shaft return and confirmed deposit in the retained chest', async t => {
  const origin = { x: -30, y: 69, z: -4, rotation: 0, blueprint: model.ID, constructionStage: 'starter' }
  const homePairs = chestPairs(origin).map((pair, index) => ({ id: `starter-home:${index}`, positions: pair.map(step => step.position) }))
  const w = createMineWorld(t, { extraChestPairs: homePairs }), steps = starter.plan(origin).placements
  for (const step of model.plan(origin).floor) w.put(step.position, 'air')
  for (const step of steps) for (const cell of step.expectedCells) w.put(cell.position, cell.nativeItem.replace(/^minecraft:/, ''), model.propertiesFor(cell))
  for (const item of w.items) if (item.name.includes('iron')) item.count = 0
  w.give('stone_sword')
  const layout = accessLayout(origin), bed = bedOf(origin), clicks = []
  const evidence = createWaterguardChestEvidence({ getScope: () => w.raw.connectionId, getBlock: w.getBlock })
  const allPairs = [...homePairs, ...w.plan.storage.flatMap(room => room.pairs)]
  const receivePair = pair => {
    if (!pair.positions.every(at => w.getBlock(at.x, at.y, at.z).name === 'minecraft:chest')) return
    for (const at of pair.positions) {
      const mate = pair.positions.find(other => other.x !== at.x || other.z !== at.z)
      evidence.applyPacket('block_entity_data', { position: at, nbt: { id: 'Chest', ...at, pairx: mate.x, pairz: mate.z } })
    }
  }
  for (const pair of homePairs) receivePair(pair)
  const place = w.ctx.operations.interactions.placeHouseBlock
  Object.assign(w.ctx.operations.interactions, {
    chestPair: evidence.pairAt,
    previewOpenChest: position => { const failed = openAccess(p => w.getBlock(p.x, p.y, p.z), { ...w.feet(), y: w.feet().y + 1.62 }, position); return failed ? { ready: false, code: failed.code } : { ready: true } },
    placeHouseBlock: async request => { await place(request); for (const pair of allPairs) receivePair(pair) },
    useDoor: async at => {
      const received = w.getBlock(at.x, at.y, at.z), open = ![true, 1].includes(received.properties.open_bit)
      assert.deepEqual(at, layout.outer.step.position)
      assert.ok(Math.hypot(at.x + 0.5 - w.feet().x, at.z + 0.5 - w.feet().z) < 3)
      clicks.push(open)
      w.put(at, received.name.replace(/^minecraft:/, ''), { ...received.properties, open_bit: Number(open) })
      return true
    },
    previewUseBed: () => ({ ready: Math.hypot(bed.x + 0.5 - w.feet().x, bed.y - w.feet().y, bed.z + 0.5 - w.feet().z) <= 3 }),
    useBed: async at => {
      assert.deepEqual(at, bed)
      assert.equal(waterguardRoom(origin, w.feet()), true)
      w.ctx.shared.lastSpawnSet = { type: 'player', dimension: 0, position: { ...at }, at: w.ctx.now() }
    }, wakeBed: async () => {}
  })
  w.ctx.operations.quarry = { travelStatus: () => ({ busy: false }) }
  const containers = createContainerPorts({ operations: w.ctx.operations, getBlock: w.getBlock, getFeet: w.feet, getInventory: () => w.inv, now: w.ctx.now, sleep: w.ctx.sleep })
  w.ctx.house = { inspectChest: containers.inspect, chestPair: evidence.pairAt, useBlock: async () => { throw new Error('No bucket or iron-door button exists yet') } }
  w.ctx.minePorts = createMinePorts(w.ctx)
  const state = { version: 1, blueprint: model.ID, hash: model.HASH, origin, operational: false, adopted: false, done: false, verifiedPairs: [], failures: {}, confirmedActions: 0, wasAway: true }
  w.ctx.memory.early.waterguard = state
  Object.assign(w.ctx.shared, { waterguardAutoBuild: true, playerDiamondFirst: true })
  w.ctx.runtime.armor = () => []
  w.setFeet(layout.approach)
  let ready
  for (let tick = 0; tick < 5 && !state.starter?.ready; tick++) ready = await runWaterguard(w.ctx)
  assert.equal(ready?.code, 'WATERGUARD_STARTER_READY', JSON.stringify({ ready, feet: w.feet(), last: w.lines.slice(-3) }))
  assert.equal(state.verifiedPairs.length, 2, 'both initial double chests have received pair entities and complete 54-slot windows')
  assert.equal(w.ctx.memory.early.spawnReady, true)
  assert.deepEqual(w.ctx.shared.playerBase, chestOf(origin))
  assert.deepEqual(loadHouseSync(houseFile(w.ctx.root)).origin, origin, 'the first return destination survives restart with its wooden-door stage')
  const objective = earlyObjective({ inventory: w.inv, worn: [], house: w.ctx.shared.playerHouse, memory: w.ctx.memory, waterguardAutoBuild: true, diamondFirst: true })
  assert.equal(objective.id, 'diamond_kit', 'the operational initial home releases mining/supply work before iron and permanent defenses')
  assert.equal(w.items.some(item => item.count > 0 && /iron|bucket/.test(item.name)), false)

  const construction = createWaterguardApproach(w.ctx, origin), [roofX, roofY, roofZ] = starter.BLUEPRINT.access.construction_stairs.path.at(-1)
  const roof = { x: origin.x + roofX, y: origin.y + roofY, z: origin.z + roofZ }
  assert.equal(await construction.go(roof), true, 'ordinary physics reaches the dry roof by the received exterior block staircase')
  assert.equal(waterguardRoom(origin, w.feet()), false)
  assert.equal(await construction.go(layout.inner.inside), true, 'the same construction route descends outside and returns through the wooden door')

  const access = { origin, getBlock: w.getBlock, getFeet: w.feet, walk: w.ctx.hands.walk, useDoor: w.ctx.operations.interactions.useDoor, now: w.ctx.now, sleep: w.ctx.sleep }
  assert.equal(await leaveHouse({ house: w.ctx.shared.playerHouse, ...access, door: options => openDoor({ ...access, ...options }) }), true)
  // Two ordinary, physics-checked walks bridge the outside home/mine path.
  assert.equal(await w.ctx.hands.walk({ x: -7.5, y: 70, z: 5.5 }), true)
  assert.equal(await w.ctx.hands.walk(w.plan.shaft.approach), true)
  const branchSteps = mineSteps(w.plan, { layer: 'upper' }), targetStep = branchSteps.filter(step => step.kind === 'main')[1]
  const cell = stepCells(w.plan, targetStep).clear.findLast(cell => cell.y === 66)
  w.put(cell, 'iron_ore')
  let result, entered = false
  for (let tick = 0; tick < 120; tick++) {
    result = await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 1, requester: 'starter-upgrade' })
    entered ||= insideMine(w.ctx, w.branch)
    if (insideMine(w.ctx, w.branch)) assert.equal(await runWaterguard(w.ctx), null, 'the actual automatic builder yields while the first upper mine owns the received shaft')
    if (result.done) break
    assert.ok(['partial', 'completed'].includes(result.result?.status), JSON.stringify({ result, feet: w.feet(), last: w.lines.slice(-2) }))
  }
  assert.equal(result.done, true, JSON.stringify(result))
  assert.equal(entered, true)
  assert.ok(w.digs.some(row => row.name === 'minecraft:iron_ore'))
  assert.ok(w.branch.progress.upper.cursor > branchSteps.indexOf(targetStep))
  assert.equal(w.branch.segmentTask, undefined, 'the active segment was floored and lit before returning')
  assert.equal(w.feet().y, 70)
  assert.ok(w.climbs.some(climb => climb.to.y === 70))
  assert.equal(w.items.filter(item => item.name === 'minecraft:raw_iron').reduce((sum, item) => sum + item.count, 0), 1)

  let stored
  for (let tick = 0; tick < 4; tick++) {
    stored = await w.ctx.minePorts.storage.depositHome()
    if (stored.status === 'completed') break
  }
  assert.equal(stored.code, 'MINE_HOME_CARGO_STORED', JSON.stringify({ stored, feet: w.feet(), last: w.lines.slice(-4) }))
  assert.equal(waterguardRoom(origin, w.feet()), true)
  assert.ok(w.boxes.get('starter-home:0').some(slot => slot.name === 'minecraft:raw_iron' && slot.count === 1), 'received home container contents hold the first mined iron')
  assert.equal(w.items.filter(item => item.name === 'minecraft:raw_iron').reduce((sum, item) => sum + item.count, 0), 0)
  assert.deepEqual(w.ctx.shared.playerHouse.origin, origin)
  assert.equal(w.ctx.shared.playerHouse.done, false, 'the permanent base is still pending while the home already works')
  assert.equal(clicks.at(-1), false)
  const furnace = facility(w.getBlock, origin, 'furnace')
  assert.equal(furnace.state, 'standing')
  const stand = createOpenStand({ getBlock: w.getBlock, getFeet: w.feet, walk: w.ctx.hands.walk })
  assert.equal(await approachHome(w.ctx, furnace.at, { open: true }), true)
  assert.equal(stand.here(furnace.at), true, 'the same dry home also offers a real visible furnace stand for smelting')
})
