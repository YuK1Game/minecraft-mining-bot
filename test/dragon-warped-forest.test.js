'use strict'

// Ender pearls from the nether's warped forest (src/modes/nether/warped-forest.js): the forest is recorded from the
// biomes of the received chunk columns, the hunt goes there while `nether.pearlGoal` is set, and every wait ends.
const test = require('node:test')
const assert = require('node:assert/strict')
const { noteWarped, huntOpen, huntSite, cores, stepPearlHunt, HUNT_MS, REST_MS, TRIPS, TALLY_MS, HUNT_V, resumeHunt, QUIET_MS } = require('../src/modes/nether/warped-forest')
const { PLAN_V } = require('../src/modes/nether/fortress-tunnel')
const { stepNether } = require('../src/modes/dragon-nether')

const gate = { x: 1932, y: 73, z: 1456 }
const air = { known: true, boundingBox: 'empty', name: 'minecraft:air', extra: [] }
const portal = { known: true, boundingBox: 'empty', name: 'minecraft:portal', extra: [] }
const rock = { known: true, boundingBox: 'block', name: 'minecraft:netherrack', extra: [] }
function fixture ({ feet = { x: 2100.5, y: 60, z: 1500.5 }, cargo = {}, columns = [], actors = [], health = 20, dimension = 'nether' } = {}) {
  const items = Object.entries({ cooked_beef: 20, cobblestone: 64, ...cargo }).map(([name, count], slot) => ({ name: 'minecraft:' + name, count, slot }))
  const lines = [], strikes = [], looks = []
  const input = { stats: () => ({ target: null, running: true }), lookAt: p => looks.push(p), start () {}, stop () {} }
  const ctx = { memory: { nether: { gate, homeGate: { x: 15462, y: 72, z: 11654 }, sheltered: true, roundTrip: true }, lastLife: { connectionId: 'a', deathId: 0 } }, shared: {},
    pause: async () => {}, cancelled: () => false, getFeet: () => feet, where: () => ({ ...feet, y: feet.y + 1.62 }), log: line => lines.push(line),
    getBlock: (x, y, z) => x === 15462 && z === 11654 && [72, 73].includes(y) ? portal : y < Math.floor(feet.y) ? rock : air,
    runtime: { raw: () => ({ dimension, health, connectionId: 'a' }), inventory: () => ({ known: true, items }),
      armor: () => ({ known: true, worn: [{ name: 'minecraft:golden_boots' }, { name: 'minecraft:iron_chestplate' }] }),
      host: () => ({ world: { biomeColumns: id => id === 180 ? columns : [] }, entities: { snapshot: () => actors, nearby: () => actors } }),
      expeditionStrike: async (mob, weapon) => { strikes.push([mob.runtimeId, weapon]); return { hitsRequested: 1 } }, dragonItems: { input: () => input } },
    supplies: { countPotion: () => 0, prepare: async () => ({ done: true }), remainingEffect: () => 0 }, hands: { walk: async () => true } }
  return { ctx, n: ctx.memory.nether, items, lines, strikes, looks }
}

function preparingEyes () {
  const f = fixture({ dimension: 'overworld', feet: { x: 15465.5, y: 72, z: 11654.5 }, cargo: { blaze_powder: 14 } })
  const { ctx, n } = f
  Object.assign(ctx.memory, { stage: 'stronghold', early: {}, stronghold: {} })
  ctx.shared.expeditionStarterOnly = true
  Object.assign(n, { firstReturned: true, barterExhausted: true,
    fortress: { x: gate.x - 260, z: gate.z - 90, y: 61 },
    fortressTunnel: { v: PLAN_V, goal: { x: gate.x - 260, z: gate.z - 90 }, dug: ['1,114,0'] } })
  ctx.operations = { quarry: { travelStatus: () => ({ busy: false }) } }
  ctx.supplies.acquire = async () => ({ done: false })
  const run = () => require('../src/modes/dragon-stronghold').createDragonStronghold(ctx).step(ctx.memory)
  return { ...f, run }
}

test('an equipped expedition with no known forest commissions a bounded search after barter, without credit for a guessed site', async () => {
  const { n, ctx, run } = preparingEyes()
  const before = structuredClone(n.fortressTunnel)
  assert.match((await run()).reason, /歪んだ森/)
  assert.equal(ctx.memory.stage, 'nether')
  assert.equal(n.pearlGoal, 14)
  assert.equal(huntOpen(n), false)
  assert.equal(n.warped, undefined)
  assert.ok(n.forestSearch.goal.x > gate.x)
  assert.equal(n.forestSearch.goal.level, require('../src/modes/nether/fortress-tunnel').TUNNEL_Y)
  assert.deepEqual(n.fortressTunnel, before)
  assert.ok(require('../src/modes/nether/tunnel-pick-budget').cellsLeft(n) > 300)
  await stepNether(ctx)
  assert.equal(n.pearlGoal, 14)
  assert.equal(n.pearlHunt?.arrived, undefined)
})

test('forest discovery requires a real biome receipt and keeps the gate, fortress and return route', async () => {
  const { n, run } = preparingEyes()
  await run()
  const original = { ...n.fortress }, travel = fixture({ feet: { ...gate, x: gate.x + 18 }, columns: [] })
  const ctx = travel.ctx
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.nether = n
  const survey = require('../src/modes/nether/warped-scout')
  let asked = 0
  const at = ctx.getFeet()
  const out = await survey.search(ctx, n, at, { now: 60000, tunnel: async (_, nether, from, goal) => {
    asked++
    assert.deepEqual(goal, n.forestSearch.goal)
    return { done: false, reason: 'tunnel' }
  } })
  assert.equal(out.reason, 'tunnel')
  assert.equal(asked, 1)
  assert.equal(n.warped, undefined)
  assert.equal(n.pearlHunt?.arrived, undefined)
  ctx.runtime.host = () => ({ world: { biomeColumns: id => id === 180 ? [{ x: 126, z: 91 }] : [] } })
  noteWarped(ctx, n, 120000)
  assert.equal(huntOpen(n), true)
  assert.equal(await survey.search(ctx, n, at, { now: 120000 }), null)
  assert.deepEqual(n.gate, gate)
  assert.deepEqual(n.fortress, original)
  assert.deepEqual(n.fortressTunnel.dug, ['1,114,0'])
  assert.equal(n.pearlHunt?.arrived, undefined)
})

test('the search reuses a contiguous high tunnel before the new distance budget and never repeats a heading', async () => {
  const { n, ctx } = preparingEyes()
  const survey = require('../src/modes/nether/warped-scout')
  assert.ok(survey.prepare(ctx, n))
  const original = n.forestSearch.goal
  delete n.forestSearch.goal
  for (const x of [17, 33, 49, 81]) n.fortressTunnel.dug.push([gate.x + x, original.level, gate.z + 5].join())
  n.fortressTunnel.dug.push([gate.x + 66, original.level - 50, gate.z].join())
  n.fortressTunnel.dug.push([gate.x + 66, original.level, gate.z + 48].join())
  assert.ok(survey.prepare(ctx, n))
  assert.equal(n.forestSearch.goal.x, original.x + 48)
  assert.equal(n.forestSearch.goal.z, original.z)
  n.forestSearch.tried.push(n.forestSearch.goal)
  delete n.forestSearch.goal
  assert.ok(survey.prepare(ctx, n))
  assert.equal(n.forestSearch.goal.x, gate.x)
  assert.ok(n.forestSearch.goal.z > gate.z)
})

test('a bounded survey stops after distinct directions and refuses missing observation ports', async () => {
  const { ctx, n, run } = preparingEyes()
  const survey = require('../src/modes/nether/warped-scout')
  const host = ctx.runtime.host
  ctx.runtime.host = () => ({ world: {} })
  assert.equal(survey.available(ctx, n), false)
  ctx.runtime.host = host
  await run()
  const goals = new Set()
  ctx.runtime.raw = () => ({ dimension: 'nether', health: 20 })
  for (let i = 0; i < survey.LEGS; i++) {
    const goal = n.forestSearch.goal
    goals.add([goal.x, goal.z].join())
    const at = { x: goal.x, y: goal.level, z: goal.z }
    const answer = await survey.search(ctx, n, at, { now: 60000 + i * 60000 })
    assert.equal(answer.done, false)
    assert.equal(n.returning, 'supplies')
    assert.equal(n.warped, undefined)
    n.returning = null
    if (i < survey.LEGS - 1) survey.prepare(ctx, n)
  }
  assert.equal(goals.size, survey.LEGS)
  assert.equal(survey.available(ctx, n), false)
  assert.equal(n.pearlHunt?.arrived, undefined)
})

test('a newly heard edge closer to the gate does not cancel the last portion of the descent to the current forest', () => {
  const columns = [{ x: 137, z: 91 }]
  const feet = { x: 2190.5, y: 102, z: 1464.5 }
  const { ctx, n } = fixture({ feet, columns })
  noteWarped(ctx, n, 100000)
  const start = { ...n.warped }
  n.pearlGoal = 14
  n.pearlHunt = { approach: { key: [start.x, start.z].join(), best: 10, low: 102 } }
  columns.push({ x: 133, z: 94 })
  noteWarped(ctx, n, 140000)
  assert.deepEqual(huntSite(n), start)
  n.pearlHunt.shutSites = [n.pearlHunt.approach.key]
  noteWarped(ctx, n, 180000)
  assert.equal(n.warped.x, 133 * 16 + 8, 'the prior landing was closed, so a different one can be tried')
})

test('the warped forest nearest the gate is recorded from the received columns, once', () => {
  const { ctx, n, lines } = fixture({ columns: [{ x: 140, z: 95 }, { x: 131, z: 92 }] })
  assert.equal(huntOpen(n), false)
  noteWarped(ctx, n, 100000)
  assert.deepEqual({ x: n.warped.x, z: n.warped.z }, { x: 131 * 16 + 8, z: 92 * 16 + 8 })
  assert.equal(lines.length, 2)
  assert.match(lines[0], /歪んだ森を受信しました/)
  assert.match(lines[1], /歪んだ森の奥を記録します/)
  noteWarped(ctx, n, 200000)
  assert.equal(lines.length, 2, 'the same forest is not said again')
  assert.equal(huntOpen(n), true)
  assert.equal(huntOpen({ ...n, pearlHuntSpent: 1000, pearlHuntClosed: HUNT_V }, 1000 + REST_MS - 1), false)
  assert.equal(huntOpen({ ...n, pearlHuntSpent: 1000, pearlHuntClosed: HUNT_V }, 1000 + REST_MS + 1), true)
  // A close of the older rule (one trip at the forest's edge, live 2026-12-10 07:19:51 JST) does not hold.
  assert.equal(huntOpen({ ...n, pearlHuntSpent: 1000 }, 2000), true)
})

// Live 2026-12-10: the column nearest the gate, (1944, 1816), is the forest's edge: a ledge over it, the wastes and
// their ghasts beside it, no enderman within forty metres for 35 of 60 minutes.
test('the hunt goes to the forest\'s middle: columns whose neighbours hold the forest and nothing else, some way apart, in turn', () => {
  // A forest of 7 x 9 columns; its west edge shares its columns with the nether wastes.
  const columns = [], wastes = []
  for (let x = 120; x <= 126; x++) for (let z = 113; z <= 121; z++) { columns.push({ x, z }); if (x === 120) wastes.push({ x, z }) }
  const from = { x: 1932, y: 73, z: 1456 }
  const found = cores(columns, wastes, from)
  assert.equal(found.length, 3)
  assert.equal(found[0].score, 18, 'every neighbour holds the forest alone')
  // The middle nearest the gate among the best; not the edge column the gate sees first.
  assert.ok(found[0].x > 1936 + 16 && found[0].z > 1816 + 8, JSON.stringify(found[0]))
  for (const a of found) for (const b of found) if (a !== b) assert.ok(Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z)) >= 48)
  const { ctx, n, lines } = fixture({ columns })
  noteWarped(ctx, n, 100000)
  assert.equal(n.warpedCores.length, 3)
  assert.match(lines.join('\n'), /歪んだ森の奥を記録します（.*まわりの森の列 18\/18/)
  // The edge first (the tunnel is known to come out there on a floor), then the middles in turn.
  assert.deepEqual(huntSite(n), n.warped)
  n.pearlHunt = { turn: 1 }
  assert.deepEqual(huntSite(n), n.warpedCores[0])
  n.pearlHunt = { turn: 3 }
  assert.deepEqual(huntSite(n), n.warpedCores[2])
  n.pearlHunt = { turn: 4 }
  assert.deepEqual(huntSite(n), n.warped)
  // With no middle on record, the edge as before.
  assert.deepEqual(huntSite({ warped: { x: 1944, z: 1816 } }), { x: 1944, z: 1816 })
  assert.equal(huntSite({}), null)
})

test('at the forest an enderman is drawn by the look and struck when it is close; the pearls end the hunt', async () => {
  const mob = { runtimeId: '7', entityType: 'minecraft:enderman', alive: true, dimension: 'nether', kind: 'mob', position: { x: 2110.5, y: 60, z: 1500.5 } }
  const { ctx, n, items, strikes, looks } = fixture({ actors: [mob] })
  n.warped = { x: 2104, z: 1480, d: 174 }
  n.fortressTunnel = { v: PLAN_V, goal: { x: 2104, z: 1480 }, done: true, dug: [], refused: [], lastAt: { x: 2100, y: 60, z: 1500 } }
  let clock = 1000
  const step = () => stepPearlHunt(ctx, n, { target: 14, now: () => clock })
  await step()
  assert.ok(n.pearlHunt.arrived, 'the tunnel has done its part: the hunt begins here')
  assert.equal(looks.length, 1, 'ten metres off: the look draws it')
  mob.position = { x: 2102.5, y: 60, z: 1500.5 }
  await step()
  assert.deepEqual(strikes, Array(4).fill(['7', 'melee']), 'struck again while it stays in reach')
  items.push({ name: 'minecraft:ender_pearl', count: 14, slot: 9 })
  await step()
  assert.equal(n.returning, 'pearls')
})

test('at the forest a stone pickaxe is made from the bag when the uses for rock are nearly gone', async () => {
  const { ctx, n, items, lines } = fixture({ cargo: { stick: 2, crafting_table: 1 } })
  items.push({ name: 'minecraft:diamond_pickaxe', count: 1, slot: 20, durabilityKnown: true, durabilityRemaining: 122 })
  items.push({ name: 'minecraft:stone_sword', count: 1, slot: 19, durabilityKnown: true, durabilityRemaining: 100 })
  const asked = []
  ctx.supplies.acquire = async (name, count) => { asked.push([name, count]); items.push({ name: 'minecraft:stone_pickaxe', count: 1, slot: 21, durabilityKnown: true, durabilityRemaining: 131 }); return { done: false, reason: '作りました' } }
  n.warped = { x: 2104, z: 1480, d: 174 }
  n.fortressTunnel = { v: PLAN_V, goal: { x: 2104, z: 1480 }, done: true, dug: [], refused: [], lastAt: { x: 2100, y: 60, z: 1500 } }
  const out = await stepPearlHunt(ctx, n, { target: 14, now: () => 1000 })
  assert.deepEqual(asked, [['stone_pickaxe', 1]])
  assert.match(out.reason, /石のツルハシを作っています/)
  assert.match(lines.join('\n'), /岩に使えるツルハシの残りが 0 回のため、持っている丸石と棒で石のツルハシをここで作ります/)
  // With the pickaxe in the bag the hunt goes on.
  await stepPearlHunt(ctx, n, { target: 14, now: () => 2000 })
  const next = await stepPearlHunt(ctx, n, { target: 14, now: () => 3000 })
  assert.equal(asked.length, 1)
  assert.doesNotMatch(next.reason, /ツルハシ/)
})

test('forty-five minutes at the forest with no pearl ends the trip, not the hunt; four such trips close the forest for three hours', async () => {
  const { ctx, n, lines } = fixture()
  n.warped = { x: 2104, z: 1480, d: 174 }
  n.fortressTunnel = { v: PLAN_V, goal: { x: 2104, z: 1480 }, done: true, dug: [], refused: [], lastAt: { x: 2100, y: 60, z: 1500 } }
  let clock = 1000
  for (let trip = 1; trip <= TRIPS; trip++) {
    n.returning = null
    await stepPearlHunt(ctx, n, { target: 14, now: () => clock })
    assert.equal(n.returning ?? null, null, `trip ${trip} hunts from its first minute: the minutes of the trip before are not counted on`)
    assert.ok(n.pearlHunt.arrived)
    clock += HUNT_MS + 1000
    await stepPearlHunt(ctx, n, { target: 14, now: () => clock })
    assert.equal(n.returning, 'pearls_none')
    assert.equal(n.pearlHunt.arrived, undefined)
    assert.equal(huntOpen(n, clock), trip < TRIPS, `after trip ${trip}`)
  }
  assert.match(lines.join('\n'), /この場所でのエンダーパール集めを切り上げます（45 分パールが増えず、この 15 分は剣も振れていません）。補給に戻り、次は森の（/)
  assert.match(lines.join('\n'), /歪んだ森でのエンダーパール集めをやめます（45 分パールが増えず、この 15 分は剣も振れていません）。3 時間はほかの方法で集めます/)
  assert.equal(n.pearlHunt.turn, TRIPS, 'a place that gave the sword nothing: the next one in turn')
  assert.equal(huntOpen(n, clock + REST_MS + 1), true)
})

test('a stay where the sword is at work does not end at forty-five minutes, the place is come back to, and a walk back begun is let go once', async () => {
  // Live 2026-12-10 10:41-10:44 JST: the first four hits of the day in the 41st to 43rd minute of the stay.
  const { ctx, n, lines } = fixture()
  n.warped = { x: 2104, z: 1480, d: 174 }
  n.warpedCores = [{ x: 2200, z: 1600, score: 9, d: 300 }]
  n.pearlGoal = 14
  n.fortressTunnel = { v: PLAN_V, goal: { x: 2104, z: 1480 }, done: true, dug: [], refused: [], lastAt: { x: 2100, y: 60, z: 1500 } }
  let clock = 1000
  const step = () => stepPearlHunt(ctx, n, { target: 14, now: () => clock })
  await step()
  clock += HUNT_MS - 60000
  n.pearlHunt.swings = 2
  await step()
  clock += 2 * 60000
  await step()
  assert.equal(n.returning ?? null, null, 'two minutes after a swing the stay goes on')
  clock += QUIET_MS + 1000
  await step()
  assert.equal(n.returning, 'pearls_none')
  assert.equal(n.pearlHunt.turn ?? 0, 0, 'the place gave swings: the same place next time')
  assert.deepEqual(huntSite(n), n.warped)
  // The stay ended for a quiet sword: the walk back is not let go on the stay's total of swings (live 12:08:38 JST).
  assert.equal(resumeHunt(ctx, n, clock), false)
  // With the sword at work lately it is let go once: swings were made since the last time.
  n.pearlHunt.contactAt = clock - 1000
  const armor = ctx.runtime.armor
  ctx.runtime.armor = () => ({ worn: [] })
  assert.equal(resumeHunt(ctx, n, clock), false, 'no armour left: the Bot goes home (live 12:52 JST the last helmet broke)')
  ctx.runtime.armor = armor
  assert.equal(resumeHunt(ctx, n, clock), true)
  assert.equal(n.returning, null)
  assert.match(lines.at(-1), /剣がエンダーマンに当たり始めているため（2 回）、補給には戻らず歪んだ森での狩りを続けます/)
  n.returning = 'pearls_none'
  assert.equal(resumeHunt(ctx, n, clock), false, 'no swing since: the Bot goes for supplies')
  n.pearlHunt.swings = 3
  n.returning = 'supplies'
  assert.equal(resumeHunt(ctx, n, clock), false, 'a walk back for food or health is not this rule\'s')
})

test('an enclosed tunnel landing under a ghast is left for a received core without giving up the hunt', async () => {
  const ghast = { runtimeId: '8', entityType: 'minecraft:ghast', alive: true, dimension: 'nether', kind: 'mob', position: { x: 2100.5, y: 84, z: 1500.5 } }
  const { ctx, n } = fixture({ actors: [ghast] })
  n.warped = { x: 2104, z: 1496, d: 174 }
  n.pearlGoal = 14
  const dug = ['2100,61,1499', '2100,62,1499']
  n.fortressTunnel = { v: PLAN_V, goal: { x: 2104, z: 1496 }, done: true, dug }
  ctx.getBlock = (x, y, z) => x === 2100 && z === 1500 && y >= 60 && y <= 62 ? air : rock
  const run = t => stepPearlHunt(ctx, n, { target: 14, now: () => t })
  await run(10000)
  await run(110000)
  assert.ok(n.pearlHunt.arrived, 'keep the only known forest')
  n.warpedCores = [{ x: 2200, z: 1600, score: 9, d: 300 }]
  await run(111000)
  assert.equal(n.pearlHunt.arrived, undefined)
  assert.deepEqual(huntSite(n), n.warpedCores[0])
  assert.deepEqual(n.fortressTunnel.dug, dug)
  assert.equal(n.returning ?? null, null)
  assert.equal(n.pearlGoal, 14)
  assert.equal(n.pearlHunt.sinceGain, 101000, 'time spent in the dead end is still counted')
})

test('what the hunt sees is said every twenty seconds: endermen, how near, other enemies, swings, health lost', async () => {
  const mob = { runtimeId: '7', entityType: 'minecraft:enderman', alive: true, dimension: 'nether', kind: 'mob', position: { x: 2120.5, y: 54, z: 1500.5 } }
  const ghast = { runtimeId: '8', entityType: 'minecraft:ghast', alive: true, dimension: 'nether', kind: 'mob', position: { x: 2100.5, y: 80, z: 1520.5 } }
  const { ctx, n, lines } = fixture({ actors: [mob, ghast] })
  n.warped = { x: 2104, z: 1480, d: 174 }
  n.fortressTunnel = { v: PLAN_V, goal: { x: 2104, z: 1480 }, done: true, dug: [], refused: [], lastAt: { x: 2100, y: 60, z: 1500 } }
  let clock = 100000
  await stepPearlHunt(ctx, n, { target: 14, now: () => clock })
  clock += 5000
  await stepPearlHunt(ctx, n, { target: 14, now: () => clock })
  const said = lines.filter(line => /歪んだ森の様子/.test(line))
  assert.equal(said.length, 1, lines.join('\n'))
  assert.match(said[0], /エンダーマン 1 体（いちばん近い個体 21m・高さの差 -6）、ほかの敵 ghast 1、剣を振った回数 0、剣の減り 0、見つめた回数 \d+（来られる相手へ \d+）、減った体力 0、待つ横穴 なし、パール 0\/14/)
  clock += TALLY_MS
  await stepPearlHunt(ctx, n, { target: 14, now: () => clock })
  assert.equal(lines.filter(line => /歪んだ森の様子/.test(line)).length, 2)
})

test('low health or food turns the hunt back, and no recorded forest ends it', async () => {
  const hurt = fixture({ health: 10 })
  hurt.n.warped = { x: 2104, z: 1480, d: 174 }
  await stepPearlHunt(hurt.ctx, hurt.n, { target: 14 })
  assert.equal(hurt.n.returning, 'supplies')
  const none = fixture()
  await stepPearlHunt(none.ctx, none.n, { target: 14 })
  assert.equal(none.n.returning, 'pearls_none')
})

test('on the overworld the pearl goal ends the nether stage with the pearls, or when the hunt gave up', async () => {
  const got = fixture({ dimension: 'overworld', cargo: { ender_pearl: 14 }, feet: { x: 15462.5, y: 72, z: 11656.5 } })
  Object.assign(got.n, { pearlGoal: 14, warped: { x: 2104, z: 1480, d: 174 } })
  const out = await stepNether(got.ctx)
  assert.equal(out.done, true)
  assert.equal(got.n.pearlGoal, undefined)
  const spent = fixture({ dimension: 'overworld', feet: { x: 15462.5, y: 72, z: 11656.5 } })
  Object.assign(spent.n, { pearlGoal: 14, warped: { x: 2104, z: 1480, d: 174 }, pearlHuntSpent: Date.now(), pearlHuntClosed: HUNT_V })
  const back = await stepNether(spent.ctx)
  assert.equal(back.done, true)
  assert.match(back.reason, /洞窟/)
})

test('what the biome reader took in is said once an hour, with the biomes it knows by name', () => {
  // The reader was written without a captured packet; the swamp round the pond by the house is its check in the overworld.
  const { biomeReport, REPORT_MS } = require('../src/modes/nether/warped-forest')
  const lines = []
  const counts = { 6: 40, 7: 3, 180: 0 }
  let stats = { biomeColumns: 4, biomeErrors: 0 }
  const ctx = { shared: {}, log: line => lines.push(line), runtime: { host: () => ({ world: { stats: () => stats, biomeColumns: id => new Array(counts[id] ?? 0).fill({ x: 0, z: 0 }) } }) } }
  assert.equal(biomeReport(ctx, 1000), null, 'too few columns yet')
  stats = { biomeColumns: 289, biomeErrors: 2 }
  assert.match(biomeReport(ctx, 2000), /289 列読みました（読めなかった列 2・そのバイオームがある列の数は 沼地 40、川 3）/)
  assert.equal(biomeReport(ctx, 2000 + REPORT_MS - 1), null)
  assert.equal(lines.length, 1)
  stats = { biomeColumns: 0, biomeErrors: 300 }; counts[6] = 0; counts[7] = 0
  assert.match(biomeReport(ctx, 2000 + REPORT_MS), /0 列読みました（読めなかった列 300・そのバイオームがある列の数は 名前を知っているものなし）/)
  // Each dimension has its own hour: through the gate the nether's columns are said at once.
  let dim = 'overworld'
  const two = { shared: { biomeReportAt: 5 }, log () {}, runtime: { raw: () => ({ dimension: dim }), host: () => ({ world: { stats: () => ({ biomeColumns: 200, biomeErrors: 0 }), biomeColumns: id => id === 180 && dim === 'nether' ? [{ x: 1, z: 1 }] : [] } }) } }
  assert.match(biomeReport(two, 1000), /200 列/)
  assert.equal(biomeReport(two, 2000), null)
  dim = 'nether'
  assert.match(biomeReport(two, 3000), /歪んだ森 1/)
  assert.equal(biomeReport(two, 4000), null)
  // A world without the reader's counts (an older host still running) says nothing.
  assert.equal(biomeReport({ shared: {}, runtime: { host: () => ({ world: { stats: () => ({}) } }) } }, 1), null)
  assert.equal(biomeReport({ shared: {}, runtime: { host: () => { throw new Error('no host') } } }, 1), null)
})

test('back from supplies with the stay\'s earlier minutes counted, the quiet is counted from the arrival; a stay let go on keeps its place', async () => {
  // Live 2026-12-10 13:21:04-13:21:56 JST: 「着いてから 44 分」 at the tunnel's mouth and the stay ended 51 s later; let go
  // on, it dug stairs toward the place from 10-15 m off for minutes (its arrival was gone).
  const { ctx, n } = fixture()
  n.warped = { x: 2104, z: 1480, d: 174 }
  n.pearlGoal = 14
  n.fortressTunnel = { v: PLAN_V, goal: { x: 2104, z: 1480 }, done: true, dug: [], refused: [], lastAt: { x: 2100, y: 60, z: 1500 } }
  n.pearlHunt = { v: HUNT_V, sinceGain: HUNT_MS - 60000, swings: 18, struckAt: 5 }
  let clock = 10 * 60 * 60000
  const step = () => stepPearlHunt(ctx, n, { target: 14, now: () => clock })
  await step()
  assert.ok(n.pearlHunt.arrived)
  clock += 2 * 60000
  await step()
  assert.equal(n.returning ?? null, null, 'two minutes after coming out of the tunnel the stay goes on')
  clock += QUIET_MS
  await step()
  assert.equal(n.returning, 'pearls_none')
  const cell = n.pearlHunt.left.cell
  n.pearlHunt.contactAt = clock
  n.pearlHunt.swings = 19
  assert.equal(resumeHunt(ctx, n, clock), true)
  assert.deepEqual(n.pearlHunt.arrived.cell, cell, 'the stay goes on where it stood')
  assert.equal(n.pearlHunt.left, undefined)
})

test('a blind two-ended stair pocket under a ghast yields to another forest through the tunnel', async () => {
  for (const end of [rock, air, { known: false }]) {
    const { ctx, n } = fixture({ cargo: { stone_sword: 1 }, actors: [
      { entityType: 'minecraft:ghast', alive: true, position: { x: 2110, y: 80, z: 1500 } }
    ] })
    n.warped = { x: 2100, z: 1500, d: 180 }
    n.warpedCores = [{ x: 2132, z: 1532, d: 220, score: 8 }]
    ctx.hands.pick = async () => false
    n.pearlGoal = 14
    ctx.getBlock = (x, y, z) => x === 2100 && y >= 60 && y <= 62
      ? Math.abs(z - 1500) <= 1 ? air : end : rock
    await stepPearlHunt(ctx, n, { target: 14, now: () => 1000 })
    assert.equal(huntSite(n), n.warped)
    await stepPearlHunt(ctx, n, { target: 14, now: () => 121000 })
    assert.equal(huntSite(n), end === rock ? n.warpedCores[0] : n.warped)
  }
})

test('a place the tunnel does not bring the Bot nearer to for five minutes is left out, and the next one is gone to', async () => {
  // Live 2026-12-10 13:22:50-13:26 JST: back and forth at a bastion's wall 6-16 m short of (1960, 1832).
  const { ctx, n, lines } = fixture({ feet: { x: 1965.5, y: 77, z: 1839.5 } })
  n.warped = { x: 1944, z: 1816, d: 360 }
  n.warpedCores = [{ x: 1960, z: 1832, score: 9, d: 377 }]
  n.pearlGoal = 14
  n.pearlHunt = { v: HUNT_V, turn: 1 }
  n.fortressTunnel = { v: PLAN_V, goal: { x: 1960, z: 1832 }, done: false, dug: [], refused: [], lastAt: { x: 1965, y: 77, z: 1839 } }
  assert.deepEqual(huntSite(n), n.warpedCores[0])
  let clock = 1000
  for (let i = 0; i <= 12; i++) { await stepPearlHunt(ctx, n, { target: 14, now: () => clock }); clock += 30000 }
  assert.deepEqual(n.pearlHunt.shutSites, ['1960,1832'], lines.join('\n'))
  assert.match(lines.join('\n'), /（1960, 1832）へは地下通路が 5 分近づかない/)
  assert.deepEqual(huntSite(n), n.warped)
})

test('where a pearl came in is where the hunt goes back to when nothing is seen, not the tunnel\'s exit', async () => {
  const feet = { x: 2100.5, y: 60, z: 1500.5 }
  const { ctx, n, items } = fixture({ feet })
  n.warped = { x: 2104, z: 1480, d: 174 }
  n.fortressTunnel = { v: PLAN_V, goal: { x: 2104, z: 1480 }, done: true, dug: [], refused: [], lastAt: { x: 2100, y: 60, z: 1500 } }
  let clock = 1000
  const step = () => stepPearlHunt(ctx, n, { target: 14, now: () => clock })
  await step()
  assert.ok(n.pearlHunt.arrived)
  assert.equal(n.pearlHunt.homeIsKill, false, 'no pearl yet: home is the tunnel\'s exit')
  // The Bot walked 20 m out, killed one there and picked its pearl up.
  feet.x = 2120.5
  items.push({ name: 'minecraft:ender_pearl', count: 1, slot: 9 })
  clock += 1000
  await step()
  assert.deepEqual(n.pearlHunt.spots, [{ x: 2120, y: 60, z: 1500 }])
  assert.equal(n.pearlHunt.goodSite, '2104,1480')
  assert.equal(n.pearlHunt.homeIsKill, true)
  // A kill place far from this stay's arrival (another stay's) is not this stay's home.
  n.pearlHunt.spots = [{ x: 2300, y: 60, z: 1500 }]
  clock += 1000
  await step()
  assert.equal(n.pearlHunt.homeIsKill, false)
})

test('hours the Bot was not connected are not the stay\'s', async () => {
  const { ctx, n } = fixture()
  n.warped = { x: 2104, z: 1480, d: 174 }
  n.fortressTunnel = { v: PLAN_V, goal: { x: 2104, z: 1480 }, done: true, dug: [], refused: [], lastAt: { x: 2100, y: 60, z: 1500 } }
  let clock = 1000
  const step = () => stepPearlHunt(ctx, n, { target: 14, now: () => clock })
  await step()
  clock += 30 * 60000
  await step()
  // The PC down seven hours; joined again on a new connection.
  const raw = ctx.runtime.raw
  ctx.runtime.raw = () => ({ ...raw(), connectionId: 'b' })
  clock += 7 * 3600000
  await step()
  assert.ok(n.pearlHunt.arrived, 'the stay goes on')
  assert.equal(n.returning, undefined)
  assert.equal(clock - n.pearlHunt.arrived.at, 30 * 60000)
})

test('a way that only turns at a wall no pickaxe takes leaves the place out', async () => {
  const { ctx, n, lines } = fixture({ feet: { x: 2005.5, y: 78, z: 1838.5 } })
  n.warped = { x: 1944, z: 1816, d: 360 }
  n.warpedCores = [{ x: 2008, z: 1864, score: 6, d: 415 }]
  n.pearlGoal = 14
  n.pearlHunt = { v: HUNT_V, turn: 1 }
  const clock = 600000
  n.fortressTunnel = { v: PLAN_V, goal: { x: 2008, z: 1864 }, dug: [], refused: [], turned: Array.from({ length: 45 }, (_, i) => clock - i * 5000) }
  // The way came nearer a minute ago: the turns are the way's.
  n.pearlHunt.approach = { key: '2008,1864', best: 26, low: 78, since: clock - 60000, last: clock - 10000 }
  assert.doesNotMatch((await stepPearlHunt(ctx, n, { target: 14, now: () => clock }))?.reason ?? '', /向きを変えてばかり/)
  assert.equal(n.pearlHunt.shutSites, undefined)
  // Nothing nearer for three minutes.
  n.pearlHunt.approach = { key: '2008,1864', best: 26, low: 78, since: clock - 180000, last: clock - 10000 }
  const out = await stepPearlHunt(ctx, n, { target: 14, now: () => clock })
  assert.match(out.reason, /掘れない壁で向きを変えてばかり/)
  assert.deepEqual(n.pearlHunt.shutSites, ['2008,1864'])
  assert.match(lines.join('\n'), /（2008, 1864）へは地下通路が掘れない壁で 45 回向きを変えた/)
  assert.deepEqual(huntSite(n), n.warped)
})

test('a tunnel ended at the place on an earlier stay is taken up again from far off, not given up', async () => {
  const { ctx, n, lines } = fixture({ feet: { x: 1932.5, y: 73, z: 1456.5 } })
  n.warped = { x: 1912, z: 1848, d: 393 }
  n.pearlGoal = 14
  n.pearlHunt = { v: HUNT_V, turn: 0 }
  n.fortressTunnel = { v: PLAN_V, goal: { x: 1912, z: 1848 }, done: true, dug: [], refused: [] }
  await stepPearlHunt(ctx, n, { target: 14, now: () => 1000 })
  assert.doesNotMatch(lines.join('\n'), /手前で進めません/)
  assert.equal(n.pearlHunt.turn, 0)
  assert.notEqual(n.fortressTunnel.done, true)
})

test('the place a pearl came in at is gone back to before the others in turn, until a stay there strikes nothing', () => {
  const n = { warped: { x: 1944, z: 1816 }, warpedCores: [{ x: 1960, z: 1832 }, { x: 1912, z: 1848 }, { x: 2008, z: 1864 }], pearlHunt: { turn: 3, goodSite: '1912,1848' } }
  assert.deepEqual(huntSite(n), { x: 1912, z: 1848 })
  n.pearlHunt.shutSites = ['1912,1848']
  assert.notDeepEqual(huntSite(n), { x: 1912, z: 1848 })
})

test('with no armour but gold the Bot does not lure in the open: it goes back to where a hole served, or waits', async () => {
  const mob = { runtimeId: '7', entityType: 'minecraft:enderman', alive: true, dimension: 'nether', kind: 'mob', position: { x: 2110.5, y: 60, z: 1500.5 } }
  const { ctx, n, strikes, looks } = fixture({ actors: [mob] })
  ctx.runtime.armor = () => ({ known: true, worn: [{ name: 'minecraft:golden_boots' }] })
  n.warped = { x: 2104, z: 1480, d: 174 }
  n.fortressTunnel = { v: PLAN_V, goal: { x: 2104, z: 1480 }, done: true, dug: [], refused: [], lastAt: { x: 2100, y: 60, z: 1500 } }
  const out = await stepPearlHunt(ctx, n, { target: 14, now: () => 1000 })
  assert.equal(n.pearlHunt.bare, true)
  assert.match(out.reason, /防具が少ないため開けた所では誘わず/)
  assert.equal(looks.length, 0)
  assert.equal(strikes.length, 0)
})

test('bare and nothing struck for ten minutes with armour to be had, the Bot goes back for it', async () => {
  const { ctx, n, lines } = fixture()
  ctx.runtime.armor = () => ({ known: true, worn: [{ name: 'minecraft:golden_boots' }] })
  n.warped = { x: 2104, z: 1480, d: 174 }
  n.fortressTunnel = { v: PLAN_V, goal: { x: 2104, z: 1480 }, done: true, dug: [], refused: [], lastAt: { x: 2100, y: 60, z: 1500 } }
  let clock = 1000
  const step = () => stepPearlHunt(ctx, n, { target: 14, now: () => clock })
  await step()
  clock += 11 * 60000
  // No armour to be had: the Bot waits on.
  assert.match((await step()).reason, /開けた所では誘わず/)
  assert.equal(n.returning, undefined)
  // Leather 51 at home.
  const big = Array.from({ length: 54 }, (_, slot) => slot === 0 ? { slot, known: true, name: 'minecraft:leather', count: 51 } : { slot, known: true, name: null, count: 0 })
  ctx.shared.playerHouse = { origin: { x: 15330, y: 78, z: 11508 } }
  ctx.shared.playerChestMemory = { seen: new Map([['15335,79,11513', big]]) }
  // A hoglin fought a minute ago wore the sword: not an enderman's contact.
  n.pearlHunt.contactAt = clock - 60000
  clock += 1000
  assert.match((await step()).reason, /防具を作りに地上へ戻ります/)
  assert.equal(n.returning, 'supplies')
  assert.match(lines.join('\n'), /金のブーツだけで 10 分剣を振れていない/)
})

test('the place a pearl came in is where the pearl lay when seen, and a new pearl starts the level moves again', async () => {
  const feet = { x: 2100.5, y: 60, z: 1500.5 }
  const { ctx, n, items } = fixture({ feet })
  n.warped = { x: 2104, z: 1480, d: 174 }
  n.fortressTunnel = { v: PLAN_V, goal: { x: 2104, z: 1480 }, done: true, dug: [], refused: [], lastAt: { x: 2100, y: 60, z: 1500 } }
  let clock = 1000
  const step = () => stepPearlHunt(ctx, n, { target: 14, now: () => clock })
  await step()
  n.pearlHunt.level = { moves: 6, since: 0 }
  // The pearl seen at (2110, 61, 1505) a minute before the gain is counted (after a heal, in the tunnel).
  ctx.shared.netherPearlSeen = { cell: { x: 2110, y: 61, z: 1505 }, at: clock }
  clock += 60000
  feet.x = 2095.5
  items.push({ name: 'minecraft:ender_pearl', count: 1, slot: 9 })
  await step()
  assert.deepEqual(n.pearlHunt.spots.at(-1), { x: 2110, y: 61, z: 1505 })
  assert.notEqual(n.pearlHunt.level?.moves, 6)
})

test('golden boots about to break end the stay, unless another pair is carried', async () => {
  const { ctx, n, items, lines } = fixture()
  ctx.runtime.armor = () => ({ known: true, worn: [{ name: 'minecraft:golden_boots', durabilityKnown: true, durabilityRemaining: 4 }, { name: 'minecraft:iron_chestplate' }] })
  n.warped = { x: 2104, z: 1480, d: 174 }
  const out = await stepPearlHunt(ctx, n, { target: 14, now: () => 1000 })
  assert.match(out.reason, /金のブーツが壊れる前に地上へ戻ります/)
  assert.equal(n.returning, 'supplies')
  assert.match(lines.join('\n'), /金のブーツの残りが 4 回/)
  delete n.returning
  items.push({ name: 'minecraft:golden_boots', count: 1, slot: 30 })
  const next = await stepPearlHunt(ctx, n, { target: 14, now: () => 2000 })
  assert.doesNotMatch(next?.reason ?? '', /金のブーツ/)
})
