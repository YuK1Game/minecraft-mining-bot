'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { tunnelStep, checkStep, TUNNEL_Y } = require('../src/modes/nether/fortress-tunnel')

const rock = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
const lava = { known: true, name: 'minecraft:lava', boundingBox: 'empty', extra: [] }
const brick = { known: true, name: 'minecraft:nether_bricks', boundingBox: 'block', extra: [] }

function world (special = {}) {
  const set = new Map(Object.entries(special))
  return { set, getBlock: (x, y, z) => set.get(`${x},${y},${z}`) ?? rock }
}


test('a step that would open a cell beside lava is refused; the tunnel moves sideways', () => {
  const w = world({ '11,40,0': lava })
  // Level step east to (10,40,0): cell (10,40,0) has lava at (11,40,0) beside it.
  assert.equal(checkStep(w.getBlock, { x: 9, y: 40, z: 0 }, { x: 10, y: 40, z: 0 }).why, 'lava')
  assert.equal(checkStep(w.getBlock, { x: 9, y: 40, z: 0 }, { x: 9, y: 40, z: 1 }).ok, true)
  // Unknown terrain is never opened.
  const unknown = { getBlock: (x, y, z) => x === 10 && y === 41 ? { known: false } : rock }
  assert.equal(checkStep(unknown.getBlock, { x: 9, y: 40, z: 0 }, { x: 10, y: 40, z: 0 }).why, 'unknown')
})

test('the tunnel goes down a stair to the tunnel level, along without touching lava, then up into the fortress', async () => {
  const special = {}
  // A lava pocket on the straight line at the tunnel level.
  for (let z = -1; z <= 1; z++) special[`30,${TUNNEL_Y},${z}`] = lava
  // Fortress bricks above the goal.
  // The fortress: a brick floor at Y70 with an open corridor over it, round the predicted centre.
  for (let x = 80; x <= 120; x++) for (let z = -6; z <= 6; z++) { special[`${x},70,${z}`] = brick; for (let y = 71; y <= 74; y++) special[`${x},${y},${z}`] = air }
  const w = world(special)
  let feet = { x: 0, y: 60, z: 0 }
  w.set.set('0,60,0', air); w.set.set('0,61,0', air)
  const nether = {}, mined = []
  const ctx = { getBlock: w.getBlock, log () {}, hands: { canMine: () => true, pick: async () => true, mine: async p => { mined.push(p); w.set.set(`${p.x},${p.y},${p.z}`, air); return true } } }
  const path = [feet]
  let ended = false
  for (let i = 0; i < 400 && !ended; i++) {
    const out = await tunnelStep(ctx, nether, feet, { x: 100, z: 0 }, { pending: reason => ({ done: false, reason }), walk: async p => { feet = { ...p }; return true }, recordStep: () => {} })
    if (out === null) ended = true
    else path.push(feet)
  }
  assert.equal(ended, true, JSON.stringify(feet))
  assert.equal(nether.fortressTunnel.done, true)
  assert.ok(path.some(p => p.y === TUNNEL_Y), 'reached the tunnel level')
  assert.ok(Math.abs(feet.x - 100) <= 40 && feet.y === 71, JSON.stringify(feet))
  assert.equal(w.getBlock(feet.x, 70, feet.z).name, 'minecraft:nether_bricks', 'stands on the fortress floor')
  // No opened cell touches lava.
  const lavaAt = new Set(Object.keys(special).filter(k => special[k] === lava))
  for (const p of mined) {
    for (const [dx, dy, dz] of [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      assert.ok(!lavaAt.has(`${p.x + dx},${p.y + dy},${p.z + dz}`), `opened ${p.x},${p.y},${p.z} next to lava`)
    }
  }
  // Every step moves one block.
  for (let i = 1; i < path.length; i++) assert.ok(Math.abs(path[i].x - path[i - 1].x) + Math.abs(path[i].z - path[i - 1].z) <= 1)
})

// Live 2026-12-08 04:00-04:08 JST: the cells of a stair down were taken bottom first, the lowest showed no face in sight,
// and every stair was refused 「掘れないブロックを避けて地下通路の向きを変えます」 (47 times, never below Y73).
test('a stair down is dug from the top, so each cell shows a face when it is taken', async () => {
  const w = world({ '0,73,0': air, '0,74,0': air })
  const sides = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
  const exposed = p => sides.some(([dx, dy, dz]) => w.getBlock(p.x + dx, p.y + dy, p.z + dz).name === 'minecraft:air')
  let feet = { x: 0, y: 73, z: 0 }
  const nether = {}, said = []
  const ctx = { getBlock: w.getBlock, log () {}, hands: { canMine: exposed, pick: async () => true, mine: async p => { w.set.set(`${p.x},${p.y},${p.z}`, air); return true } } }
  for (let i = 0; i < 12; i++) {
    const out = await tunnelStep(ctx, nether, feet, { x: 600, z: 0 }, { pending: reason => ({ done: false, reason }), walk: async p => { feet = { ...p }; return true }, recordStep: () => {} })
    said.push(out?.reason)
  }
  assert.equal(said.some(r => /掘れないブロック/.test(r ?? '')), false, said.join('\n'))
  assert.ok(feet.y <= 73 - 10, JSON.stringify(feet))
})

test('a tunnel ended walled in begins again 16 m away, and a plan of the older rule starts again', async () => {
  const w = world({ '0,73,0': air, '0,74,0': air, '20,73,0': air, '20,74,0': air })
  const ctx = { getBlock: w.getBlock, log () {}, hands: { canMine: () => true, pick: async () => true, mine: async p => { w.set.set(`${p.x},${p.y},${p.z}`, air); return true } } }
  const opts = { pending: reason => ({ done: false, reason }), walk: async () => true, recordStep: () => {} }
  const old = { fortressTunnel: { goal: { x: 600, z: 0 }, refused: ['1,72,0'], dug: ['5,5,5'], stuck: 3, done: true } }
  assert.notEqual(await tunnelStep(ctx, old, { x: 0, y: 73, z: 0 }, { x: 600, z: 0 }, opts), null)
  assert.deepEqual(old.fortressTunnel.dug.includes('5,5,5'), true)
  const walled = { fortressTunnel: { v: 3, goal: { x: 600, z: 0 }, refused: [], dug: [], stuck: 3, done: true, walled: { x: 0, y: 73, z: 0 } } }
  assert.equal(await tunnelStep(ctx, walled, { x: 5, y: 73, z: 0 }, { x: 600, z: 0 }, opts), null, 'still near where it ended')
  assert.notEqual(await tunnelStep(ctx, walled, { x: 20, y: 73, z: 0 }, { x: 600, z: 0 }, opts), null, '16 m away it begins again')
})

// Live 2026-12-08 07:07:40 JST: the bow still held after a ghast; every cell was checked before the pickaxe was taken
// and refused 「適切なツルハシの装備を確認できません」, so the tunnel only turned at the gate.
test('the pickaxe is taken in hand before a cell is judged unminable', async () => {
  const w = world({ '0,73,0': air, '0,74,0': air })
  let holding = 'bow'
  const ctx = { getBlock: w.getBlock, log () {}, hands: { canMine: () => holding === 'pickaxe', pick: async () => { holding = 'pickaxe'; return true }, mine: async p => { w.set.set(`${p.x},${p.y},${p.z}`, air); return true } } }
  const nether = {}
  const out = await tunnelStep(ctx, nether, { x: 0, y: 73, z: 0 }, { x: 600, z: 0 }, { pending: reason => ({ done: false, reason }), walk: async () => true, recordStep: () => {} })
  assert.doesNotMatch(out.reason, /掘れないブロック/)
  assert.equal(nether.fortressTunnel.refused.length, 0)
})

// Live 2026-12-08 07:51:57-07:52:15 JST: fights by the gate kept the sword in hand; each cell of the way down was
// refused 「適切なツルハシの装備を確認できません」 although the iron pickaxe was carried.
test('a cell refused only for the hand is kept and tried again', async () => {
  const w = world({ '0,73,0': air, '0,74,0': air })
  let fights = 2
  const ctx = { getBlock: w.getBlock, log () {}, hands: {
    canMine: () => fights === 0, pick: async () => { fights = Math.max(0, fights - 1); return true },
    reason: () => '適切なツルハシの装備を確認できません: blackstone',
    mine: async p => { w.set.set(`${p.x},${p.y},${p.z}`, air); return true } } }
  const nether = {}, opts = { pending: reason => ({ done: false, reason }), walk: async () => true, recordStep: () => {} }
  const first = await tunnelStep(ctx, nether, { x: 0, y: 73, z: 0 }, { x: 600, z: 0 }, opts)
  assert.match(first.reason, /ツルハシを持ち直して/)
  assert.equal(nether.fortressTunnel.refused.length, 0)
  const next = await tunnelStep(ctx, nether, { x: 0, y: 73, z: 0 }, { x: 600, z: 0 }, opts)
  assert.doesNotMatch(next.reason, /掘れないブロック|持ち直して/)
})

// Live 2026-12-08 09:40-09:47 JST: 「地下通路のブロックを掘っています」 for seven minutes by the gate, no reason logged.
test('a cell the dig fails on again and again is said with its reason, then turned from', async () => {
  const w = world({ '0,73,0': air, '0,74,0': air })
  const said = []
  const ctx = { getBlock: w.getBlock, log: line => said.push(line), hands: { canMine: () => true, pick: async () => true, mine: async () => false, why: () => 'MINE_FAILED:test' } }
  const nether = {}, opts = { pending: reason => ({ done: false, reason }), walk: async () => true, recordStep: () => {} }
  const out = await tunnelStep(ctx, nether, { x: 0, y: 73, z: 0 }, { x: 600, z: 0 }, opts)
  assert.match(out.reason, /MINE_FAILED:test/)
  for (let i = 0; i < 3; i++) await tunnelStep(ctx, nether, { x: 0, y: 73, z: 0 }, { x: 600, z: 0 }, opts)
  assert.equal(nether.fortressTunnel.refused.length, 1)
  assert.ok(said.some(line => /4 回掘れなかった/.test(line)), said.join('\n'))
})

// Live 2026-12-08 12:56-13:06 JST: the iron pickaxe broken, 「ツルハシを持ち直してから地下通路を掘ります」 for ten minutes.
test('with no working pickaxe carried, the tunnel sends the Bot back for one', async () => {
  const w = world({ '0,73,0': air, '0,74,0': air })
  const ctx = { getBlock: w.getBlock, log: () => {}, runtime: { inventory: () => ({ known: true, items: [{ slot: 0, name: 'minecraft:bow', count: 1 }] }) },
    hands: { canMine: () => false, pick: async () => false, reason: () => '適切なツルハシの装備を確認できません' } }
  const nether = {}, opts = { pending: reason => ({ done: false, reason }), walk: async () => true, recordStep: () => {} }
  const out = await tunnelStep(ctx, nether, { x: 0, y: 73, z: 0 }, { x: 600, z: 0 }, opts)
  assert.match(out.reason, /ツルハシを持っていない/)
  assert.equal(nether.returning, 'supplies')
})

// Live 2026-12-08 21:22-21:31 JST: the stair down met lava ahead and on both sides at (1935, 49, 1489); the tunnel ended
// as walled in and the walk above found no ground from the bottom of the stair. It backs up along its own cells instead.
test('lava ahead and on both sides of the stair: the tunnel steps away and goes round', async () => {
  const special = {}
  for (let y = 30; y <= 52; y++) {
    for (let z = -2; z <= 2; z++) special[`12,${y},${z}`] = lava
    for (let x = 10; x <= 11; x++) { special[`${x},${y},2`] = lava; special[`${x},${y},-2`] = lava }
  }
  const w = world(special)
  let feet = { x: 0, y: 60, z: 0 }
  w.set.set('0,60,0', air); w.set.set('0,61,0', air)
  const nether = {}, lines = []
  const ctx = { getBlock: w.getBlock, log: line => lines.push(line), hands: { canMine: () => true, pick: async () => true, mine: async p => { w.set.set(`${p.x},${p.y},${p.z}`, air); return true } } }
  let ended = false
  for (let i = 0; i < 300 && !ended; i++) {
    const out = await tunnelStep(ctx, nether, feet, { x: 200, z: 0 }, { pending: reason => ({ done: false, reason }), walk: async p => { feet = { ...p }; return true }, recordStep: () => {} })
    if (out === null) ended = true
  }
  assert.ok(!lines.some(line => /地下通路をここまでにします/.test(line)), lines.join('\n'))
  assert.ok(feet.x > 12, 'went round the lava: ' + JSON.stringify(feet) + '\n' + lines.slice(-5).join('\n'))
  const lavaAt = new Set(Object.keys(special))
  for (const k of w.set.keys()) if (w.set.get(k) === air) {
    const [x, y, z] = k.split(',').map(Number)
    for (const [dx, dy, dz] of [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) assert.ok(!lavaAt.has(`${x + dx},${y + dy},${z + dz}`), `opened ${k} next to lava`)
  }
})

test('a tunnel ended walled in while the Bot still stands in it is taken up again with steps back left', async () => {
  const { BACKTRACK_LIMIT } = require('../src/modes/nether/fortress-tunnel')
  const w = world({ '5,50,0': air, '5,51,0': air, '4,51,0': air, '4,52,0': air })
  const nether = { fortressTunnel: { v: 3, goal: { x: 200, z: 0 }, refused: [], dug: ['5,50,0', '5,51,0', '4,51,0', '4,52,0'], stuck: 0, done: true, walled: { x: 5, y: 50, z: 0 } } }
  const ctx = { getBlock: w.getBlock, log () {}, hands: { canMine: () => true, pick: async () => true, mine: async () => true } }
  const out = await tunnelStep(ctx, nether, { x: 5, y: 50, z: 0 }, { x: 200, z: 0 }, { pending: reason => ({ done: false, reason }), walk: async () => true, recordStep: () => {} })
  assert.notEqual(out, null)
  assert.equal(nether.fortressTunnel.done, undefined)
  nether.fortressTunnel = { ...nether.fortressTunnel, done: true, walled: { x: 5, y: 50, z: 0 }, backtracks: BACKTRACK_LIMIT, raises: require('../src/modes/nether/fortress-tunnel').LEVEL_RAISES }
  assert.equal(await tunnelStep(ctx, nether, { x: 5, y: 50, z: 0 }, { x: 200, z: 0 }, { pending: reason => ({ done: false, reason }), walk: async () => true, recordStep: () => {} }), null, 'no steps back and no raise left: stays ended')
})

test('lava on every way on, behind too: the tunnel backs up its own stair one step', async () => {
  const special = { '5,50,0': air, '5,51,0': air, '4,51,0': air, '4,52,0': air }
  for (const k of ['6,49,0', '5,49,1', '5,49,-1', '6,50,0', '5,50,1', '5,50,-1', '3,50,0']) special[k] = lava
  const w = world(special)
  let feet = { x: 5, y: 50, z: 0 }
  const lines = []
  const nether = { fortressTunnel: { v: 3, goal: { x: 200, z: 0 }, refused: [], dug: ['5,50,0', '5,51,0', '4,51,0', '4,52,0'], stuck: 0 } }
  const ctx = { getBlock: w.getBlock, log: line => lines.push(line), hands: { canMine: () => true, pick: async () => true, mine: async () => true } }
  for (let i = 0; i < 3; i++) await tunnelStep(ctx, nether, feet, { x: 200, z: 0 }, { pending: reason => ({ done: false, reason }), walk: async p => { feet = { ...p }; return true }, recordStep: () => {} })
  assert.deepEqual(feet, { x: 4, y: 51, z: 0 }, lines.join('\n'))
  assert.ok(lines.some(line => /掘った通路を 1 マス戻って/.test(line)))
  assert.equal(nether.fortressTunnel.done, undefined)
  assert.ok(nether.fortressTunnel.refused.includes('5,50,0'))
  // What closed each way is said once for the cell (live 2026-12-09 17:33 JST: the line alone did not say).
  const closed = lines.filter(line => /地下通路の次の一歩がありません（5, 50, 0・/.test(line))
  assert.equal(closed.length, 1, lines.join('\n'))
  assert.match(closed[0], /1,-1,0 溶岩のそば/)
})

// Live 2026-12-08 21:40-21:44 JST: 32 steps back at Y48-49, lava beside every way on. The level goes up instead.
test('lava on every way on with no step back left: the tunnel level is raised and the stair climbs', async () => {
  const { BACKTRACK_LIMIT, LEVEL_STEP } = require('../src/modes/nether/fortress-tunnel')
  const special = { '5,50,0': air, '5,51,0': air }
  // Lava under and beside every way on (the level step east is rock but sits on lava's shoulder).
  for (const k of ['6,49,0', '5,49,1', '5,49,-1', '5,50,1', '5,50,-1', '4,50,0', '4,49,0']) special[k] = lava
  const w = world(special)
  let feet = { x: 5, y: 50, z: 0 }
  const lines = []
  const nether = { fortressTunnel: { v: 3, goal: { x: 200, z: 0 }, refused: [], dug: ['5,50,0', '5,51,0'], stuck: 0, backtracks: BACKTRACK_LIMIT } }
  const ctx = { getBlock: w.getBlock, log: line => lines.push(line), hands: { canMine: () => true, pick: async () => true, mine: async p => { w.set.set(`${p.x},${p.y},${p.z}`, air); return true } } }
  const step = () => tunnelStep(ctx, nether, feet, { x: 200, z: 0 }, { pending: reason => ({ done: false, reason }), walk: async p => { feet = { ...p }; return true }, recordStep: () => {} })
  for (let i = 0; i < 3; i++) await step()
  assert.ok(lines.some(line => /通路の高さを Y60 に上げて/.test(line)), lines.join('\n'))
  assert.equal(nether.fortressTunnel.level, 50 + LEVEL_STEP)
  assert.equal(nether.fortressTunnel.done, undefined)
  // From the raised level the stair goes up, not down.
  await step()
  assert.ok(feet.y > 50, JSON.stringify(feet) + '\n' + lines.slice(-3).join('\n'))
})

// Live 2026-12-08 22:47-22:49 JST: 36/36 slots (113 basalt), every cell answered 「持ち物が満杯です。」 and was refused,
// and the tunnel turned between four dead ends 99 times.
test('a cell refused for a full bag is kept, not taken for a dead end', async () => {
  const w = world({ '0,73,0': air, '0,74,0': air })
  let full = true
  const ctx = { getBlock: w.getBlock, log () {}, hands: { canMine: () => !full, pick: async () => true, reason: () => '0,72,0: 持ち物が満杯です。', mine: async p => { w.set.set(`${p.x},${p.y},${p.z}`, air); return true } } }
  const nether = {}, opts = { pending: reason => ({ done: false, reason }), walk: async () => true, recordStep: () => {} }
  const first = await tunnelStep(ctx, nether, { x: 0, y: 73, z: 0 }, { x: 600, z: 0 }, opts)
  assert.match(first.reason, /持ち物が満杯のため/)
  assert.equal(nether.fortressTunnel.refused.length, 0)
  full = false
  const next = await tunnelStep(ctx, nether, { x: 0, y: 73, z: 0 }, { x: 600, z: 0 }, opts)
  assert.match(next.reason, /地下/)
  assert.doesNotMatch(next.reason, /満杯|掘れない/)
})

// Live 2026-12-08 22:43:29-22:43:32 JST: back at the gate after a death, the tunnel kept two raises spent on the trip
// before and climbed to Y93 at once.
test('a new trip far from where the tunnel last stood starts with its level and raises unused', async () => {
  const w = world({ '0,73,0': air, '0,74,0': air })
  const ctx = { getBlock: w.getBlock, log () {}, hands: { canMine: () => true, pick: async () => true, mine: async p => { w.set.set(`${p.x},${p.y},${p.z}`, air); return true } } }
  const opts = { pending: reason => ({ done: false, reason }), walk: async () => true, recordStep: () => {} }
  const nether = { fortressTunnel: { v: 3, goal: { x: 600, z: 0 }, refused: [], dug: [], stuck: 0, level: 59, raises: 2, backtracks: 32, lastAt: { x: 20, y: 58, z: 80 } } }
  await tunnelStep(ctx, nether, { x: 0, y: 73, z: 0 }, { x: 600, z: 0 }, opts)
  assert.equal(nether.fortressTunnel.raises, undefined)
  assert.equal(nether.fortressTunnel.level, undefined)
  assert.equal(nether.fortressTunnel.backtracks, undefined)
  const near = { fortressTunnel: { v: 3, goal: { x: 600, z: 0 }, refused: [], dug: [], stuck: 0, level: 59, raises: 2, lastAt: { x: 2, y: 73, z: 0 } } }
  await tunnelStep(ctx, near, { x: 0, y: 73, z: 0 }, { x: 600, z: 0 }, opts)
  assert.equal(near.fortressTunnel.raises, 2, 'the same trip keeps its raises')
})

// Live 2026-12-09 03:03 JST: at the gate (1932, 73, 1454) the portal's obsidian and lava closed every way, and the
// level was raised Y83 → Y93 → Y103 within four seconds from the same cell, then the tunnel stayed ended.
test('a second raise from the same cell is not made: the tunnel ends for the walk above to move the Bot', async () => {
  const special = {}
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (let y = 72; y <= 76; y++) special[`${dx},${y},${dz}`] = lava
  const w = world({ ...special, '0,73,0': air, '0,74,0': air })
  const lines = []
  const ctx = { getBlock: w.getBlock, log: line => lines.push(line), hands: { canMine: () => true, pick: async () => true, mine: async () => true } }
  const nether = {}, opts = { pending: reason => ({ done: false, reason }), walk: async () => true, recordStep: () => {} }
  let out
  for (let i = 0; i < 8 && out !== null; i++) out = await tunnelStep(ctx, nether, { x: 0, y: 73, z: 0 }, { x: 600, z: 0 }, opts)
  assert.equal(out, null, lines.join('\n'))
  assert.equal(nether.fortressTunnel.raises, 1, lines.join('\n'))
  assert.equal(nether.fortressTunnel.done, true)
  assert.equal(lines.filter(line => /通路の高さを/.test(line)).length, 1)
})
