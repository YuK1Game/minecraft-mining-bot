'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { another, woodAtHand, RESERVE, MORE_TREES, NEXT_M } = require('../src/modes/wood-reserve')

// Live 2026-12-09 19:34-19:47 JST: 「stone_pickaxe 2/3 ← stick 0/2 ← planks 0/2 ← log 0/1」 with no log, plank or stick
// carried or banked, the fourth search for one log by the house that day. The whole trip over the real gathering,
// runtime and forest floor is in dragon-whole-tree.test.js; here the rule alone.
const full = name => 'minecraft:' + name
const air = { known: true, name: full('air'), boundingBox: 'empty' }
const solid = name => ({ known: true, name: full(name), boundingBox: 'block' })

// Trunks of `height` oak logs on grass at y 64, the feet at (0, 65, 0).
function scene ({ trunks = [], bag = [], chests = new Map(), dimension = 'overworld' } = {}) {
  const blocks = new Map()
  for (const { x, z, height = 4, hang = 0 } of trunks) for (let i = 0; i < height; i++) blocks.set(`${x},${65 + hang + i},${z}`, solid('oak_log'))
  const getBlock = (x, y, z) => blocks.get(`${x},${y},${z}`) ?? (y <= 64 ? solid('grass_block') : air)
  const lines = []
  const ctx = {
    shared: { playerChestMemory: { seen: chests } },
    runtime: { raw: () => ({ dimension }), inventory: () => ({ items: bag }) },
    getBlock, getFeet: () => ({ x: 0.5, y: 65, z: 0.5 }), log: line => lines.push(line)
  }
  // The gathering's part: the logs in view nearest first, none of them protected.
  const gather = {
    unavailable: () => () => false,
    inView: () => [...blocks.keys()].map(k => k.split(',').map(Number)).map(([x, y, z]) => ({ x, y, z })).sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z) || a.y - b.y)
  }
  return { ctx, lines, gather }
}

test('logs and a quarter of the planks, carried and banked, are the wood at hand', () => {
  const bag = [{ name: full('oak_log'), count: 3 }, { name: full('birch_planks'), count: 9 }, { name: full('stripped_oak_log'), count: 5 }, { name: full('stick'), count: 8 }]
  const chests = new Map([['1,2,3', [{ name: full('spruce_log'), count: 2 }, { name: full('crimson_stem'), count: 1 }, null]], ['4,5,6', 'unread']])
  assert.equal(woodAtHand(bag, chests), 3 + 2 + 2 + 1)
  assert.equal(woodAtHand(null, undefined), 0)
})

test('with little wood the next tree in view is begun, nearest first, up to three and up to the reserve', () => {
  const s = scene({ trunks: [{ x: 9, z: 2 }, { x: 4, z: -3 }, { x: -7, z: 6 }, { x: 2, z: 11 }, { x: -3, z: -9 }], bag: [{ name: full('oak_log'), count: 4 }] })
  let t = 1000
  const now = () => t
  assert.equal(another(s.ctx, { now, gather: s.gather }), true)
  assert.deepEqual(s.ctx.shared.playerTree.logs[0], { x: 4, y: 65, z: -3 })
  assert.equal(s.ctx.shared.playerTree.by, 'expedition')
  assert.equal(s.ctx.shared.playerTree.left, 4)
  assert.match(s.lines[0], /木材の蓄えが原木 4 個分（目安 12 個）のため、近くの木をもう 1 本伐ります（原木 4 個・4, 65, -3）/)
  // A tree that is the work is not replaced.
  assert.equal(another(s.ctx, { now, gather: s.gather }), false)
  for (let n = 2; n <= MORE_TREES; n++) { delete s.ctx.shared.playerTree; t += 60000; assert.equal(another(s.ctx, { now, gather: s.gather }), true, `tree ${n}`) }
  delete s.ctx.shared.playerTree
  assert.equal(another(s.ctx, { now, gather: s.gather }), false, 'three in a row are the most')
  assert.equal(s.ctx.shared.woodReserve, undefined)
  assert.equal(s.lines.length, MORE_TREES)
})

test('an optional top-up picks a small trunk instead of starting a whole connected grove', () => {
  const trunks = [{ x: 2, z: 1, height: 19 }, { x: 3, z: 1, height: 18 }]
  const bag = [{ name: full('oak_log'), count: 3 }]
  const s = scene({ trunks: [...trunks, { x: 8, z: 0, height: 5 }], bag })
  s.ctx.shared.expeditionStarterOnly = true
  assert.equal(another(s.ctx, { gather: s.gather }), true)
  assert.equal(s.ctx.shared.playerTree.logs.length, 5)
  assert.deepEqual(s.ctx.shared.playerTree.logs[0], { x: 8, y: 65, z: 0 })
  const large = scene({ trunks, bag })
  large.ctx.shared.expeditionStarterOnly = true
  assert.equal(another(large.ctx, { gather: large.gather }), false)
  assert.equal(large.ctx.shared.playerTree, undefined)
})

test('an optional reserve tree stays on the current hillside instead of following a trunk into a ravine', () => {
  const s = scene({ trunks: [{ x: 2, z: 1, hang: -11 }, { x: 8, z: 0 }] })
  assert.equal(another(s.ctx, { gather: s.gather }), true)
  assert.deepEqual(s.ctx.shared.playerTree.logs[0], { x: 8, y: 65, z: 0 })
})

test('enough wood carried or banked, the nether, a far trunk, a hanging branch: no other tree', () => {
  const trunks = [{ x: 4, z: -3 }]
  assert.equal(another(scene({ trunks, bag: [{ name: full('oak_log'), count: RESERVE }] }).ctx, { gather: scene({ trunks }).gather }), false)
  const banked = scene({ trunks, chests: new Map([['1,2,3', [{ name: full('oak_log'), count: 8 }, { name: full('oak_planks'), count: 16 }]]]) })
  assert.equal(another(banked.ctx, { gather: banked.gather }), false)
  const nether = scene({ trunks, dimension: 'nether' })
  assert.equal(another(nether.ctx, { gather: nether.gather }), false)
  const far = scene({ trunks: [{ x: NEXT_M + 2, z: 0 }] })
  assert.equal(another(far.ctx, { gather: far.gather }), false)
  const branch = scene({ trunks: [{ x: 4, z: -3, hang: 3 }] })
  assert.equal(another(branch.ctx, { gather: branch.gather }), false)
  const single = scene({ trunks: [{ x: 4, z: -3, height: 1 }] })
  assert.equal(another(single.ctx, { gather: single.gather }), false)
  for (const s of [banked, nether, far, branch, single]) assert.equal(s.ctx.shared.playerTree, undefined)
})

test('the count of trees in a row is forgotten ten minutes after the last one', () => {
  const s = scene({ trunks: [{ x: 4, z: -3 }, { x: -5, z: 2 }] })
  let t = 1000
  const now = () => t
  for (let n = 1; n <= MORE_TREES; n++) { delete s.ctx.shared.playerTree; assert.equal(another(s.ctx, { now, gather: s.gather }), true) }
  delete s.ctx.shared.playerTree
  s.ctx.shared.woodReserve = { trees: MORE_TREES, at: t }
  t += 10 * 60000 + 1
  assert.equal(another(s.ctx, { now, gather: s.gather }), true)
  assert.equal(s.ctx.shared.woodReserve.trees, 1)
})

// Chest record of 2026-12-02 01:38 JST: the old mine's chest at (15279, 32, 11552) was last read with 44 oak and 8
// acacia logs, behind a shaft given up since. Counted as wood at hand it kept the reserve full on 2026-12-09 while
// 「stone_pickaxe 2/3 ← stick 0/2 ← planks 0/2 ← log 0/1」 stood for half an hour.
test('with a house only its chests count as wood at hand, and a trip down a mine brings logs for the reserve', () => {
  const { fetchTarget } = require('../src/modes/wood-reserve')
  const origin = { x: 15334, y: 79, z: 11505 }
  const chests = new Map([
    ['15279,32,11552', [{ name: full('oak_log'), count: 44 }, { name: full('acacia_log'), count: 8 }]], // the old mine's room
    ['15355,16,11503', [{ name: full('oak_log'), count: 5 }]], // the mine's upper room, under the house's ground
    ['15335,80,11513', [{ name: full('oak_planks'), count: 8 }]] // the house
  ])
  assert.equal(woodAtHand([], chests, origin), 2)
  assert.equal(woodAtHand([], chests), 44 + 8 + 5 + 2, 'no house: every chest as before')
  // Asked for one log with nothing carried: ten are brought (the reserve less the two logs' worth in the house).
  assert.equal(fetchTarget([], 1, origin, chests), RESERVE - 2)
  assert.equal(fetchTarget([{ name: full('oak_log'), count: 3 }], 1, origin, chests), 3 + RESERVE - 5)
  assert.equal(fetchTarget([{ name: full('oak_log'), count: 14 }], 16, origin, chests), 16, 'more asked than the reserve: what is asked')
  const s = scene({ trunks: [{ x: 4, z: -3 }], chests })
  s.ctx.shared.playerHouse = { origin }
  assert.equal(another(s.ctx, { now: () => 1000, gather: s.gather }), true, 'the mines\' logs do not hold the next tree back')
})
