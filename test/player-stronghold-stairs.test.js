'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createDragonStronghold } = require('../src/modes/dragon-stronghold')
const { observedScope } = require('../src/movement/server-position-verifier')
const { stairPoint, surveyStair, excavate } = require('../src/modes/stronghold/portal-stairs')
const { frames } = require('../src/modes/dragon-stronghold-navigation')
const key = p => [p.x, p.y, p.z].join(',')
const block = name => ({ known: true, name: 'minecraft:' + name, boundingBox: name === 'air' ? 'empty' : 'block', runtimeId: 17, extra: [] })

function scene (depth = 27) {
  const portal = { x: 5, y: 65 - depth, z: 2 }
  const s = { kitReady: true, departed: true, triangulated: true, portal }
  const memory = { stage: 'stronghold', stronghold: s }
  let feet = { x: 2.5, y: 65, z: 1.5 }
  const state = { profile: 'test', realm: { id: 'r' }, phase: 'spawned', dimension: 'overworld', health: 20, lifecycle: { deathId: 0 },
    connectionId: 's', runtimeEntityId: '1', startedAt: 'a', heldItem: { name: 'minecraft:torch' } }
  const edits = new Map(frames(portal).map(p => [key(p), block('end_portal_frame')]))
  const items = [{ name: 'minecraft:stone_pickaxe', count: 1, slot: 0, durabilityRemaining: 100 },
    { name: 'minecraft:torch', count: 20, slot: 1 }, { name: 'minecraft:ender_eye', count: 13, slot: 2 }]
  const getBlock = (x, y, z) => edits.get(key({ x, y, z })) ?? block(y > 64 ? 'air' : y === 64 ? 'mycelium'
    : y === portal.y + 4 ? 'stone_bricks' : y < 52 ? 'packed_ice' : 'stone')
  const digs = [], stands = []
  const ctx = {
    getFeet: () => ({ ...feet }), where: () => ({ ...feet, y: feet.y + 1.62 }), shared: { dragonSurfaceTrip: true },
    getBlock, memory, cancelled: () => false, log: () => {}, now: () => Date.now(),
    runtime: { mineState: () => state, raw: () => state, inventory: () => ({ known: true, items }),
      mineConfirmPosition: async (at, opts) => ({ kind: 'server_position_volume', radius: opts.radius, scope: observedScope(state),
        feet: at, serverConfirmed: true, requestId: 'probe', receivedAt: Date.now() }) },
    operations: { quarry: { travelStatus: () => ({ busy: false }) } },
    hands: {
      canMine: () => true, pick: async () => true,
      mine: async p => { digs.push({ ...p, old: getBlock(p.x, p.y, p.z).name }); edits.set(key(p), block('air')); return true },
      walk: async at => {
        const x = Math.floor(at.x), z = Math.floor(at.z)
        if (getBlock(x, at.y - 1, z).boundingBox !== 'block' || [0, 1].some(i => getBlock(x, at.y + i, z).name !== 'minecraft:air')) return false
        feet = { ...at }; stands.push(feet); return true
      },
      approach: async () => false
    }
  }
  const dragon = createDragonStronghold(ctx)
  return { ctx, s, state, digs, stands, edits, items, step: () => dragon.step(memory) }
}

test('the stronghold step cuts one staircase to the roof from a verified ring, preserving all treads, eyes and frames', async () => {
  const f = scene()
  for (let i = 0; i < 160 && f.ctx.getFeet().y > f.s.portal.y + 5; i++) await f.step()
  assert.equal(f.ctx.getFeet().y, f.s.portal.y + 5)
  assert.ok(f.digs.some(d => d.old === 'minecraft:mycelium'))
  assert.ok(f.digs.some(d => d.old === 'minecraft:packed_ice'))
  for (const at of f.stands) {
    const x = Math.floor(at.x), z = Math.floor(at.z)
    assert.equal(f.ctx.getBlock(x, at.y - 1, z).boundingBox, 'block', key(at))
    for (const dy of [0, 1, 2]) assert.equal(f.ctx.getBlock(x, at.y + dy, z).name, 'minecraft:air', key(at))
  }
  assert.equal(f.items[2].count, 13)
  for (const p of frames(f.s.portal)) assert.equal(f.ctx.getBlock(p.x, p.y, p.z).name, 'minecraft:end_portal_frame')
})

async function room () {
  const f = scene(102), { ctx, s, edits } = f, p = s.portal
  const plan = s.stair = { x: p.x + 3, z: p.z + 2, phase: 2, turn: -1, bottom: -32, top: 65, portal: key(p), level: -32, roof: true }
  const base = stairPoint(plan, plan.bottom)
  for (let x = 0; x <= 11; x++) for (let z = 0; z <= 11; z++) for (let y = -40; y <= -29; y++) {
    const id = key({ x: x + p.x, y, z: z + p.z })
    if (edits.has(id)) continue
    const wall = x === 5 || z === 5
    const name = x > 5 || z > 5 || y > -33 ? 'deepslate' : wall || y === -40 || y >= -34 ? 'stone_bricks'
      : y === -39 && x < 2 && z < 2 ? 'lava' : 'air'
    edits.set(id, block(name))
  }
  for (const dy of [0, 1, 2]) edits.set(key({ ...base, y: base.y + dy }), block('air'))
  assert.equal(await ctx.hands.walk({ ...base, x: base.x + 0.5, z: base.z + 0.5 }), true)
  return f
}

test('the roof route enters a hollow room on actual brick treads without mining frames or dropping through the ceiling', async () => {
  const f = await room()
  for (let n = 0; n < 40 && !f.s.stair.entered; n++) await f.step()
  assert.equal(f.s.stair.level, -39)
  assert.equal(f.s.stair.entered, true)
  assert.ok(f.digs.some(d => d.accessPreparation === 'stronghold_access' && d.expectedName === d.old && d.expectedRuntimeId === 17))
  assert.ok(f.digs.every(d => d.travelStep && ['minecraft:stone_bricks', 'minecraft:deepslate'].includes(d.old)))
  for (const [i, p] of f.s.stair.side.entries()) {
    assert.equal(p.y, -32 - i)
    assert.equal(f.ctx.getBlock(p.x, p.y - 1, p.z).boundingBox, 'block')
    assert.equal(f.ctx.getBlock(p.x, p.y, p.z).name, 'minecraft:air')
  }
})

test('a changed wall or a missing server landing proof prevents starting a room step', async () => {
  for (const type of ['lava', 'infested_stone_bricks', 'unknown', 'position']) {
    const f = await room()
    const route = require('../src/modes/stronghold/portal-stairs').sideRoute(f.ctx.getBlock, f.s.stair, f.s.portal)
    f.s.stair.side = route
    if (type === 'position') f.ctx.runtime.mineConfirmPosition = async () => null
    else f.edits.set(key(route[1]), type === 'unknown' ? { known: false } : block(type))
    await f.step()
    assert.equal(f.digs.length, 0)
    assert.equal(f.ctx.getFeet().y, -32)
  }
})

test('an unobserved or hazardous layer, no support, a protected block or absent frame cannot authorize a proposed shaft', async () => {
  for (const what of ['water', 'lava', 'air', 'unknown', 'protected', 'frame']) {
    const f = scene()
    const get = f.ctx.getBlock
    f.ctx.getBlock = (x, y, z) => {
      if (what === 'frame') return y === f.s.portal.y ? block('air') : get(x, y, z)
      if (y !== 55) return get(x, y, z)
      if (what === 'unknown') return { known: false }
      if (what === 'protected') return { ...block('stone'), protected: true }
      return block(what)
    }
    assert.equal(await surveyStair(f.ctx, f.s.portal), null, what)
  }
})

test('a changed layer, unacknowledged break or lost position proof never advances a step', async () => {
  for (const issue of ['unknown', 'wrongLife', 'noReceipt', 'threat']) {
    const f = scene(), plan = await surveyStair(f.ctx, f.s.portal)
    assert.ok(plan)
    f.s.stair = plan
    const start = stairPoint(plan, plan.top)
    await f.ctx.hands.walk({ x: start.x + 0.5, y: start.y, z: start.z + 0.5 })
    const before = f.stands.length, next = stairPoint(plan, plan.top - 1)
    if (issue === 'unknown') f.edits.set(key(next), { known: false })
    if (issue === 'wrongLife') f.ctx.runtime.mineConfirmPosition = async () => { f.state.lifecycle.deathId++; return null }
    if (issue === 'noReceipt') f.ctx.hands.mine = async () => true
    if (issue === 'threat') f.ctx.runtime.combatOwns = () => true
    await excavate(f.ctx, f.s)
    assert.equal(f.stands.length, before, issue)
    assert.equal(f.digs.length, 0, issue)
    assert.equal(f.ctx.getFeet().y, plan.top)
  }
})

test('a confirmed portal descent only considers local room, not an apparently nearby point back on the surface', () => {
  const { gallery, localCells } = require('../src/modes/stronghold/stair-room')
  const f = scene(100)
  const { ctx, s, items } = f
  s.stair = { x: 0, z: 0, top: 70, bottom: -30, phase: 0, turn: 1 }
  const start = { x: 0.5, y: 56, z: 0.5 }
  const end = { x: -4, y: 56, z: 0 }
  ctx.cells = () => new Map([['above', { x: -4, y: 70, z: 0 }], ['below', { x: -5, y: 55, z: 0 }]])
  assert.deepEqual([...localCells(ctx, start).keys()], ['below'])
  ctx.hands.block = ctx.getBlock
  while (items.length < 36) items.push({ name: 'minecraft:potion', count: 1, slot: items.length })
  assert.equal(gallery(ctx, start, end), true)
  assert.equal(gallery(ctx, start, { ...end, x: 4 }), false, 'never through another stair column')
  for (const b of [block('water'), block('air'), block('coal_ore'), { known: false }, { ...block('stone'), protected: true }]) {
    f.edits.set('-2,56,1', b)
    assert.equal(gallery(ctx, start, end), false)
  }
  f.edits.clear()
  s.stair.gallery = end
  assert.equal(gallery(ctx, start, end), false)
})

test('unneeded rock can be broken with a non-tool stack held, without crediting drops or wearing a pick', async () => {
  const f = scene(100), { ctx, s } = f
  s.stair = { x: 0, z: 0, top: 65, bottom: -30, phase: 0, turn: 1, portal: key(s.portal) }
  const step = stairPoint(s.stair, 65)
  await ctx.hands.walk({ ...step, x: step.x + 0.5, z: step.z + 0.5 })
  f.items.push({ name: 'minecraft:cobblestone', count: 50, slot: 3 })
  let digs = 0
  ctx.operations.inventory = { equip: async slot => { f.state.heldItem = f.items[slot]; return { phase: 'completed' } } }
  ctx.sleep = async () => {}
  ctx.hands.canDig = () => true
  ctx.hands.dig = async p => { digs++; f.edits.set(key(p), block('air')); return true }
  for (let i = 0; i < 9; i++) await excavate(ctx, s)
  assert.ok(digs > 0)
  assert.equal(f.items[0].durabilityRemaining, 100)
  assert.equal(f.items.at(-1).count, 50)
})

function frozenSurface (f, cover, ground = block('grass_block')) {
  for (let x = -6; x <= 12; x++) for (let z = -7; z <= 10; z++) {
    f.edits.set([x, 65, z].join(','), cover)
    f.edits.set([x, 64, z].join(','), ground)
  }
}
const snowLayer = height => ({ ...block('snow_layer'), boundingBox: 'empty', properties: { covered_bit: 0, height } })

test('a snowy slope starts the verified staircase on a flat layer and clears the next layer before its soil', async () => {
  const f = scene()
  frozenSurface(f, snowLayer(1))
  f.edits.set('2,65,1', snowLayer(0))
  await excavate(f.ctx, f.s)
  assert.ok(f.s.stair)
  assert.deepEqual(stairPoint(f.s.stair, f.s.stair.top), { x: 2, y: 65, z: 1 })
  for (let i = 0; i < 4 && f.ctx.getFeet().y === 65; i++) await excavate(f.ctx, f.s)
  assert.deepEqual(f.digs.map(d => d.old), ['minecraft:snow_layer', 'minecraft:grass_block'])
  assert.equal(f.ctx.getFeet().y, 64)
  assert.ok(f.digs.every(d => d.travelStep && !(d.x === 2 && d.z === 1)))
})

test('a solid natural snow step uses the existing travel mining guard and rechecks the received block', async () => {
  const f = scene()
  frozenSurface(f, block('air'), block('snow'))
  await excavate(f.ctx, f.s)
  assert.ok(f.s.stair)
  for (let i = 0; i < 3 && !f.digs.length; i++) await excavate(f.ctx, f.s)
  assert.equal(f.digs[0].old, 'minecraft:snow')
  assert.equal(f.digs[0].accessPreparation, 'travel_snow')
  assert.equal(f.digs[0].expectedRuntimeId, 17)
  assert.equal(f.digs[0].expectedName, 'minecraft:snow')
})

test('powder, raised or uncertain snow and protected ground are never a planned stair landing', async () => {
  for (const cover of [block('powder_snow'), snowLayer(2), snowLayer(undefined), { ...snowLayer(0), extra: ['water'] },
    { ...snowLayer(0), properties: { covered_bit: 1, height: 0 } }, { ...snowLayer(0), protected: true }]) {
    const f = scene()
    frozenSurface(f, cover)
    assert.equal(await surveyStair(f.ctx, f.s.portal), null)
  }
  for (const ground of [block('powder_snow'), { ...block('snow'), protected: true }, { ...block('snow'), runtimeId: null }]) {
    const f = scene()
    frozenSurface(f, block('air'), ground)
    assert.equal(await surveyStair(f.ctx, f.s.portal), null)
  }
})
