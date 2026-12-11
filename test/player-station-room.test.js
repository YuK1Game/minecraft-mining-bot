'use strict'

// A held workstation is put down beside the Bot; in a one-wide tunnel a niche
// is mined for it. Live 2026-11-18 18:31-20:00 JST: at y=40 in its own tunnel
// the expedition tried the same five rock cells every two seconds, with no
// log line, and 「iron_pickaxe を準備しています（0/1）」 stood for 90 minutes.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { placementTopVisible } = require('../src/actions/action-access')
const { placeStation, openSpots, wallSpots } = require('../src/modes/station-room')

const key = (x, y, z) => `${x},${y},${z}`
// Rock everywhere, with the listed cells open (or holding another block).
function world (open, other = {}) {
  const cells = new Map(open.map(([x, y, z]) => [key(x, y, z), 'minecraft:air']))
  for (const [where, name] of Object.entries(other)) cells.set(where, name)
  const getBlock = (x, y, z) => { const name = cells.get(key(x, y, z)) ?? 'minecraft:stone'; return { known: true, name, boundingBox: /air$/.test(name) ? 'empty' : 'block', extra: [] } }
  return { cells, getBlock }
}
const FEET = { x: -4889.5, y: 40, z: -4976.4 }
// The tunnel of the live case: the Bot's two cells, and the step it came down (one east, one up).
const tunnel = () => world([[-4890, 40, -4977], [-4890, 41, -4977], [-4889, 41, -4977], [-4889, 42, -4977]])
function hands (w, { refuse = () => false, lines = [] } = {}) {
  const mined = []
  return { mined, lines, canMine: cell => !refuse(cell), mine: async cell => { mined.push(cell); w.cells.set(key(cell.x, cell.y, cell.z), 'minecraft:air'); return true } }
}
const placer = (w, { fail = () => false } = {}) => { const placed = []; return { placed, place: async cell => { placed.push(cell); if (fail(cell)) return false; w.cells.set(key(cell.x, cell.y, cell.z), 'minecraft:crafting_table'); return true } } }

test('in the one-wide tunnel of the live case there is no open cell; one wall block is mined and the table stands in the niche', async () => {
  const w = tunnel(), h = hands(w), p = placer(w), lines = []
  assert.deepEqual(openSpots(w.getBlock, FEET), [])
  assert.equal(wallSpots(w.getBlock, FEET).length, 4)
  const at = await placeStation({ getBlock: w.getBlock, feet: FEET, place: p.place, hands: h, log: line => lines.push(line), label: '作業台' })
  assert.deepEqual(at, { x: -4889, y: 40, z: -4977 })
  assert.deepEqual(h.mined, [at])
  assert.deepEqual(p.placed, [at])
  assert.equal(w.getBlock(at.x, at.y, at.z).name, 'minecraft:crafting_table')
  assert.match(lines[0], /作業台を置く場所がないため、横の壁を1マス掘ります/)
})

test('on open ground the first fixed cell is used and nothing is mined', async () => {
  const open = []
  for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) open.push([x, 64, z], [x, 65, z])
  const w = world(open), h = hands(w), p = placer(w)
  const at = await placeStation({ getBlock: w.getBlock, feet: { x: 0.5, y: 64, z: 0.5 }, place: p.place, hands: h })
  assert.deepEqual(at, { x: 2, y: 64, z: 0 })
  assert.deepEqual(h.mined, [])
})

test('ore, an unknown wall, a wall over air and a wall the mining check refuses are not opened', async () => {
  const w = tunnel()
  w.cells.set(key(-4889, 40, -4977), 'minecraft:iron_ore') // east
  w.cells.set(key(-4891, 39, -4977), 'minecraft:air') // west wall has no floor
  const unknown = (x, y, z) => x === -4890 && y === 40 && z === -4978 ? { known: false } : w.getBlock(x, y, z) // north not received
  const south = { x: -4890, y: 40, z: -4976 }
  assert.deepEqual(wallSpots(unknown, FEET), [south])
  const lines = []
  const h = hands(w, { refuse: cell => cell.z === south.z }), p = placer(w)
  assert.equal(await placeStation({ getBlock: unknown, feet: FEET, place: p.place, hands: h, log: line => lines.push(line), label: 'かまど' }), null)
  assert.deepEqual(h.mined, [])
  assert.deepEqual(p.placed, [])
  // The failure is said, once a minute at most.
  assert.match(lines.at(-1), /かまどを置ける場所がありません（空いたマス 0・掘れる壁 1）/)
  await placeStation({ getBlock: unknown, feet: FEET, place: p.place, hands: h, log: line => lines.push(line), label: 'かまど' })
  assert.equal(lines.length, 1)
})

test('a placement that was sent and not answered ends the search: no second cell, no niche', async () => {
  const open = []
  for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) open.push([x, 64, z], [x, 65, z])
  const w = world(open), h = hands(w), p = placer(w, { fail: () => true })
  assert.equal(await placeStation({ getBlock: w.getBlock, feet: { x: 0.5, y: 64, z: 0.5 }, place: p.place, retrySafe: () => false, hands: h }), null)
  assert.equal(p.placed.length, 1)
  assert.deepEqual(h.mined, [])
})

test('a refused cell that is safe to retry moves on to the next open cell, then to a niche', async () => {
  const w = world([[0, 64, 0], [0, 65, 0], [1, 64, 0], [1, 65, 0]]), h = hands(w), p = placer(w, { fail: cell => cell.x === 1 })
  const at = await placeStation({ getBlock: w.getBlock, feet: { x: 0.5, y: 64, z: 0.5 }, place: p.place, hands: h })
  assert.deepEqual(p.placed[0], { x: 1, y: 64, z: 0 })
  assert.deepEqual(at, { x: -1, y: 64, z: 0 })
  assert.deepEqual(h.mined, [at])
})

test('a safe placement refusal can move to a nearby confirmed view before mining a niche', async () => {
  const open = []
  for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) open.push([x, 64, z], [x, 65, z])
  const w = world(open), h = hands(w)
  let feet = { x: 0.5, y: 64, z: 0.5 }, walked = false
  const place = async cell => {
    if (!walked) return false
    assert.ok(placementTopVisible({ state: { position: { ...feet, y: feet.y + 1.62 } },
      target: cell, getBlock: p => w.getBlock(p.x, p.y, p.z) }))
    return true
  }
  const at = await placeStation({ getBlock: w.getBlock, feet, getFeet: () => feet, place,
    hands: { ...h, walk: async target => { feet = target; walked = true; return true } } })
  assert.ok(at)
  assert.equal(walked, true)
  assert.deepEqual(h.mined, [])
})

test('a stop in the middle places nothing more', async () => {
  const w = tunnel(), h = hands(w), p = placer(w)
  let stop = false
  const mine = async cell => { stop = true; return h.mine(cell) }
  assert.equal(await placeStation({ getBlock: w.getBlock, feet: FEET, place: p.place, hands: { ...h, mine }, cancelled: () => stop }), null)
  assert.deepEqual(p.placed, [])
})

test('on a tree crown with nothing beside the feet the station is placed after a step down to nearby ground', async () => {
  const { placeStation, nearGround } = require('../src/modes/station-room')
  // Ground at y 64 (floor y 63); the Bot stands on a leaf block at y 72 with only air around it.
  const getBlock = (x, y, z) => {
    if (x === 0 && z === 0 && y === 71) return { known: true, name: 'minecraft:birch_leaves', boundingBox: 'block' }
    if (y <= 63) return { known: true, name: 'minecraft:grass_block', boundingBox: 'block' }
    return { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  }
  let feet = { x: 0.5, y: 72, z: 0.5 }
  assert.equal(nearGround(getBlock, feet), null, 'eight cells below is out of the six-cell reach')
  feet = { x: 0.5, y: 69, z: 0.5 }
  const ground = nearGround(getBlock, feet)
  assert.equal(ground.y, 64)
  const placed = []
  const out = await placeStation({ getBlock, feet, getFeet: () => feet, hands: { walk: async to => { feet = { ...to }; return true }, canMine: () => false },
    place: async cell => { placed.push(cell); return true } })
  assert.equal(out.y, 64)
  assert.equal(placed.length, 1)
})
// Live 2026-12-03 03:04-03:13 JST: the walk to the same ground did not move the Bot and was asked 4932 times.
test('a walk to nearby ground that did not move the Bot is not asked again within a minute', async () => {
  const { placeStation } = require('../src/modes/station-room')
  const getBlock = (x, y, z) => {
    if (x === 50 && z === 50 && y === 68) return { known: true, name: 'minecraft:birch_leaves', boundingBox: 'block' }
    if (y <= 63) return { known: true, name: 'minecraft:grass_block', boundingBox: 'block' }
    return { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  }
  const feet = { x: 50.5, y: 69, z: 50.5 }
  let clock = 1_000_000
  const targets = []
  const args = { getBlock, feet, getFeet: () => feet, now: () => clock, hands: { walk: async to => { targets.push(`${Math.floor(to.x)},${to.y},${Math.floor(to.z)}`); return false }, canMine: () => false }, place: async () => false }
  assert.equal(await placeStation(args), null)
  assert.equal(targets.length, 1)
  // Live 2026-12-11 10:48:29 JST: the one ground chosen was the gate frame's top; the next nearest is taken instead.
  for (let i = 0; i < 5; i++) assert.equal(await placeStation(args), null)
  assert.equal(new Set(targets).size, targets.length, 'the same ground is not walked to again at once')
  assert.equal(targets.length, 3, 'three grounds a minute, then a rest')
  clock += 61_000
  await placeStation(args)
  assert.equal(targets.length, 4, 'after a minute it is tried again')
})

// Live 2026-12-04 14:22-14:32 JST: standing in flooded porch water was matched by inPlant (empty hitbox, non-air),
// logging 「草・落ち葉のマスからはかまどを置く床が見えないため…」 and walking to bareStance 280 times.
test('standing in water is not treated as standing in grass or leaf litter', async () => {
  const { placeStation } = require('../src/modes/station-room')
  const getBlock = (x, y, z) => {
    if (y <= 78) return { known: true, name: 'minecraft:cobblestone', boundingBox: 'block', extra: [] }
    if (y === 79 && x >= 15337 && x <= 15340 && z >= 11517 && z <= 11519) return { known: true, name: 'minecraft:water', boundingBox: 'empty', properties: { liquid_depth: 2 }, extra: [] }
    if (y === 79 && x === 15336) return { known: true, name: 'minecraft:cobblestone', boundingBox: 'block', extra: [] }
    return { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
  }
  const feet = { x: 15337.5, y: 79, z: 11519.5 }
  const logs = [], walks = []
  await placeStation({
    getBlock, feet, getFeet: () => feet,
    hands: { walk: async to => { walks.push(to); return false }, canMine: () => false },
    place: async () => false, log: line => logs.push(line), label: 'かまど'
  })
  assert.equal(logs.some(line => line.includes('草・落ち葉のマスからは')), false)
  assert.equal(walks.some(to => Math.floor(to.x) === 15334), false)
})

test('a bareStance walk from a plant that does not move the Bot backs off instead of looping', async () => {
  const { placeStation } = require('../src/modes/station-room')
  const getBlock = (x, y, z) => {
    if (y <= 63) return { known: true, name: 'minecraft:grass_block', boundingBox: 'block', extra: [] }
    if (x === 80 && y === 64 && z === 80) return { known: true, name: 'minecraft:leaf_litter', boundingBox: 'empty', extra: [] }
    return { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
  }
  const feet = { x: 80.5, y: 64, z: 80.5 }
  let walks = 0, clock = 2_000_000
  const args = { getBlock, feet, getFeet: () => feet, now: () => clock, hands: { walk: async () => { walks++; return false }, canMine: () => false }, place: async () => false, label: 'かまど' }
  assert.equal(await placeStation(args), null)
  assert.equal(walks, 1)
  assert.equal(await placeStation(args), null)
  assert.equal(walks, 1, 'bareStance is not retried immediately when the Bot did not move')
})
// Live 2026-12-10 09:31:29 JST: in a pit dug under a tree by the water, the open cells beside the Bot all refused the
// table (sight) and the kit stood; ground two or more away is walked to and the table placed from there.
test('when the open cells beside the feet all refuse the station, the Bot moves to ground two or more away and places there', async () => {
  const { placeStation } = require('../src/modes/station-room')
  const getBlock = (x, y, z) => y <= 63 ? { known: true, name: 'minecraft:grass_block', boundingBox: 'block' } : { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  let feet = { x: 0.5, y: 64, z: 0.5 }, walks = []
  // Nothing takes the table until the second walk (the first is the existing one-cell step to a placement stand).
  const place = async () => walks.length >= 2
  const out = await placeStation({ getBlock, feet, getFeet: () => feet, hands: { walk: async to => { walks.push({ from: feet, to }); feet = { ...to }; return true }, canMine: () => false }, place })
  const last = walks.at(-1)
  assert.ok(last && Math.hypot(last.to.x - last.from.x, last.to.z - last.from.z) >= 2, JSON.stringify(walks))
  assert.ok(out, 'placed from the new ground')
})

// Live 2026-12-11 11:03:00-11:04:47 JST on the furnace by the gate: every ground in reach was two cells up on the gate
// frame, the walk did not move the Bot, and the kit waited for the standstill rule's stacked step.
test('a nearby ground no walk reaches is reached by the dig-and-stack way, and the station is placed there', async () => {
  const { placeStation } = require('../src/modes/station-room')
  const getBlock = (x, y, z) => {
    if (y <= 63) return { known: true, name: 'minecraft:grass_block', boundingBox: 'block' }
    if (x === 90 && z === 90 && y === 68) return { known: true, name: 'minecraft:oak_leaves', boundingBox: 'block' }
    return { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  }
  let feet = { x: 90.5, y: 69, z: 90.5 }
  const built = [], placed = []
  const out = await placeStation({ getBlock, feet, getFeet: () => feet, hands: { walk: async () => false, canMine: () => false },
    buildWalk: async to => { built.push(to); feet = { ...to }; return { ok: true } },
    place: async cell => { placed.push(cell); return true } })
  assert.equal(built.length, 1)
  assert.ok(out)
  assert.equal(placed.length, 1)
})
