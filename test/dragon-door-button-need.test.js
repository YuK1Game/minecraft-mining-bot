'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createButtonFix, clearButtonWant } = require('../src/modes/house/door-button-fix')
const { buttonNeed, buttonPlankNeeded } = require('../src/modes/house/door-button-need')
const { takeStored } = require('../src/modes/dragon-stored-items')

// Live 2026-12-09 15:45-15:48 JST: the outer door's button was gone, the coal and the planks the Bot went for lay in
// chests behind that door, and it stood outside with 792 lines of 「付け直すボタンも板材もありません」.
const BUTTON_AT = { x: 42, y: 80, z: 18 }
const large = rows => { const slots = Array.from({ length: 54 }, (_, slot) => ({ slot, name: null, count: 0 })); rows.forEach(([name, count], i) => { slots[i] = { slot: i, name: 'minecraft:' + name, count } }); return slots }

function fixture (items = []) {
  let clock = 1000
  const logs = [], calls = []
  const bag = { known: true, items: items.map(([name, count], slot) => ({ slot, name: 'minecraft:' + name, count })) }
  const state = { feet: { x: 60.5, y: 79, z: 19.5 } } // outside the 17 x 17 house at (30..46, 79.., 10..26)
  const shared = {
    playerHouse: { origin: { x: 30, y: 79, z: 10 } },
    playerChestMemory: { seen: new Map([
      ['34,79,13', large([['oak_planks', 2], ['coal', 3]])], // in the house, behind the door
      ['62,79,19', large([['oak_planks', 8]])] // a chest in the yard, outside the walls
    ]) }
  }
  const ctx = { shared, runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => bag }, getFeet: () => state.feet, cancelled: () => false, now: () => clock, log: line => logs.push(line) }
  const ports = {
    held: name => bag.items.filter(i => i.name.endsWith(name)).reduce((n, i) => n + i.count, 0),
    pending: reason => ({ done: false, result: { status: 'pending', reason } }),
    bank: async (pos, item) => { calls.push(['bank', pos.x, item]); return { done: false, result: { status: 'pending' } } },
    approachHome: async (_, pos) => { calls.push(['walk', pos.x]); return false }
  }
  // The fixer finds air where the button was, its support standing, and nothing in the bag to make one.
  const fix = createButtonFix({
    operations: {}, getInventory: () => bag, now: () => clock, log: line => logs.push(line),
    getBlock: (x, y, z) => x === BUTTON_AT.x && y === BUTTON_AT.y && z === BUTTON_AT.z ? { known: true, name: 'minecraft:air', boundingBox: 'empty' } : { known: true, name: 'minecraft:cobblestone', boundingBox: 'block' }
  })
  const knockedOff = () => fix({ position: BUTTON_AT, support: { position: { x: BUTTON_AT.x, y: BUTTON_AT.y, z: BUTTON_AT.z + 1 }, face: 'north' } })
  return { ctx, ports, logs, calls, bag, state, knockedOff, tick: ms => { clock += ms } }
}

test('a door waiting for a plank makes the plank the step, and says so once', async t => {
  t.after(clearButtonWant)
  const f = fixture([['cooked_cod', 5]])
  const asked = []
  const supplies = { acquire: async (name, count) => { asked.push([name, count]); return { done: false, reason: 'planks' } } }
  assert.equal(await buttonNeed({ ctx: f.ctx, supplies }), null, 'no door waits: nothing to do')
  assert.equal(await f.knockedOff(), false)
  assert.equal(buttonPlankNeeded(f.ctx), true)
  assert.deepEqual(await buttonNeed({ ctx: f.ctx, supplies }), { done: false, reason: 'planks' })
  await buttonNeed({ ctx: f.ctx, supplies })
  assert.deepEqual(asked, [['planks', 1], ['planks', 1]])
  assert.equal(f.logs.filter(line => /ほかの調達より先に板材を用意します/.test(line)).length, 1)
})

test('with a plank or a button in the bag the door is the next crossing\'s work, and after ten minutes the want is over', async t => {
  t.after(clearButtonWant)
  const supplies = { acquire: async () => assert.fail('nothing is asked for') }
  for (const item of ['birch_planks', 'wooden_button', 'stone_button']) {
    const f = fixture([])
    await f.knockedOff()
    f.bag.items.push({ slot: 0, name: 'minecraft:' + item, count: 1 })
    assert.equal(await buttonNeed({ ctx: f.ctx, supplies }), null, item)
    clearButtonWant()
  }
  const f = fixture([])
  await f.knockedOff()
  f.tick(10 * 60000)
  assert.equal(await buttonNeed({ ctx: f.ctx, supplies }), null)
  const unknown = fixture([])
  await unknown.knockedOff()
  unknown.bag.known = false
  assert.equal(buttonPlankNeeded(unknown.ctx), false, 'a bag not received is not called empty')
})

test('while the door waits, no chest inside the house is a source; a chest outside and a Bot inside are not held', async t => {
  t.after(clearButtonWant)
  const f = fixture([])
  assert.notEqual(await takeStored(f.ctx, 'coal', 1, f.ports), null, 'before the button is gone the house chest is used')
  assert.deepEqual(f.calls, [['walk', 34]])
  f.calls.length = 0
  await f.knockedOff()
  assert.equal(await takeStored(f.ctx, 'coal', 1, f.ports), null, 'the coal lies behind the door')
  assert.deepEqual(f.calls, [])
  assert.notEqual(await takeStored(f.ctx, 'planks', 1, f.ports), null, 'the planks in the yard are taken')
  assert.deepEqual(f.calls, [['bank', 62, 'planks']])
  f.state.feet = { x: 36.5, y: 79, z: 14.5 }
  assert.equal(buttonPlankNeeded(f.ctx), false, 'inside the house the door keeps the Bot from nothing')
  assert.notEqual(await takeStored(f.ctx, 'coal', 1, f.ports), null)
  f.state.feet = { x: 60.5, y: 79, z: 19.5 }
  f.calls.length = 0
  assert.ok(!f.logs.some(line => /前回そこで増えなかった/.test(line)))
  clearButtonWant()
  assert.notEqual(await takeStored(f.ctx, 'coal', 1, f.ports), null, 'the door is passable again: the chest is used')
})
