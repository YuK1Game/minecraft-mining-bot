'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { storedItems, nextStored, markStored, takeStored, REST_MS, WALK_MS, STEP_GAP_MS, LOOKS } = require('../src/modes/dragon-stored-items')

// Owner 2026-12-02 01:33 JST: before a thing is made, every chest is checked for it and it is taken from there.
const origin = { x: 100, y: 64, z: 100 }
const large = rows => { const slots = Array.from({ length: 54 }, (_, slot) => ({ slot, name: null, count: 0 })); rows.forEach(([name, count], i) => { slots[i] = { slot: i, name: 'minecraft:' + name, count } }); return slots }
const world = () => ({ playerHouse: { origin }, playerChestMemory: { seen: new Map([
  ['104,65,104', large([['oak_log', 12], ['stick', 3], ['oak_boat', 1]])], // a chest of the home
  ['160,64,100', large([['oak_log', 40], ['ladder', 8]])], // a chest in the field, 57 m from the home
  ['104,30,160', large([['ladder', 20]])], // the mine's room, underground
  ['106,65,104', [{ slot: 0, name: 'minecraft:oak_log', count: 64 }]] // a single chest: not read by the supplies
]) } })

test('the home\'s chests from afar, other chests only when near and level, a single chest never', () => {
  const shared = world()
  const atHome = storedItems(shared, 'log', { x: 102, y: 64, z: 102 }, 13)
  assert.deepEqual(atHome.map(e => [e.pos.x, e.count, e.home]), [[104, 12, true]], 'the field chest is 58 m off: not from here')
  const inField = storedItems(shared, 'log', { x: 150, y: 64, z: 100 }, 13)
  assert.deepEqual(inField.map(e => e.pos.x), [160, 104], 'the one that holds all of it first')
  assert.deepEqual(storedItems(shared, 'ladder', { x: 104, y: 64, z: 150 }, 5).map(e => e.pos.y), [], 'the mine room is 34 blocks below')
  assert.deepEqual(storedItems(shared, 'log', { x: 150, y: 64, z: 100 }, 13, { inMine: true }).map(e => e.pos.x), [160], 'from inside the mine the home is not walked to')
  assert.deepEqual(storedItems(shared, 'log', { x: 300, y: 64, z: 100 }, 13), [], 'too far for a walk home')
})

test('a chest must hold a quarter of what is missing; water is not looked for', () => {
  const shared = world(), feet = { x: 102, y: 64, z: 102 }
  assert.equal(storedItems(shared, 'stick', feet, 12).length, 1)
  assert.equal(storedItems(shared, 'stick', feet, 13).length, 0)
  assert.equal(storedItems(shared, 'food', feet, 1).length, 0, 'none of these chests holds food')
  assert.equal(storedItems(shared, 'water_bucket', feet, 1).length, 0)
  assert.equal(storedItems(shared, 'boat', feet, 1).length, 0, 'an exact name, not a part of one')
  assert.equal(storedItems(shared, 'oak_boat', feet, 1).length, 1)
})

test('a chest that was looked into and gave nothing rests; one that gave something is taken from again', () => {
  const shared = world(), feet = { x: 102, y: 64, z: 102 }
  let bag = 0
  const look = now => { const entry = nextStored(shared, 'log', feet, 13 - bag, { have: bag, now }); if (entry) markStored(shared, entry, bag, now); return entry }
  assert.equal(nextStored(shared, 'log', feet, 13, { have: 0, now: 500 }).pos.x, 104, 'asking is no look')
  for (let i = 0; i < LOOKS; i++) assert.equal(look(1000 + i).pos.x, 104, 'a look that only opens the chest is no rest')
  assert.equal(look(2000), null, 'nothing came in LOOKS looks: it rests')
  bag = 6
  assert.equal(look(3000).pos.x, 104, 'something came: again')
  for (let i = 1; i < LOOKS; i++) look(3000 + i)
  assert.equal(look(4000), null)
  assert.equal(look(3000 + REST_MS).pos.x, 104, 'after the rest it is looked into again')
})

function fixture ({ feet, bag = 0, gives = 0 }) {
  const shared = world(), calls = [], logs = []
  let clock = 1000
  const state = { feet: { ...feet }, bag }
  const ctx = { shared, runtime: { raw: () => ({ dimension: 'overworld' }) }, getFeet: () => state.feet, cancelled: () => false, now: () => clock, log: line => logs.push(line) }
  const ports = {
    held: () => state.bag, pending: reason => ({ done: false, result: { status: 'pending', reason } }),
    bank: async (pos, item, amount, take) => { calls.push(['bank', pos.x, item, amount, take]); state.bag += gives; return { done: false, result: { status: 'pending' } } },
    approachHome: async (_, pos) => { calls.push(['walk', pos.x]); return false }
  }
  return { ctx, ports, calls, logs, state, tick: ms => { clock += ms } }
}

test('a fuel lookup from across the starter aisle reaches an open face and reads it before returning to the furnace', async () => {
  const f = fixture({ feet: { x: 99.5, y: 65, z: 105.5 }, gives: 1 })
  f.ctx.shared.playerChestMemory.seen.set('104,65,104', large([['charcoal', 1]]))
  const activity = []
  f.ctx.activity = line => activity.push(line)
  f.ports.approachHome = async (_, pos, options) => {
    assert.match(activity.at(-1), /チェスト.*charcoal.*手持ち0個/)
    assert.equal(options?.open, true)
    f.state.feet = { x: pos.x - 1.5, y: pos.y, z: pos.z + 1.5 }
    return true
  }
  await takeStored(f.ctx, 'charcoal', 1, f.ports)
  assert.deepEqual(f.calls, [['bank', 104, 'charcoal', 1, true]])
  assert.equal(f.state.bag, 1)
})

test('a cancelled or incomplete approach cannot open a distant chest', async () => {
  const f = fixture({ feet: { x: 99.5, y: 65, z: 105.5 } })
  f.ports.approachHome = async () => true
  await takeStored(f.ctx, 'log', 12, f.ports)
  f.ports.approachHome = async () => {
    f.state.feet = { x: 103, y: 65, z: 105 }
    f.ctx.cancelled = () => true
    return true
  }
  await takeStored(f.ctx, 'log', 12, f.ports)
  assert.deepEqual(f.calls, [])
})

test('a full-bag refusal can be retried when storage actually frees a main slot', async () => {
  const f = fixture({ feet: { x: 103.5, y: 64, z: 103.5 } })
  const inventory = { known: true, items: Array.from({ length: 36 }, (_, slot) => ({ slot, name: 'minecraft:dirt', count: 1 })) }
  f.ctx.runtime.inventory = () => inventory
  const take = () => takeStored(f.ctx, 'log', 13, f.ports)
  for (let i = 0; i < LOOKS; i++) await take()
  assert.equal(await take(), null)
  inventory.items.pop()
  inventory.uncertain = true
  assert.equal(await take(), null)
  inventory.uncertain = false
  assert.ok(await take())
  assert.equal(f.calls.length, LOOKS + 1)
  for (let i = 1; i < LOOKS; i++) await take()
  assert.equal(await take(), null)
})

test('beside the home\'s chest the missing count is taken from it, once, and said once', async () => {
  const f = fixture({ feet: { x: 103.5, y: 64, z: 103.5 }, bag: 3, gives: 10 })
  const out = await takeStored(f.ctx, 'log', 13, f.ports)
  assert.equal(out.done, false)
  assert.deepEqual(f.calls, [['bank', 104, 'log', 13, true]])
  assert.equal(f.logs.length, 1)
  assert.match(f.logs[0], /log は記録済みのチェスト \(104, 65, 104\) に 12 個あるため、作る前にそこから取り出します（不足 10）/)
  assert.equal(await takeStored(f.ctx, 'log', 13, f.ports), null, 'held: nothing more to take')
})

test('a chest that gave nothing is left and the thing is made as before', async () => {
  const f = fixture({ feet: { x: 103.5, y: 64, z: 103.5 }, bag: 3, gives: 0 })
  for (let i = 0; i < LOOKS; i++) assert.notEqual(await takeStored(f.ctx, 'log', 13, f.ports), null)
  assert.equal(await takeStored(f.ctx, 'log', 13, f.ports), null)
  assert.equal(f.calls.length, LOOKS)
})

test('live 2026-12-05 02:06 JST: the look that only opens the house chest does not rest it, the next one takes', async () => {
  // bank answers pending while the chest is opened and read; the cobblestone comes out on the following look.
  const f = fixture({ feet: { x: 103.5, y: 64, z: 103.5 }, bag: 3 })
  let looks = 0
  f.ports.bank = async (pos, item, amount) => { f.calls.push(['bank', amount]); if (++looks === 2) f.state.bag = amount; return { done: false, result: { status: 'pending' } } }
  assert.notEqual(await takeStored(f.ctx, 'log', 13, f.ports), null, 'opens the chest')
  f.tick(1000)
  assert.notEqual(await takeStored(f.ctx, 'log', 13, f.ports), null, 'still taken from, not rested')
  assert.equal(f.state.bag, 13)
  assert.equal(f.calls.length, 2)
  assert.ok(!f.logs.some(line => /前回そこで増えなかった/.test(line)))
})

test('away from home the way home is walked first, and given up after WALK_MS', async () => {
  const f = fixture({ feet: { x: 140.5, y: 70, z: 140.5 }, bag: 0 })
  const out = await takeStored(f.ctx, 'log', 12, f.ports)
  assert.match(out.result.reason, /取りに向かっています/)
  assert.deepEqual(f.calls, [['walk', 104]])
  for (let t = 30000; t < WALK_MS; t += 30000) { f.tick(30000); assert.notEqual(await takeStored(f.ctx, 'log', 12, f.ports), null) }
  f.tick(30000)
  assert.equal(await takeStored(f.ctx, 'log', 12, f.ports), null, 'not reached in time: made another way')
  assert.equal(await takeStored(f.ctx, 'log', 12, f.ports), null, 'and it rests')
  assert.equal(f.calls.filter(c => c[0] === 'bank').length, 0)
})

// Live 2026-12-09 15:00-15:08 JST: the walk for iron_leggings began, the food step took six minutes, and the next
// look called the chest 20 m away not reached.
test('time the Bot spent on another step does not count as the walk to the chest', async () => {
  const f = fixture({ feet: { x: 140.5, y: 70, z: 140.5 }, bag: 0 })
  assert.notEqual(await takeStored(f.ctx, 'log', 12, f.ports), null)
  f.tick(WALK_MS * 2)
  assert.notEqual(await takeStored(f.ctx, 'log', 12, f.ports), null, 'eight minutes elsewhere count as one gap')
  assert.ok(!f.logs.some(line => /着けないため/.test(line)))
  const left = Math.ceil((WALK_MS - STEP_GAP_MS) / 30000)
  for (let i = 1; i < left; i++) { f.tick(30000); assert.notEqual(await takeStored(f.ctx, 'log', 12, f.ports), null) }
  f.tick(30000)
  assert.equal(await takeStored(f.ctx, 'log', 12, f.ports), null, 'four minutes of walking in all: made another way')
})

// Live 2026-12-09 08:43-08:51 JST: the first house chest was not reached from a pond, and the one beside it was walked
// to for four more minutes; the furnace was never made.
test('a home chest not reached rests the home\'s other chests for that thing too', async () => {
  const f = fixture({ feet: { x: 140.5, y: 70, z: 140.5 }, bag: 0 })
  f.ctx.shared.playerChestMemory.seen.set('105,65,104', large([['oak_log', 30]]))
  await takeStored(f.ctx, 'log', 12, f.ports)
  assert.deepEqual(f.calls, [['walk', 105]])
  for (let t = 60000; t < WALK_MS; t += 60000) { f.tick(60000); assert.notEqual(await takeStored(f.ctx, 'log', 12, f.ports), null) }
  f.calls.length = 1
  f.tick(60000)
  assert.equal(await takeStored(f.ctx, 'log', 12, f.ports), null, 'not reached: made another way')
  assert.equal(await takeStored(f.ctx, 'log', 12, f.ports), null, 'the chest beside it is not walked to either')
  assert.deepEqual(f.calls, [['walk', 105]])
  f.tick(REST_MS)
  assert.notEqual(await takeStored(f.ctx, 'log', 12, f.ports), null, 'after the rest the home is tried again')
})

test('nothing is looked for outside the overworld or with enough in the bag', async () => {
  const f = fixture({ feet: { x: 103.5, y: 64, z: 103.5 }, bag: 13 })
  assert.equal(await takeStored(f.ctx, 'log', 13, f.ports), null)
  const g = fixture({ feet: { x: 103.5, y: 64, z: 103.5 }, bag: 0 })
  g.ctx.runtime.raw = () => ({ dimension: 'nether' })
  assert.equal(await takeStored(g.ctx, 'log', 13, g.ports), null)
})

// Live 2026-12-09 13:10 JST: planks 30/32 with four logs in the bag, and a walk of 54 m to the home chest for two.
test('planks and sticks the bag can make are not walked for; a chest near the Bot is still used', async () => {
  const { madeFromBag } = require('../src/modes/craft-at-hand')
  const bag = { log: 4, planks: 30 }, held = name => bag[name] ?? 0
  assert.equal(madeFromBag('planks', 2, held), true)
  assert.equal(madeFromBag('planks', 17, held), false, 'four logs are sixteen planks')
  assert.equal(madeFromBag('stick', 8, held), true)
  assert.equal(madeFromBag('oak_boat', 1, held), false, 'only the plain parts: a boat in a chest is still taken')
  // A furnace away from the house (live 2026-12-09 22:54 JST: 65 m back through the pond for the one in a home chest,
  // 77 cobblestone and a crafting table in the bag). By the house the chest's furnace is taken as before.
  const farBag = { cobblestone: 77, crafting_table: 1 }, heldFar = name => farBag[name] ?? 0
  assert.equal(madeFromBag('furnace', 1, heldFar, { away: true }), true)
  assert.equal(madeFromBag('furnace', 1, heldFar, { away: false }), false)
  assert.equal(madeFromBag('furnace', 1, heldFar), false)
  assert.equal(madeFromBag('furnace', 1, name => ({ cobblestone: 7, crafting_table: 1 })[name] ?? 0, { away: true }), false)
  assert.equal(madeFromBag('furnace', 1, name => ({ cobblestone: 77 })[name] ?? 0, { away: true }), false, 'no table and nothing to make one of')
  assert.equal(madeFromBag('furnace', 1, name => ({ cobblestone: 77, log: 1 })[name] ?? 0, { away: true }), true)
  assert.match(require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/modes/dragon-supplies.js'), 'utf8'), /madeFromBag\(name, target - held\(name\), held, \{ away: runtime\.raw\(\)\?\.dimension === 'overworld' && require\('\.\/field-kitchen'\)\.away\(/)
  const shared = world()
  shared.playerChestMemory.seen.set('104,65,104', large([['oak_planks', 20]]))
  const calls = []
  const options = { held, bank: async (...args) => { calls.push(args); return { done: true } }, pending: reason => ({ done: false, reason }), approachHome: async () => { calls.push('walk'); return false } }
  const far = { runtime: { raw: () => ({ dimension: 'overworld' }) }, getFeet: () => ({ x: 150, y: 64, z: 104 }), shared, log () {} }
  assert.equal(await takeStored(far, 'planks', 32, { ...options, nearOnly: true }), null, '46 m off: made from the logs instead')
  assert.deepEqual(calls, [])
  const near = { ...far, getFeet: () => ({ x: 103.5, y: 65, z: 104.5 }) }
  assert.notEqual(await takeStored(near, 'planks', 32, { ...options, nearOnly: true }), null, 'beside the chest it is taken')
  assert.notEqual(await takeStored(far, 'planks', 32, options), null, 'without the rule the walk is made as before')
})
