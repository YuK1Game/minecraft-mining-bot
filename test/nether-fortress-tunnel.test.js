'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { tunnelStep, reopen, checkStep, TUNNEL_Y, FORTRESS_Y, NEAR_M, HOP, PLAN_V } = require('../src/modes/nether/fortress-tunnel')
const { findPath } = require('../src/modes/nether/tunnel-path')

const rock = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
const lava = { known: true, name: 'minecraft:lava', boundingBox: 'empty', extra: [] }
const brick = { known: true, name: 'minecraft:nether_bricks', boundingBox: 'block', extra: [] }

// Rock everywhere but the cells named, or what `shape(x, y, z)` answers.
function world (special = {}, shape = null) {
  const set = new Map(Object.entries(special))
  return { set, getBlock: (x, y, z) => set.get(`${x},${y},${z}`) ?? shape?.(x, y, z) ?? rock }
}
const hands = w => ({ canMine: () => true, pick: async () => true, mine: async p => { w.set.set(`${p.x},${p.y},${p.z}`, air); return true } })
const pending = reason => ({ done: false, reason })
const SIDES = [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]

test('a survey above the predicted fortress keeps descending through the height where the gate was recorded', async () => {
  const { survey } = require('../src/modes/dragon-nether-route')
  const w = world(), at = { x: -136, y: 96, z: -386 }
  const dug = []
  for (let i = 0; i < 7; i++) for (const dy of [0, 1, 2]) {
    const key = [at.x, at.y + i + dy, at.z + i].join()
    w.set.set(key, air); dug.push(key)
  }
  const n = { gate: { x: 8, y: 96, z: 5 }, fortressGuess: { x: -136, y: 96, z: -392 },
    fortressTunnel: { v: PLAN_V, goal: { x: -136, z: -392 }, dug } }
  let feet = { ...at, x: at.x + 0.5, z: at.z + 0.5 }
  const ctx = { getBlock: w.getBlock, getFeet: () => feet, where: () => ({ ...feet, y: feet.y + 1.62 }), shared: {},
    runtime: { host: () => ({ world: {}, entities: { nearby: () => [] } }) },
    hands: { ...hands(w), walk: async p => { feet = { ...p }; return true } } }
  for (let i = 0; i < 5; i++) await survey(ctx, n)
  assert.ok(feet.y < 96, JSON.stringify(feet))
  assert.equal(n.fortress ?? null, null)
  assert.deepEqual(n.fortressGuessesTried, [])
})

test('an enclosed ore pocket alongside a finished tunnel is not a gallery to route around', async () => {
  const { exposedEdge } = require('../src/modes/nether/tunnel-path')
  const dug = [], y = TUNNEL_Y, w = world()
  for (let z = 0; z <= 38; z++) for (const h of [y, y + 1]) {
    const id = [0, h, z].join()
    w.set.set(id, air)
    dug.push(id)
  }
  for (const [x, h] of [[1, y], [1, y + 1], [1, y + 2]]) w.set.set([x, h, 4].join(), air)
  assert.equal(exposedEdge(w.getBlock, { x: 0, y, z: 4 }, new Set(dug)), false)
  const n = { fortressTunnel: { v: PLAN_V, goal: { x: 60, z: 300 }, dug } }
  const walked = []
  const out = await tunnelStep({ getBlock: w.getBlock, hands: hands(w), shared: {} }, n, { x: 0, y, z: 0 }, { x: 60, z: 300 },
    { pending, walk: async p => { walked.push(p); return true }, recordStep: () => {} })
  assert.match(out.reason, /掘ってある地下通路/)
  assert.deepEqual(walked, [{ x: 0, y, z: HOP }])
  w.set.set([2, y, 4].join(), { known: false })
  assert.equal(exposedEdge(w.getBlock, { x: 0, y, z: 4 }, new Set(dug)), true)
})

test('a high tunnel keeps rock between its head and a gallery open beside it, including a previously cut approach', async () => {
  const y = TUNNEL_Y
  const w = world({}, (x, h, z) => x >= 3 && x < 16 && z < 0 && h >= y + 1 && h < y + 6 ? air : rock)
  const at = { x: 0, y, z: 0 }, goal = { x: 200, y: 60, z: 0 }
  const safe = p => p.x < 3 || p.z > 0 || p.y < y
  const route = findPath(w.getBlock, at, goal, { level: y, dug: new Set() })
  assert.ok(route.path.length > 4)
  assert.ok(route.path.every(safe), JSON.stringify(route.path))
  const dug = []
  for (let x = 0; x <= 8; x++) for (const h of [y, y + 1]) {
    dug.push([x, h, 0].join())
    w.set.set([x, h, 0].join(), air)
  }
  const n = { fortressTunnel: { v: PLAN_V, goal: { x: 200, z: 0 }, dug } }, walked = []
  const ctx = { getBlock: w.getBlock, hands: hands(w), shared: {} }
  await tunnelStep(ctx, n, at, goal, { pending, walk: async p => { walked.push(p); return true }, recordStep: () => {} })
  assert.ok(walked.length && walked.every(safe), JSON.stringify(walked))
})

test('a step that would open a cell beside lava is refused; terrain not received is never opened, the floor too', () => {
  const w = world({ '11,40,0': lava })
  // Level step east to (10,40,0): cell (10,40,0) has lava at (11,40,0) beside it.
  assert.equal(checkStep(w.getBlock, { x: 9, y: 40, z: 0 }, { x: 10, y: 40, z: 0 }).why, 'lava')
  assert.equal(checkStep(w.getBlock, { x: 9, y: 40, z: 0 }, { x: 9, y: 40, z: 1 }).ok, true)
  const unknown = { getBlock: (x, y, z) => x === 10 && y === 41 ? { known: false } : rock }
  assert.equal(checkStep(unknown.getBlock, { x: 9, y: 40, z: 0 }, { x: 10, y: 40, z: 0 }).why, 'unknown')
  // A floor not received is waited for, not taken for a missing one (it was given up for good as 「床なし」).
  const noFloor = { getBlock: (x, y, z) => x === 10 && y === 39 ? { known: false } : rock }
  assert.equal(checkStep(noFloor.getBlock, { x: 9, y: 40, z: 0 }, { x: 10, y: 40, z: 0 }).why, 'unknown')
  assert.equal(checkStep(world({ '10,39,0': air }).getBlock, { x: 9, y: 40, z: 0 }, { x: 10, y: 40, z: 0 }).why, 'floor')
})

// Live 2026-12-09 18:52-18:57 JST: south of the gate the rock at Y47-71 ends in a cavern with no floor, and the tunnel
// that ran at Y40-69 stood at its rim 65 m from the gate for two days. It runs under the roof instead, over the cavern.
test('from the gate the tunnel climbs into the high rock, runs over a cavern with no floor, and comes down to the fortress', async () => {
  // A cavern from z 30 to z 300 between Y32 and Y100 with the lava sea under it; a lava pocket on the tunnel's line;
  // the fortress: a brick floor with an open corridor over it at the height the tunnel comes down to, round the
  // predicted centre at z 400.
  const shape = (x, y, z) => {
    if (z >= 30 && z <= 300 && y <= 100) return y <= 31 ? lava : y >= 32 ? air : null
    if (z >= 150 && z <= 152 && y >= TUNNEL_Y && y <= TUNNEL_Y + 1 && Math.abs(x) <= 1) return lava
    if (z >= 380 && z <= 420 && Math.abs(x) <= 6) return y === FORTRESS_Y - 1 ? brick : y >= FORTRESS_Y && y <= FORTRESS_Y + 3 ? air : null
    return null
  }
  const w = world({ '0,73,0': air, '0,74,0': air }, shape)
  let feet = { x: 0, y: 73, z: 0 }
  const nether = {}, mined = [], said = [], path = [feet]
  // The goal's ledger is told how near the tunnel is: nearer than ever by 16 m is progress (live 2026-12-09 23:24 JST:
  // 「目的 nether#26 が 5 分進んでいません」 while the tunnel advanced 460 m).
  let clock = 0
  const shared = {}, ledger = require('../src/modes/goal/goal-ledger').createGoalLedger({ shared, now: () => clock })
  ledger.open('nether')
  let progressed = 0
  const goal = { mark: (key, value, by) => { const ok = ledger.mark(key, value, by); if (ok) progressed++; return ok } }
  const ctx = { goal, getBlock: w.getBlock, log: line => said.push(line), hands: { ...hands(w), mine: async p => { mined.push(p); w.set.set(`${p.x},${p.y},${p.z}`, air); return true } } }
  let ended = false
  for (let i = 0; i < 900 && !ended; i++) {
    const before = feet, digs = mined.length
    const out = await tunnelStep(ctx, nether, feet, { x: 0, z: 400 }, { pending, walk: async p => { feet = { ...p }; return true }, recordStep: () => {} })
    if (out === null) ended = true
    else path.push(feet)
    // A step that digs moves one block.
    if (mined.length > digs) assert.ok(Math.abs(feet.x - before.x) + Math.abs(feet.z - before.z) <= 1 && Math.abs(feet.y - before.y) <= 1)
  }
  assert.equal(ended, true, JSON.stringify(feet) + '\n' + said.join('\n'))
  assert.equal(nether.fortressTunnel.done, true)
  assert.equal(nether.fortressTunnel.walled, undefined, said.join('\n'))
  assert.ok(path.some(p => p.y === TUNNEL_Y), 'reached the tunnel level')
  assert.ok(path.filter(p => p.z >= 30 && p.z <= 300).every(p => p.y > 100), 'over the cavern, in the rock')
  assert.ok(Math.hypot(feet.x, feet.z - 400) <= NEAR_M && feet.y === FORTRESS_Y, JSON.stringify(feet))
  assert.equal(w.getBlock(feet.x, FORTRESS_Y - 1, feet.z).name, 'minecraft:nether_bricks', 'stands on the fortress floor')
  assert.match(said.join('\n'), /地下通路から要塞の近くへ出ました/)
  assert.ok(progressed >= 20, `400 m of tunnel is progress of the goal about every 16 m (${progressed} marks)`)
  assert.deepEqual(Object.keys(shared.dragonGoal.marks), ['tunnel:0,400'])
  // No opened cell touches lava.
  for (const p of mined) for (const [dx, dy, dz] of SIDES) assert.notEqual(w.getBlock(p.x + dx, p.y + dy, p.z + dz).name, 'minecraft:lava', `opened ${p.x},${p.y},${p.z} next to lava`)
})

// Live 2026-12-08 04:00-04:08 JST: the cells of a stair down were taken bottom first, the lowest showed no face in sight,
// and every stair was refused 「掘れないブロックを避けて地下通路の向きを変えます」 (47 times, never below Y73).
test('a stair is dug from the top, so each cell shows a face when it is taken', async () => {
  const w = world({ '0,100,0': air, '0,101,0': air })
  const exposed = p => SIDES.slice(1).some(([dx, dy, dz]) => w.getBlock(p.x + dx, p.y + dy, p.z + dz).name === 'minecraft:air')
  let feet = { x: 0, y: 100, z: 0 }
  const nether = {}, said = []
  const ctx = { getBlock: w.getBlock, log () {}, hands: { ...hands(w), canMine: exposed } }
  // Within NEAR_M of the goal the way goes down to the fortress's height.
  for (let i = 0; i < 12; i++) {
    const out = await tunnelStep(ctx, nether, feet, { x: 40, z: 0 }, { pending, walk: async p => { feet = { ...p }; return true }, recordStep: () => {} })
    said.push(out?.reason)
  }
  assert.equal(said.some(r => /掘れないブロック/.test(r ?? '')), false, said.join('\n'))
  assert.ok(feet.y <= 100 - 10, JSON.stringify(feet))
})

test('with no way nearer in the rock the tunnel ends and says what closed it; it begins again 16 m away, and a plan of the older rule starts again', async () => {
  // A pillar of rock in a void: no floor on any side, at any height.
  const island = (x, y, z) => Math.abs(x) <= 1 && (Math.abs(z) <= 1 || Math.abs(z - 21) <= 1) ? null : air
  const w = world({ '0,114,1': air, '0,115,1': air, '0,114,22': air, '0,115,22': air }, island)
  const said = []
  const ctx = { getBlock: w.getBlock, log: line => said.push(line), hands: hands(w) }
  let clock = 1000
  const opts = { pending, walk: async () => true, recordStep: () => {}, now: () => clock }
  const nether = {}
  // The pillar's own edge is one step nearer; from there no cell is.
  assert.equal(await tunnelStep(ctx, nether, { x: 0, y: 114, z: 1 }, { x: 0, z: 600 }, opts), null)
  assert.deepEqual(nether.fortressTunnel.walled, { x: 0, y: 114, z: 1 })
  assert.match(said.join('\n'), /近づく道が岩の中に見つからないため、地下通路をここまでにします（0, 114, 1・高さの目標 Y114・\d+ マス調べて、床なし \d+・溶岩 0・未受信 0・落ちる物 0）/)
  assert.equal(await tunnelStep(ctx, nether, { x: 1, y: 114, z: 0 }, { x: 0, z: 600 }, opts), null, 'still near where it ended')
  // 16 m away it is asked again (and ends there again, on the other pillar), but not within the minute: walking
  // back along its own tunnel and forward again finds the same end.
  assert.equal(await tunnelStep(ctx, nether, { x: 0, y: 114, z: 22 }, { x: 0, z: 600 }, opts), null)
  assert.deepEqual(nether.fortressTunnel.walled, { x: 0, y: 114, z: 1 })
  clock += 61000
  await tunnelStep(ctx, nether, { x: 0, y: 114, z: 22 }, { x: 0, z: 600 }, opts)
  assert.deepEqual(nether.fortressTunnel.walled, { x: 0, y: 114, z: 22 })
  // The older rule's plan: its refusals, level and end are dropped, its dug cells kept.
  const rockWorld = world({ '0,73,0': air, '0,74,0': air })
  const old = { fortressTunnel: { v: 3, goal: { x: 600, z: 0 }, refused: ['1,72,0'], dug: ['5,5,5'], stuck: 3, level: 60, raises: 3, done: true, goldTaken: 2 } }
  assert.notEqual(await tunnelStep({ getBlock: rockWorld.getBlock, log () {}, hands: hands(rockWorld) }, old, { x: 0, y: 73, z: 0 }, { x: 600, z: 0 }, opts), null)
  assert.equal(old.fortressTunnel.v, PLAN_V)
  assert.equal(old.fortressTunnel.dug.includes('5,5,5'), true)
  assert.equal(old.fortressTunnel.refused, undefined)
  assert.equal(old.fortressTunnel.raises, undefined)
  assert.equal(old.fortressTunnel.goldTaken, 2)
})

// Live 2026-12-08 07:07:40 JST: the bow still held after a ghast; every cell was checked before the pickaxe was taken
// and refused 「適切なツルハシの装備を確認できません」, so the tunnel only turned at the gate.
test('the pickaxe is taken in hand before a cell is judged unminable', async () => {
  const w = world({ '0,73,0': air, '0,74,0': air })
  let holding = 'bow'
  const ctx = { getBlock: w.getBlock, log () {}, hands: { ...hands(w), canMine: () => holding === 'pickaxe', pick: async () => { holding = 'pickaxe'; return true } } }
  const nether = {}
  const out = await tunnelStep(ctx, nether, { x: 0, y: 73, z: 0 }, { x: 600, z: 0 }, { pending, walk: async () => true, recordStep: () => {} })
  assert.doesNotMatch(out.reason, /掘れないブロック/)
  assert.equal(nether.fortressTunnel.blocked, undefined)
})

// Live 2026-12-08 07:51:57-07:52:15 JST: fights by the gate kept the sword in hand; each cell of the way down was
// refused 「適切なツルハシの装備を確認できません」 although the iron pickaxe was carried.
test('a cell refused only for the hand is kept and tried again', async () => {
  const w = world({ '0,73,0': air, '0,74,0': air })
  let fights = 2
  const ctx = { getBlock: w.getBlock, log () {}, hands: { ...hands(w),
    canMine: () => fights === 0, pick: async () => { fights = Math.max(0, fights - 1); return true },
    reason: () => '適切なツルハシの装備を確認できません: blackstone' } }
  const nether = {}, opts = { pending, walk: async () => true, recordStep: () => {} }
  const first = await tunnelStep(ctx, nether, { x: 0, y: 73, z: 0 }, { x: 600, z: 0 }, opts)
  assert.match(first.reason, /ツルハシを持ち直して/)
  assert.equal(nether.fortressTunnel.blocked, undefined)
  const next = await tunnelStep(ctx, nether, { x: 0, y: 73, z: 0 }, { x: 600, z: 0 }, opts)
  assert.doesNotMatch(next.reason, /掘れないブロック|持ち直して/)
})

// Live 2026-12-08 09:40-09:47 JST: 「地下通路のブロックを掘っています」 for seven minutes by the gate, no reason logged.
test('a cell the dig fails on again and again is said with its reason, then left out for ten minutes and gone round', async () => {
  const w = world({ '0,73,0': air, '0,74,0': air })
  const said = []
  let failing = true, clock = 1000
  const ctx = { getBlock: w.getBlock, log: line => said.push(line), hands: { ...hands(w), mine: async p => { if (failing) return false; w.set.set(`${p.x},${p.y},${p.z}`, air); return true }, why: () => 'MINE_FAILED:test' } }
  let feet = { x: 0, y: 73, z: 0 }
  const nether = {}, opts = { pending, walk: async p => { feet = { ...p }; return true }, recordStep: () => {}, now: () => clock }
  const out = await tunnelStep(ctx, nether, feet, { x: 600, z: 0 }, opts)
  assert.match(out.reason, /MINE_FAILED:test/)
  const first = nether.fortressTunnel.path[1]
  for (let i = 0; i < 3; i++) await tunnelStep(ctx, nether, feet, { x: 600, z: 0 }, opts)
  assert.deepEqual(Object.keys(nether.fortressTunnel.blocked), [`${first.x},${first.y},${first.z}`])
  assert.ok(said.some(line => /4 回掘れなかった/.test(line)), said.join('\n'))
  // The next way leaves that cell out.
  failing = false
  await tunnelStep(ctx, nether, feet, { x: 600, z: 0 }, opts)
  assert.equal(nether.fortressTunnel.path.some(p => p.x === first.x && p.y === first.y && p.z === first.z), false)
  // Ten minutes on it may be asked again.
  clock += 11 * 60000
  delete nether.fortressTunnel.path
  await tunnelStep(ctx, nether, feet, { x: 600, z: 0 }, opts)
  assert.deepEqual(Object.keys(nether.fortressTunnel.blocked ?? {}), [])
})

// Live 2026-12-08 12:56-13:06 JST: the iron pickaxe broken, 「ツルハシを持ち直してから地下通路を掘ります」 for ten minutes.
test('with no working pickaxe carried, the tunnel sends the Bot back for one', async () => {
  const w = world({ '0,73,0': air, '0,74,0': air })
  const ctx = { getBlock: w.getBlock, log: () => {}, runtime: { inventory: () => ({ known: true, items: [{ slot: 0, name: 'minecraft:bow', count: 1 }] }) },
    hands: { canMine: () => false, pick: async () => false, reason: () => '適切なツルハシの装備を確認できません' } }
  const nether = {}, opts = { pending, walk: async () => true, recordStep: () => {} }
  const out = await tunnelStep(ctx, nether, { x: 0, y: 73, z: 0 }, { x: 600, z: 0 }, opts)
  assert.match(out.reason, /ツルハシがなくなったため、地上へ戻って用意します/)
  assert.equal(nether.returning, 'supplies')
})

// Live 2026-12-08 22:47-22:49 JST: 36/36 slots with 113 basalt; each dig was refused 「持ち物が満杯です。」 and every
// way on was taken for a dead end, 99 times in six minutes.
test('a cell refused for a full bag is kept, not taken for a dead end', async () => {
  const w = world({ '0,73,0': air, '0,74,0': air })
  let full = true
  const ctx = { getBlock: w.getBlock, log () {}, hands: { ...hands(w), canMine: () => !full, reason: () => '持ち物が満杯です。' } }
  const nether = {}, opts = { pending, walk: async () => true, recordStep: () => {} }
  const out = await tunnelStep(ctx, nether, { x: 0, y: 73, z: 0 }, { x: 600, z: 0 }, opts)
  assert.match(out.reason, /持ち物が満杯のため、空きを作ってから/)
  assert.equal(nether.fortressTunnel.blocked, undefined)
  full = false
  const next = await tunnelStep(ctx, nether, { x: 0, y: 73, z: 0 }, { x: 600, z: 0 }, opts)
  assert.match(next.reason, /掘ります/)
})

// Live 2026-12-09 19:06 JST: 「掘れないブロックを避けて…（1953, 71, 1511 basalt・通常の地面に静止していることを確認できません。）」.
test('a cell refused because the Bot is not at rest is asked again, not given up', async () => {
  const w = world({ '0,73,0': air, '0,74,0': air })
  let moving = 3
  const ctx = { getBlock: w.getBlock, log () {}, hands: { ...hands(w), canMine: () => moving-- <= 0, reason: () => '通常の地面に静止していることを確認できません。' } }
  const nether = {}, opts = { pending, walk: async () => true, recordStep: () => {} }
  const out = await tunnelStep(ctx, nether, { x: 0, y: 73, z: 0 }, { x: 600, z: 0 }, opts)
  assert.match(out.reason, /足元が落ち着いてから地下通路を掘ります/)
  assert.equal(nether.fortressTunnel.blocked, undefined)
  const next = await tunnelStep(ctx, nether, { x: 0, y: 73, z: 0 }, { x: 600, z: 0 }, opts)
  assert.match(next.reason, /掘ります（要塞まで/)
  assert.equal(nether.fortressTunnel.stateFail, undefined)
})

// Live 2026-12-09 18:49-18:51 JST: the tunnel of the earlier trips was walked a cell a call, 35 m in two minutes.
test('cells already open are walked several at a time, and the dug tunnel is the way taken', async () => {
  const special = {}
  // A tunnel dug before, along z at the tunnel's level, one cell to the side of the straight line.
  const dug = []
  for (let z = 0; z <= 40; z++) for (const y of [TUNNEL_Y, TUNNEL_Y + 1]) { special[`1,${y},${z}`] = air; dug.push(`1,${y},${z}`) }
  const w = world(special)
  let feet = { x: 1, y: TUNNEL_Y, z: 0 }
  const walks = [], mined = []
  const ctx = { getBlock: w.getBlock, log () {}, hands: { ...hands(w), mine: async p => { mined.push(p); return true } } }
  const nether = { fortressTunnel: { v: PLAN_V, goal: { x: 0, z: 600 }, dug } }
  for (let i = 0; i < 5; i++) {
    const out = await tunnelStep(ctx, nether, feet, { x: 0, z: 600 }, { pending, walk: async p => { walks.push(p); feet = { ...p }; return true }, recordStep: () => {} })
    assert.match(out.reason, /掘ってある地下通路を進みます/)
  }
  assert.equal(mined.length, 0)
  assert.deepEqual(walks.map(p => p.z), [HOP, 2 * HOP, 3 * HOP, 4 * HOP, 5 * HOP])
  assert.ok(walks.every(p => p.x === 1 && p.y === TUNNEL_Y))
  // A hop that is refused is taken a cell at a time from there.
  const first = await tunnelStep(ctx, nether, { x: 1, y: TUNNEL_Y, z: 0 }, { x: 0, z: 600 }, { pending, walk: async () => false, recordStep: () => {} })
  assert.match(first.reason, /掘ってある地下通路を進みます/)
  const single = []
  await tunnelStep(ctx, nether, { x: 1, y: TUNNEL_Y, z: 0 }, { x: 0, z: 600 }, { pending, walk: async p => { single.push(p); return true }, recordStep: () => {} })
  assert.deepEqual(single, [{ x: 1, y: TUNNEL_Y, z: 1 }])
})

test('terrain not received ahead is waited for, then the tunnel ends for the walk above', async () => {
  // Rock received only round the Bot.
  const near = (x, y, z) => Math.abs(x) <= 1 && Math.abs(z) <= 1 ? null : { known: false }
  const w = world({ '0,114,0': air, '0,115,0': air }, near)
  const ctx = { getBlock: w.getBlock, log () {}, hands: hands(w) }
  const nether = {}, opts = { pending, walk: async () => true, recordStep: () => {} }
  let out = null
  for (let i = 0; i < 40; i++) {
    out = await tunnelStep(ctx, nether, { x: 0, y: 114, z: 0 }, { x: 0, z: 600 }, opts)
    assert.match(out.reason, /地形を受信しています/)
  }
  assert.equal(await tunnelStep(ctx, nether, { x: 0, y: 114, z: 0 }, { x: 0, z: 600 }, opts), null)
  assert.ok(nether.fortressTunnel.walled)
})

test('a tunnel that ended is taken up again by the gate, but one that found no way not within the minute', () => {
  const done = { done: true, path: [] }
  assert.equal(reopen(done, 5000), true)
  assert.equal(done.done, undefined)
  const walled = { done: true, walled: { x: 0, y: 73, z: 0 }, walledAt: 1000 }
  assert.equal(reopen(walled, 30000), false)
  assert.equal(walled.done, true)
  assert.equal(reopen(walled, 62000), true)
  assert.equal(walled.walled, undefined)
  assert.equal(reopen({}, 1), false)
})

test('the search goes round a lava lake at the tunnel level by a few steps up or down, and counts what closed the straight way', () => {
  const lake = (x, y, z) => z >= 10 && z <= 30 && Math.abs(x) <= 20 && y === 114 ? lava : null
  const w = world({}, lake)
  const found = findPath(w.getBlock, { x: 0, y: 114, z: 0 }, { x: 0, z: 600 }, { level: 114 })
  assert.equal(found.reached, true)
  assert.ok(found.why.lava > 0)
  assert.ok(found.searched < 600, String(found.searched))
  // Each step is one the tunnel's rule allows from the cell before it.
  let at = { x: 0, y: 114, z: 0 }
  for (const p of found.path) { assert.equal(checkStep(w.getBlock, at, p).ok, true, JSON.stringify(p)); at = p }
  assert.ok(600 - at.z + Math.abs(at.y - 114) <= 600 - 12)
})

// Live 2026-12-09 20:24-20:31 JST, (1960, 114, 1470): the two stone pickaxes broke on the stairs up from the gate, the
// diamond one stood at the 300 uses the hands keep for obsidian, and each cell answered 「4 回掘れなかったため、向きを
// 変えます（理由不明）」: 400 turns in seven minutes between Y109 and Y114, 627 m from the fortress.
test('with no pickaxe the hands take for rock, the tunnel sends the Bot back for pickaxes and gives up no cell', async () => {
  const w = world({ '0,114,0': air, '0,115,0': air })
  const row = (slot, name, left, known = true) => ({ slot, name: 'minecraft:' + name, count: 1, durabilityKnown: known, durabilityRemaining: left })
  let bag = [row(0, 'diamond_pickaxe', 300), { slot: 1, name: 'minecraft:cobblestone', count: 64 }]
  const nether = {}, said = []
  let asked = 0
  const ctx = {
    getBlock: w.getBlock, log: line => said.push(line), runtime: { inventory: () => ({ items: bag }) },
    // The hands as they are: no pickaxe chosen, so `pick` answers false at once.
    hands: { canMine: () => true, pick: async () => { asked++; return false }, mine: async () => false }
  }
  const opts = { pending, walk: async () => true, recordStep: () => {} }
  const out = await tunnelStep(ctx, nether, { x: 0, y: 114, z: 0 }, { x: 0, z: 600 }, opts)
  assert.match(out.reason, /岩に使えるツルハシがなくなったため、地上へ戻って用意します（要塞まで約 600m・diamond_pickaxe の残り 300 回は黒曜石と鉱石のために残します）/)
  assert.equal(nether.returning, 'supplies')
  assert.equal(asked, 0, 'no dig is tried')
  assert.equal(nether.fortressTunnel.digFail, undefined)
  assert.deepEqual(Object.keys(nether.fortressTunnel.blocked ?? {}), [])
  assert.equal(said.filter(line => /掘れなかった/.test(line)).length, 0)

  // A pickaxe whose wear has not been received is no proof: the dig is tried as before.
  delete nether.returning
  bag = [row(0, 'diamond_pickaxe', null, false)]
  await tunnelStep(ctx, nether, { x: 0, y: 114, z: 0 }, { x: 0, z: 600 }, opts)
  assert.equal(nether.returning, undefined)
  assert.ok(asked > 0)

  // With a stone pickaxe beside the kept diamond one the tunnel goes on.
  bag = [row(0, 'diamond_pickaxe', 300), row(2, 'stone_pickaxe', 0)]
  const on = { ...ctx, hands: hands(w) }
  const next = await tunnelStep(on, nether, { x: 0, y: 114, z: 0 }, { x: 0, z: 600 }, opts)
  assert.match(next.reason, /要塞へ向かう地下通路を掘ります/)
  assert.equal(nether.returning, undefined)
})

// Live 2026-12-09 23:29:51 JST: 「岩に使えるツルハシがなくなったため、地上へ戻って用意します（要塞まで約 32m・diamond_pickaxe
// の残り 273 回は黒曜石と鉱石のために残します）」 at (1960, 68, 2072), and a walk of 600 m back to the gate.
test('with the stone pickaxes gone a few cells from the end, the tunnel is finished with the diamond pickaxe and says so once', async () => {
  const { digTool, finishWith, LAST_KEEP } = require('../src/modes/dig-tool')
  const w = world({ '0,68,568': air, '0,69,568': air })
  const row = (slot, name, left) => ({ slot, name: 'minecraft:' + name, count: 1, durabilityKnown: true, durabilityRemaining: left })
  const bag = [row(0, 'diamond_pickaxe', 273), { slot: 1, name: 'minecraft:cobblestone', count: 64 }]
  // The cell the Bot stands in is one of its own tunnel.
  const nether = { fortressTunnel: { v: PLAN_V, goal: { x: 0, z: 600 }, dug: ['0,68,568'] } }, said = []
  // The hands as they are: the pickaxe is the one dig-tool.js chooses, and each cell opened is one use.
  const ctx = { getBlock: w.getBlock, log: line => said.push(line), runtime: { inventory: () => ({ items: bag }) },
    hands: { canMine: p => !!digTool(bag, w.getBlock(p.x, p.y, p.z).name), pick: async p => !!digTool(bag, w.getBlock(p.x, p.y, p.z).name),
      mine: async p => { if (!digTool(bag, w.getBlock(p.x, p.y, p.z).name)) return false; bag[0].durabilityRemaining--; w.set.set(`${p.x},${p.y},${p.z}`, air); return true } } }
  let feet = { x: 0, y: 68, z: 568 }
  try {
    let ended = false
    for (let i = 0; i < 200 && !ended; i++) ended = await tunnelStep(ctx, nether, feet, { x: 0, z: 600 }, { pending, walk: async p => { feet = { ...p }; return true }, recordStep: () => {} }) === null
    assert.equal(nether.returning, undefined, said.join('\n'))
    assert.equal(ended, true, JSON.stringify(feet) + '\n' + said.join('\n'))
    assert.equal(nether.fortressTunnel.walled, undefined)
    assert.equal(said.filter(line => /石のツルハシがなくなったため、地下通路の残り約 72 マスは diamond_pickaxe（残り 273 回）で掘り切ります（黒曜石と鉱石のために 100 回は残します）/.test(line)).length, 1, said.join('\n'))
    assert.ok(bag[0].durabilityRemaining >= LAST_KEEP && bag[0].durabilityRemaining < 273, String(bag[0].durabilityRemaining))

    // The same pickaxe 120 m out (256 cells) is not enough: the Bot goes back for pickaxes as before.
    const far = world({ '0,114,480': air, '0,115,480': air }), other = {}
    bag[0].durabilityRemaining = 273
    const out = await tunnelStep({ ...ctx, getBlock: far.getBlock }, other, { x: 0, y: 114, z: 480 }, { x: 0, z: 600 }, { pending, walk: async () => true, recordStep: () => {} })
    assert.match(out.reason, /岩に使えるツルハシがなくなったため、地上へ戻って用意します（要塞まで約 120m/)
    assert.equal(other.returning, 'supplies')
  } finally { finishWith(0) }
})

// Live 2026-12-10 07:19-08:05 JST: the stairs down to the warped forest's mouth went (1944, 92, 1811) → (1944, 91,
// 1812) → (1944, 90, 1811), the third step's headroom being the first step's floor, and the walk back stood under it.
test('stairs down do not take the floor of their own upper steps or of the tunnel on record: every step can be walked back up', () => {
  const { stepCells } = require('../src/modes/nether/tunnel-cells')
  const { standsOn } = require('../src/modes/nether/tunnel-path')
  const w = world()
  // Straight down under the start: the way must wind, forty levels.
  let at = { x: 0, y: 100, z: 0 }
  const feet = [at], opened = new Set()
  for (let round = 0; round < 12 && at.y > 62; round++) {
    const found = findPath(w.getBlock, at, { x: 0, z: 0 }, { level: 60, dug: opened })
    assert.ok(found.path.length, JSON.stringify(found.why))
    for (const next of found.path) {
      for (const c of stepCells(at, next).open) {
        // No cell opened is the floor of a feet cell walked before.
        assert.equal(feet.some(f => f.x === c.x && f.z === c.z && f.y === c.y + 1), false, `step to ${next.x},${next.y},${next.z} opens the floor of an earlier step at ${c.x},${c.y + 1},${c.z}`)
        opened.add(`${c.x},${c.y},${c.z}`); w.set.set(`${c.x},${c.y},${c.z}`, air)
      }
      at = next; feet.push(at)
    }
  }
  assert.ok(at.y <= 62, JSON.stringify(at))
  // The rule itself: a cell under a recorded feet cell (itself and the cell over it dug), or under a step just taken.
  assert.equal(standsOn({ x: 5, y: 69, z: 5 }, null, new Set(['5,70,5', '5,71,5'])), true)
  assert.equal(standsOn({ x: 5, y: 69, z: 5 }, null, new Set(['5,70,5'])), false)
  assert.equal(standsOn({ x: 5, y: 69, z: 5 }, { p: { x: 6, y: 69, z: 5 }, from: { p: { x: 5, y: 70, z: 5 }, from: null } }, null), true)
})

// Live 2026-12-10 13:47 JST: by a bastion's wall the tunnel dug a gilded blackstone (piglins anger at it).
test('a return halted with only its trailing edge on a stair restores footing before digging', async () => {
  const w = world({ '0,61,0': air, '0,62,0': air, '0,63,0': air, '0,62,1': air, '0,63,1': air })
  const at = { x: 0, y: 62, z: 0 }, goal = { x: 0, z: -180 }
  const nether = { fortressTunnel: { v: PLAN_V, goal, dug: ['0,62,1', '0,63,1'], path: [at], stateFail: { tries: 12 } } }
  let feet = { x: 0.5, y: 62, z: 0.81 }, restored = 0
  const ctx = { getBlock: w.getBlock, getFeet: () => feet, hands: {
    footing: async toward => {
      const choices = require('../src/modes/ledge-footing').footings(w.getBlock, feet, toward)
      assert.ok(choices.length)
      feet = choices[0].target
      restored++
      return true
    },
    mine: async () => assert.fail('do not dig with the centre over air')
  } }
  const out = await tunnelStep(ctx, nether, at, goal, { pending, returning: true, walk: async () => assert.fail('use the ledge connector') })
  assert.match(out.reason, /階段の縁/)
  assert.equal(restored, 1)
  assert.equal(require('../src/modes/ledge-footing').onRim(w.getBlock, feet), false)
  assert.equal(nether.fortressTunnel.path, undefined)
  assert.equal(nether.fortressTunnel.stateFail, undefined)
})

test('a short climb never plans to stand on headroom it will have mined on the way up', () => {
  for (const level of [96, 97, 98, 100]) {
    const w = world({ '0,94,0': air, '0,95,0': air })
    let at = { x: 0, y: 94, z: 0 }
    const path = findPath(w.getBlock, at, { x: 1, z: 0 }, { level, returning: true })
    assert.equal(path.reached, true)
    for (const p of path.path) {
      const step = checkStep(w.getBlock, at, p)
      assert.ok(step.ok, JSON.stringify({ p, reason: step.why, path: path.path }))
      for (const c of step.open) w.set.set([c.x, c.y, c.z].join(), air)
      at = p
    }
    assert.deepEqual(at, { x: 1, y: level, z: 0 })
  }
})

test('gilded blackstone is not dug: the step is turned as for a block no pickaxe takes', async () => {
  const w = world({ '0,73,0': air, '0,74,0': air })
  const gilded = { known: true, boundingBox: 'block', name: 'minecraft:gilded_blackstone', extra: [] }
  const getBlock = (x, y, z) => { const b = w.getBlock(x, y, z); return b?.boundingBox === 'block' && x === 1 ? gilded : b }
  const mined = []
  const ctx = { getBlock, log () {}, hands: { ...hands(w), mine: async p => { mined.push(p); return true } } }
  const nether = {}, opts = { pending, walk: async () => true, recordStep: () => {} }
  const out = await tunnelStep(ctx, nether, { x: 0, y: 73, z: 0 }, { x: 600, z: 0 }, opts)
  assert.match(out.reason, /ピグリンを怒らせるブロックを避けて地下通路の向きを変えます（1, 7\d, 0 gilded_blackstone）/)
  assert.equal(mined.some(p => p.x === 1), false, 'no gilded cell is dug')
})

test('a block above the pickaxes carried is a wall while one for rock is carried, not a trip out', async () => {
  // Live 2026-12-11 17:11-17:16 JST: the gate's frame, a stone pickaxe at 68/131, six trips out.
  const w = world({ '0,73,0': air, '0,74,0': air })
  const obsidian = { known: true, boundingBox: 'block', name: 'minecraft:obsidian', extra: [] }
  const getBlock = (x, y, z) => { const b = w.getBlock(x, y, z); return b?.boundingBox === 'block' && x === 1 ? obsidian : b }
  const mined = []
  const items = [{ slot: 0, name: 'minecraft:stone_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 68 }]
  const ctx = { getBlock, log () {}, runtime: { inventory: () => ({ known: true, items }) }, hands: { ...hands(w), mine: async p => { mined.push(p); return true } } }
  const nether = {}, opts = { pending, walk: async () => true, recordStep: () => {} }
  const out = await tunnelStep(ctx, nether, { x: 0, y: 73, z: 0 }, { x: 600, z: 0 }, opts)
  assert.match(out.reason, /持っているツルハシでは掘れないブロックを避けて地下通路の向きを変えます（1, 7\d, 0 obsidian）/)
  assert.equal(nether.returning, undefined)
  assert.equal(mined.some(p => p.x === 1), false)
})
