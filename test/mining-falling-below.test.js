'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createMining } = require('../src/actions/mining')

function fixture ({ logAllowance = () => false } = {}) {
  const state = { phase: 'spawned', dimension: 'overworld', gameMode: 'survival', position: { x: 0.5, y: 66.62, z: 0.5 }, health: 20, inventory: { known: true, items: [] }, selectedSlot: null, heldItem: null }
  const blocks = new Map()
  // A torch is received with an empty bounding box: the general aim passes through it.
  const set = (p, name) => blocks.set(`${p.x},${p.y},${p.z}`, { known: true, name: `minecraft:${name}`, runtimeId: 1, boundingBox: name === 'torch' ? 'empty' : 'block', extra: [] })
  const setRaw = (p, b) => blocks.set(`${p.x},${p.y},${p.z}`, b)
  const target = { x: 1, y: 65, z: 0 }
  set({ x: 0, y: 64, z: 0 }, 'stone'); set(target, 'dirt')
  const world = { getBlock: (x, y, z) => blocks.get(`${x},${y},${z}`) ?? { known: true, name: 'minecraft:air', runtimeId: 0, extra: [] } }
  const sneak = []
  const input = { lookAt () {}, start () {}, stop () {}, sendAction () {}, setStationarySneak (v) { sneak.push(v) }, stats: () => ({ running: false }) }
  return { mining: createMining({ getState: () => state, world, getInput: () => input, blockTimeoutMs: 120, logAllowance }), set, setRaw, target, state, sneak }
}

test('shaft descent removes only the very top gravel with a continuous dry column and known solid foundation', () => {
  const f = fixture(), at = y => ({ x: 0, y, z: 0 })
  for (let y = 61; y <= 64; y++) f.set(at(y), 'gravel')
  f.set(at(60), 'stone')
  const p = { ...at(64), expectedName: 'minecraft:gravel', expectedRuntimeId: 1, accessPreparation: 'shaft_descent' }
  const preview = () => f.mining.preview([p])
  assert.equal(preview().ready, true, JSON.stringify(preview().errors))
  f.set(at(64), 'dirt')
  assert.equal(f.mining.preview([{ ...p, expectedName: 'minecraft:dirt' }]).ready, true, 'the first cut leading onto gravel')
  f.set(at(64), 'gravel')
  assert.equal(f.mining.preview([at(64)]).ready, false, 'no change to ordinary mining')
  f.set(at(65), 'gravel')
  assert.equal(preview().ready, false, 'never undermine overhead gravel')
  f.setRaw(at(65), { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] })
  for (const name of ['air', 'water', 'lava', 'suspicious_gravel', 'sand', 'stone_slab']) {
    f.set(at(60), name)
    assert.equal(preview().ready, false, name)
  }
  f.setRaw(at(60), { known: false })
  assert.equal(preview().ready, false)
  for (const flag of [{ extra: [{ name: 'minecraft:water' }] }, { protected: true }, { natural: false }]) {
    f.setRaw(at(60), { known: true, name: 'minecraft:stone', boundingBox: 'block', extra: [], ...flag })
    assert.equal(preview().ready, false)
  }
  for (let y = 57; y <= 60; y++) f.set(at(y), 'gravel')
  f.set(at(56), 'stone')
  assert.equal(preview().ready, false, 'no unbounded descent on a tall gravel stack')
  f.set(at(60), 'stone')
  f.set({ ...at(64), z: 1 }, 'water')
  assert.equal(preview().ready, false)
})

test('the second gravel step sees the next face past the received ladder plate, only while the wall is supported', () => {
  const f = fixture()
  const p = { x: 0, y: 64, z: 0, expectedName: 'minecraft:gravel', expectedRuntimeId: 1, accessPreparation: 'shaft_descent' }
  for (const z of [-1, 0]) for (let y = 62; y <= 65; y++) f.set({ x: 0, y, z }, y === 62 ? 'stone' : 'gravel')
  f.set({ x: 0, y: 66, z: -1 }, 'stone')
  for (const y of [65, 66]) f.setRaw({ x: 0, y, z: 0 }, { known: true, name: 'minecraft:ladder', boundingBox: 'empty', properties: { facing_direction: 3 }, extra: [] })
  const preview = () => f.mining.preview([p])
  assert.equal(preview().ready, true, JSON.stringify(preview().errors))
  f.setRaw({ x: 0, y: 62, z: -1 }, { known: false })
  assert.equal(preview().ready, false)
})

test('gravel directly below the target does not refuse it; gravel beside or above still does', () => {
  const below = fixture(); below.set({ x: 1, y: 64, z: 0 }, 'gravel')
  assert.equal(below.mining.preview([below.target]).ready, true, JSON.stringify(below.mining.preview([below.target]).errors))
  const beside = fixture(); beside.set({ x: 1, y: 65, z: 1 }, 'gravel')
  assert.equal(beside.mining.preview([beside.target]).ready, false)
  const above = fixture(); above.set({ x: 1, y: 66, z: 0 }, 'gravel')
  assert.equal(above.mining.preview([above.target]).ready, false)
  const lava = fixture(); lava.set({ x: 1, y: 64, z: 0 }, 'lava')
  assert.equal(lava.mining.preview([lava.target]).ready, false, 'a liquid below still refuses')
})

test('gravel beside the target that rests on a received solid block does not refuse it', () => {
  const rested = fixture(); rested.set({ x: 1, y: 65, z: 1 }, 'gravel'); rested.set({ x: 1, y: 64, z: 1 }, 'stone')
  assert.equal(rested.mining.preview([rested.target]).ready, true, JSON.stringify(rested.mining.preview([rested.target]).errors))
  const stacked = fixture(); stacked.set({ x: 1, y: 65, z: 1 }, 'gravel'); stacked.set({ x: 1, y: 64, z: 1 }, 'gravel')
  assert.equal(stacked.mining.preview([stacked.target]).ready, false, 'gravel on gravel over air still refuses')
  const stackedSupported = fixture(); stackedSupported.set({ x: 1, y: 65, z: 1 }, 'gravel'); stackedSupported.set({ x: 1, y: 64, z: 1 }, 'gravel'); stackedSupported.set({ x: 1, y: 63, z: 1 }, 'stone')
  assert.equal(stackedSupported.mining.preview([stackedSupported.target]).ready, true, 'gravel column resting on solid stone beside the target stays put')
  const wet = fixture(); wet.set({ x: 1, y: 65, z: 1 }, 'water'); wet.set({ x: 1, y: 64, z: 1 }, 'stone')
  assert.equal(wet.mining.preview([wet.target]).ready, false, 'a liquid beside still refuses')
})

test('plain rock may be dug by hand on request; ore and an ordinary request still need the pickaxe', () => {
  const rock = fixture(); rock.set(rock.target, 'stone')
  assert.equal(rock.mining.preview([rock.target]).ready, false)
  assert.equal(rock.mining.preview([{ ...rock.target, accessPreparation: 'hand_dig' }]).ready, true)
  const ore = fixture(); ore.set(ore.target, 'iron_ore')
  assert.equal(ore.mining.preview([{ ...ore.target, accessPreparation: 'hand_dig' }]).ready, false)
})

// Live 2026-12-11 15:40:54 JST on: no pickaxe and no cobblestone in the nether, every step home refused.
test('the nether\'s netherrack may be dug by hand on request; a plain request still needs the pickaxe', () => {
  const rack = fixture(); rack.state.dimension = 'nether'; rack.set(rack.target, 'netherrack')
  assert.equal(rack.mining.preview([rack.target]).ready, false)
  const hand = rack.mining.preview([{ ...rack.target, accessPreparation: 'hand_dig' }])
  assert.equal(hand.ready, true, JSON.stringify(hand.errors))
  const quartz = fixture(); quartz.state.dimension = 'nether'; quartz.set(quartz.target, 'nether_quartz_ore')
  assert.equal(quartz.mining.preview([{ ...quartz.target, accessPreparation: 'hand_dig' }]).ready, false)
})

test('the starter house door may be taken down on request; an iron door, another block or a plain request may not', () => {
  const door = fixture(); door.set(door.target, 'oak_door')
  assert.equal(door.mining.preview([door.target]).ready, false)
  const ok = door.mining.preview([{ ...door.target, accessPreparation: 'house_door', expectedName: 'minecraft:oak_door' }])
  assert.equal(ok.ready, true, JSON.stringify(ok.errors))
  assert.equal(door.mining.preview([{ ...door.target, accessPreparation: 'house_door', expectedName: 'minecraft:birch_door' }]).ready, false)
  const iron = fixture(); iron.set(iron.target, 'iron_door')
  assert.throws(() => iron.mining.preview([{ ...iron.target, accessPreparation: 'house_door', expectedName: 'minecraft:iron_door' }]), /wooden door/)
  const rock = fixture(); rock.set(rock.target, 'stone')
  assert.equal(rock.mining.preview([{ ...rock.target, accessPreparation: 'house_door', expectedName: 'minecraft:oak_door' }]).ready, false)
})

// Live 2026-11-17: the house's glass sand was never dug; every plan was refused
// 「このブロックは自動採掘の対象外です: sand」.
test('house sand with open air above may be dug on request, beside other sand; sand above or a plain request may not', () => {
  const beach = fixture(); beach.set(beach.target, 'sand'); beach.set({ x: 1, y: 64, z: 0 }, 'sand'); beach.set({ x: 2, y: 65, z: 0 }, 'sand'); beach.set({ x: 2, y: 64, z: 0 }, 'sand')
  assert.equal(beach.mining.preview([beach.target]).ready, false)
  const ok = beach.mining.preview([{ ...beach.target, accessPreparation: 'house_sand' }])
  assert.equal(ok.ready, true, JSON.stringify(ok.errors))
  const red = fixture(); red.set(red.target, 'red_sand')
  assert.equal(red.mining.preview([{ ...red.target, accessPreparation: 'house_sand' }]).ready, true)
  const buried = fixture(); buried.set(buried.target, 'sand'); buried.set({ x: 1, y: 66, z: 0 }, 'sand')
  assert.equal(buried.mining.preview([{ ...buried.target, accessPreparation: 'house_sand' }]).ready, false, 'sand above still refuses')
  const gravel = fixture(); gravel.set(gravel.target, 'gravel')
  assert.equal(gravel.mining.preview([{ ...gravel.target, accessPreparation: 'house_sand' }]).ready, false)
  // Top-exposed mine gravel may be cleared top-down on explicit mine_gravel request, while gravel above still refuses.
  assert.equal(gravel.mining.preview([{ ...gravel.target, accessPreparation: 'mine_gravel' }]).ready, true)
  gravel.set({ x: 1, y: 66, z: 0 }, 'gravel')
  assert.equal(gravel.mining.preview([{ ...gravel.target, accessPreparation: 'mine_gravel' }]).ready, false, 'gravel above mine_gravel still refuses')
})

// Live 2026-11-29 22:58-23:04 JST: the Waterguard levelling stood on 「自動採掘の対象外です: short_grass」.
test('levelling a site digs every natural block the quarry digs, and nothing it protects', () => {
  const ask = (name, extra = {}) => { const f = fixture(); f.set(f.target, name); return f.mining.preview([{ ...f.target, accessPreparation: 'site_levelling', expectedName: 'minecraft:' + name, ...extra }]) }
  for (const name of ['short_grass', 'dirt', 'grass_block', 'podzol', 'mycelium', 'clay', 'mud', 'sand', 'red_sand', 'gravel', 'farmland', 'dirt_path', 'snow_layer', 'pumpkin', 'brown_mushroom', 'cactus', 'packed_mud', 'moss_block']) {
    const out = ask(name)
    assert.equal(out.ready, true, name + ': ' + JSON.stringify(out.errors))
  }
  // Rock and ore still need the pickaxe they need anywhere.
  for (const name of ['stone', 'sandstone', 'terracotta', 'iron_ore']) assert.equal(ask(name).ready, false, name)
  for (const name of ['chest', 'crafting_table', 'lantern', 'oak_door', 'mob_spawner', 'bedrock', 'redstone_wire']) assert.equal(ask(name).ready, false, name)
  // A plot's trees go with the plot (live 2026-11-30 00:54 JST: leaf litter stood 「LEAF_HARVEST_DISABLED」), by either request.
  for (const name of ['oak_log', 'oak_leaves', 'leaf_litter', 'azalea', 'mangrove_roots']) { const out = ask(name); assert.equal(out.ready, true, name + ': ' + JSON.stringify(out.errors)) }
  for (const name of ['oak_leaves', 'leaf_litter']) { const f = fixture(); f.set(f.target, name); const out = f.mining.preview([{ ...f.target, accessPreparation: 'tree_access', expectedName: 'minecraft:' + name }]); assert.equal(out.ready, true, name + ': ' + JSON.stringify(out.errors)) }
  const plain = fixture(); plain.set(plain.target, 'oak_leaves')
  assert.equal(plain.mining.preview([plain.target]).ready, false, 'an ordinary request still leaves leaves alone')
  // The block must be the one the caller received, and an ordinary request is as it was.
  const changed = fixture(); changed.set(changed.target, 'sand')
  assert.equal(changed.mining.preview([{ ...changed.target, accessPreparation: 'site_levelling', expectedName: 'minecraft:dirt' }]).ready, false)
  assert.equal(changed.mining.preview([changed.target]).ready, false)
  // Sand beside the cut does not stop it; water beside it does.
  const beside = fixture(); beside.set({ x: 1, y: 65, z: 1 }, 'sand')
  assert.equal(beside.mining.preview([{ ...beside.target, accessPreparation: 'site_levelling', expectedName: 'minecraft:dirt' }]).ready, true)
  const wet = fixture(); wet.set({ x: 1, y: 65, z: 1 }, 'water')
  assert.equal(wet.mining.preview([{ ...wet.target, accessPreparation: 'site_levelling', expectedName: 'minecraft:dirt' }]).ready, false)
})

// Live 2026-11-30 12:33-12:57 JST: the Bot's own torch on the plot's ground held a floor slab of the expansion.
test('levelling takes the Bot\'s own torch off a plot cell when asked for it by name; an ordinary request does not', () => {
  const f = fixture(); f.set(f.target, 'torch')
  const out = f.mining.preview([{ ...f.target, accessPreparation: 'site_levelling', expectedName: 'minecraft:torch' }])
  assert.equal(out.ready, true, JSON.stringify(out.errors))
  assert.equal(f.mining.preview([f.target]).ready, false)
  assert.equal(f.mining.preview([{ ...f.target, accessPreparation: 'site_levelling', expectedName: 'minecraft:lantern' }]).ready, false)
})

// Live 2026-12-01 01:46-02:19 JST: 36 slots taken, stacks of logs at 5, 3 and 1, and every log refused 「持ち物が満杯です。」
test('a full bag takes a block whose drop stacks onto a carried stack, and nothing else', () => {
  const f = fixture()
  f.state.inventory.items = Array.from({ length: 36 }, (_, slot) => ({ slot, name: slot === 0 ? 'minecraft:dirt' : 'minecraft:cobblestone', count: slot === 0 ? 5 : 64 }))
  const first = f.mining.preview([f.target])
  assert.equal((first.errors ?? []).some(e => /満杯/.test(String(e?.message ?? e))), false, JSON.stringify(first.errors))
  f.state.inventory.items[0].count = 64
  const full = f.mining.preview([f.target])
  assert.equal(full.ready, false)
  assert.match(JSON.stringify(full.errors), /満杯/)
})

test('hanging on a ladder, the Bot\'s own dirt right over the head may be cut by levelling; not without the ladder or off the column (live 2026-12-04 00:13 JST)', () => {
  const f = fixture()
  // Feet at 83.51 on a ladder at (0, 83, 0) under an open hatch; dirt at (0, 85, 0).
  f.state.position = { x: 0.5, y: 83.51 + 1.62, z: 0.5 }
  f.set({ x: 0, y: 83, z: 0 }, 'ladder'); f.set({ x: 0, y: 85, z: 0 }, 'dirt'); f.set({ x: 1, y: 85, z: 0 }, 'dirt')
  const cut = at => f.mining.preview([{ ...at, accessPreparation: 'site_levelling', expectedName: 'minecraft:dirt', onLadder: true }])
  const plain = cut({ x: 0, y: 85, z: 0 })
  assert.ok(!plain.errors.some(e => String(e).includes('通常の地面に静止')), JSON.stringify(plain.errors))
  // The eye (85.13) is inside the dirt: its bottom face is aimed, not refused as hidden (live 2026-12-04 00:28 JST).
  assert.equal(plain.ready, true, JSON.stringify(plain.errors))
  // Its hit point lies on that face's plane, as the input's face check asks (live 2026-12-04 00:41 JST:
  // 「交点が指定されたブロック面にありません。」 with the hit 0.001 above it).
  const aimed = plain.targets?.[0]?.aim ?? plain.aims?.[0]
  if (aimed) { assert.equal(aimed.face, 0); assert.equal(aimed.hit.y, 85) }
  assert.ok(cut({ x: 1, y: 85, z: 0 }).errors.some(e => String(e).includes('通常の地面に静止')), 'off the ladder column the stance is still refused')
  const noFlag = f.mining.preview([{ x: 0, y: 85, z: 0, accessPreparation: 'site_levelling', expectedName: 'minecraft:dirt' }])
  assert.ok(noFlag.errors.some(e => String(e).includes('通常の地面に静止')))
})

// Live 2026-12-04 07:00-07:12 JST: every y=81 Waterguard opener cobblestone stood under a waterlogged lower_slab
// (and beside waterlogged stone_stairs at x=15336/15340), so mining.js refused all 57 opener cuts with liquid-neighbour errors.
test('site_levelling allows a watered lower slab above, and waterguardOpener allows adjacent waterlogged solid blocks', () => {
  const f = fixture()
  f.state.selectedSlot = 0
  f.state.heldItem = { name: 'minecraft:stone_pickaxe' }
  f.state.inventory.items = [{ slot: 0, name: 'minecraft:stone_pickaxe', count: 1 }]
  f.set(f.target, 'cobblestone')
  const water = { known: true, name: 'minecraft:water', properties: { liquid_depth: 0 } }
  f.setRaw({ x: 1, y: 66, z: 0 }, { known: true, name: 'minecraft:cobblestone_slab', runtimeId: 2, boundingBox: 'block', properties: { 'minecraft:vertical_half': 'bottom' }, extra: [water] })
  const underLower = f.mining.preview([{ ...f.target, accessPreparation: 'site_levelling', expectedName: 'minecraft:cobblestone' }])
  assert.equal(underLower.ready, true, JSON.stringify(underLower.errors))
  f.setRaw({ x: 1, y: 66, z: 0 }, { known: true, name: 'minecraft:cobblestone_slab', runtimeId: 3, boundingBox: 'block', properties: { 'minecraft:vertical_half': 'top' }, extra: [water] })
  assert.equal(f.mining.preview([{ ...f.target, accessPreparation: 'site_levelling', expectedName: 'minecraft:cobblestone' }]).ready, false, 'upper slab above still refuses')
  f.setRaw({ x: 1, y: 66, z: 0 }, { known: true, name: 'minecraft:cobblestone_slab', runtimeId: 2, boundingBox: 'block', properties: { 'minecraft:vertical_half': 'bottom' }, extra: [water] })
  f.setRaw({ x: 1, y: 65, z: 1 }, { known: true, name: 'minecraft:stone_stairs', runtimeId: 4, boundingBox: 'block', properties: { weirdo_direction: 0, upside_down_bit: 0 }, extra: [water] })
  assert.equal(f.mining.preview([{ ...f.target, accessPreparation: 'site_levelling', expectedName: 'minecraft:cobblestone' }]).ready, false, 'plain site_levelling still refuses adjacent waterlogged stairs')
  const opener = f.mining.preview([{ ...f.target, accessPreparation: 'site_levelling', expectedName: 'minecraft:cobblestone', waterguardOpener: true }])
  assert.equal(opener.ready, true, JSON.stringify(opener.errors))
  f.setRaw({ x: 1, y: 65, z: 1 }, { known: true, name: 'minecraft:water', runtimeId: 5, boundingBox: 'empty', properties: { liquid_depth: 0 }, extra: [] })
  assert.equal(f.mining.preview([{ ...f.target, accessPreparation: 'site_levelling', expectedName: 'minecraft:cobblestone', waterguardOpener: true }]).ready, false, 'open water beside an opener still refuses')
})

// Live 2026-12-04 07:32-07:41 JST: scaffold dirt at (15338,79..81,11522) beside south-facing waterlogged porch stairs
// at (15338,79..81,11521) was refused both for site_levelling/build-walk cuts and for pillar_descent.
test('mining and pillar_descent allow a waterlogged stair beside the cell only when its solid back faces the cell', () => {
  const water = { known: true, name: 'minecraft:water', properties: { liquid_depth: 0 } }
  const southStair = { known: true, name: 'minecraft:stone_stairs', runtimeId: 6, boundingBox: 'block', properties: { weirdo_direction: 2, upside_down_bit: 0, 'minecraft:corner': 'none' }, extra: [water] }
  const northStair = { known: true, name: 'minecraft:stone_stairs', runtimeId: 7, boundingBox: 'block', properties: { weirdo_direction: 3, upside_down_bit: 0, 'minecraft:corner': 'none' }, extra: [water] }

  const cut = fixture()
  cut.setRaw({ x: 1, y: 65, z: -1 }, southStair)
  assert.equal(cut.mining.preview([{ ...cut.target, accessPreparation: 'site_levelling', expectedName: 'minecraft:dirt' }]).ready, true, 'site_levelling dirt beside sealed stair back succeeds')
  assert.equal(cut.mining.preview([cut.target]).ready, true, 'ordinary build-walk dig beside sealed stair back succeeds')
  cut.setRaw({ x: 1, y: 65, z: -1 }, northStair)
  assert.equal(cut.mining.preview([{ ...cut.target, accessPreparation: 'site_levelling', expectedName: 'minecraft:dirt' }]).ready, false, 'open side of waterlogged stair still refuses')

  const descent = fixture()
  descent.state.position = { x: 0.5, y: 67.62, z: 0.5 }
  descent.set({ x: 0, y: 65, z: 0 }, 'dirt')
  descent.set({ x: 0, y: 64, z: 0 }, 'stone')
  descent.setRaw({ x: 0, y: 65, z: -1 }, southStair)
  descent.setRaw({ x: 0, y: 66, z: -1 }, southStair)
  const down = descent.mining.preview([{ x: 0, y: 65, z: 0, accessPreparation: 'pillar_descent', expectedName: 'minecraft:dirt' }])
  assert.equal(down.ready, true, JSON.stringify(down.errors))
  descent.setRaw({ x: 0, y: 65, z: -1 }, northStair)
  const openDown = descent.mining.preview([{ x: 0, y: 65, z: 0, accessPreparation: 'pillar_descent', expectedName: 'minecraft:dirt' }])
  assert.equal(openDown.ready, false)
  assert.ok(openDown.errors.some(e => String(e).includes('Pillar descent needs received dry surroundings')))
})

// Live 2026-12-04 18:20 JST: drain-clear for torch-13 mines a temporary plug directly above a draining water column
// (offset.y === -1), and water:stairs-4-1-12 clears a non-blueprint crafting_table beside waterlogged stairs.
test('waterguardOpener allows plain water directly below and clearOwn crafting_table beside waterlogged stairs', () => {
  const f = fixture()
  f.state.selectedSlot = 0
  f.state.heldItem = { name: 'minecraft:stone_pickaxe' }
  f.state.inventory.items = [{ slot: 0, name: 'minecraft:stone_pickaxe', count: 1 }]
  f.set(f.target, 'cobblestone')
  f.setRaw({ x: 1, y: 64, z: 0 }, { known: true, name: 'minecraft:water', runtimeId: 5, boundingBox: 'empty', properties: { liquid_depth: 8 }, extra: [] })
  assert.equal(f.mining.preview([{ ...f.target, accessPreparation: 'site_levelling', expectedName: 'minecraft:cobblestone' }]).ready, false, 'plain site_levelling still refuses water below')
  assert.equal(f.mining.preview([{ ...f.target, accessPreparation: 'site_levelling', expectedName: 'minecraft:cobblestone', waterguardOpener: true }]).ready, true, 'waterguardOpener allows plain water directly below')
  f.setRaw({ x: 1, y: 64, z: 0 }, { known: true, name: 'minecraft:lava', runtimeId: 9, boundingBox: 'empty', properties: { liquid_depth: 0 }, extra: [] })
  assert.equal(f.mining.preview([{ ...f.target, accessPreparation: 'site_levelling', expectedName: 'minecraft:cobblestone', waterguardOpener: true }]).ready, false, 'lava directly below still refuses')

  const t = fixture()
  t.set(t.target, 'crafting_table')
  const water = { known: true, name: 'minecraft:water', properties: { liquid_depth: 0 } }
  t.setRaw({ x: 1, y: 65, z: 1 }, { known: true, name: 'minecraft:stone_stairs', runtimeId: 4, boundingBox: 'block', properties: { weirdo_direction: 0, upside_down_bit: 0 }, extra: [water] })
  assert.equal(t.mining.preview([{ ...t.target, accessPreparation: 'site_levelling', expectedName: 'minecraft:crafting_table', clearOwn: true, waterguardOpener: true }]).ready, true, 'clearOwn + waterguardOpener allows crafting_table beside waterlogged stairs')
})

// Live 2026-12-04 21:32-21:49 JST: finishing an upper shaft landing while hanging on a ladder rung that continues
// below requires onLadder mining beside the column with stationary sneak held during the dig and released on stop.
test('onLadder allows mining adjacent landing rock while holding stationary sneak and releases sneak on stop', () => {
  const f = fixture()
  f.state.selectedSlot = 0
  f.state.heldItem = { name: 'minecraft:stone_pickaxe' }
  f.state.inventory.items = [{ slot: 0, name: 'minecraft:stone_pickaxe', count: 1 }]
  f.state.position = { x: 0.5, y: 15.96 + 1.62, z: 0.5 }
  f.setRaw({ x: 0, y: 15, z: 0 }, { known: true, name: 'minecraft:ladder', runtimeId: 2, boundingBox: 'empty', properties: { facing_direction: 4 }, extra: [] })
  f.setRaw({ x: 0, y: 16, z: 0 }, { known: true, name: 'minecraft:ladder', runtimeId: 2, boundingBox: 'empty', properties: { facing_direction: 4 }, extra: [] })
  f.set({ x: 1, y: 16, z: 0 }, 'stone')

  assert.equal(f.mining.preview([{ x: 1, y: 16, z: 0 }]).ready, false, 'without onLadder, hanging on a ladder is still refused')
  const ok = f.mining.preview([{ x: 1, y: 16, z: 0, onLadder: true }])
  assert.equal(ok.ready, true, JSON.stringify(ok.errors))
  assert.equal(f.mining.preview([{ x: 0, y: 15, z: 0, onLadder: true }]).ready, false, 'cannot dig below feet in the ladder column')

  f.mining.start([{ x: 1, y: 16, z: 0, onLadder: true }])
  assert.equal(f.sneak.at(-1), true)
  f.mining.stop()
  assert.equal(f.sneak.at(-1), false)
})

// Live 2026-12-05 19:24-19:35 JST: feet on gravel over gravel and stone in a 1x1 hole, every dig refused
// 「通常の地面に静止していることを確認できません」 for eleven minutes.
test('standing on gravel held up by stone, a dig off the column is allowed; under the feet, or over air, it is not', () => {
  const f = fixture(); f.set({ x: 0, y: 65, z: 0 }, 'gravel'); f.set({ x: 0, y: 64, z: 0 }, 'gravel'); f.set({ x: 0, y: 63, z: 0 }, 'stone')
  f.state.position = { x: 0.5, y: 67.62, z: 0.5 }
  const side = { x: 1, y: 66, z: 0 }; f.set(side, 'stone')
  const out = f.mining.preview([side])
  assert.ok(!out.errors.some(e => String(e).includes('通常の地面に静止')), JSON.stringify(out.errors))
  const hollow = fixture(); hollow.set({ x: 0, y: 65, z: 0 }, 'gravel'); hollow.setRaw({ x: 0, y: 64, z: 0 }, { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] })
  hollow.state.position = { x: 0.5, y: 67.62, z: 0.5 }; hollow.set(side, 'stone')
  assert.ok(hollow.mining.preview([side]).errors.some(e => String(e).includes('通常の地面に静止')))
})

// Live 2026-12-09 08:39-10:45 JST: three trees by the house refused 「対象の隣に液体・落下ブロック」 (water beside the
// trunk) while the Bot had no log for two hours.
test('a log beside water may be cut; lava or sand beside it, and water beside stone, still refuse', () => {
  const bank = fixture({ logAllowance: () => true }); bank.set(bank.target, 'oak_log'); bank.set({ x: 2, y: 65, z: 0 }, 'water'); bank.set({ x: 1, y: 64, z: 0 }, 'flowing_water')
  const ok = bank.mining.preview([bank.target])
  assert.equal(ok.ready, true, JSON.stringify(ok.errors))
  const leaves = fixture({ logAllowance: () => true }); leaves.set(leaves.target, 'acacia_log')
  leaves.setRaw({ x: 1, y: 66, z: 0 }, { known: true, name: 'minecraft:acacia_leaves', runtimeId: 2, boundingBox: 'block', extra: [{ name: 'minecraft:water' }] })
  assert.equal(leaves.mining.preview([leaves.target]).ready, true, 'waterlogged leaves over the trunk')
  const lava = fixture({ logAllowance: () => true }); lava.set(lava.target, 'oak_log'); lava.set({ x: 2, y: 65, z: 0 }, 'lava')
  assert.equal(lava.mining.preview([lava.target]).ready, false)
  const sand = fixture({ logAllowance: () => true }); sand.set(sand.target, 'oak_log'); sand.set({ x: 1, y: 66, z: 0 }, 'sand')
  assert.equal(sand.mining.preview([sand.target]).ready, false)
  const rock = fixture({ logAllowance: () => true }); rock.set(rock.target, 'dirt'); rock.set({ x: 2, y: 65, z: 0 }, 'water')
  assert.equal(rock.mining.preview([rock.target]).ready, false)
})
