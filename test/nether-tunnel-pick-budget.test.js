'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { cellsLeft, carriedUses, pickWanted, banked, MAX_STONE } = require('../src/modes/nether/tunnel-pick-budget')

// Live 2026-12-08 16:01 JST: gate (1932, 73, 1456), seed fortress (1960, 2104), one cell dug.
const live = () => ({ gate: { x: 1932, y: 73, z: 1456 }, fortressTunnel: { v: 2, goal: { x: 1960, z: 2104 }, dug: ['1933,72,1454'], refused: [], stuck: 0 } })
const pick = (name, left) => ({ name: 'minecraft:' + name, count: 1, durabilityRemaining: left })

test('the live tunnel still needs well over one iron pickaxe', () => {
  const left = cellsLeft(live())
  assert.ok(left > 1300 && left < 1500, String(left))
  assert.equal(carriedUses([pick('iron_pickaxe', 235)]), 235)
})

test('three banked diamonds make a diamond pickaxe before the nether', () => {
  assert.deepEqual(pickWanted(live(), [pick('iron_pickaxe', 235)], { diamonds: 13 }), ['diamond_pickaxe', 1])
})

test('without diamonds stone pickaxes are added one at a time up to the cap', () => {
  assert.deepEqual(pickWanted(live(), [pick('iron_pickaxe', 235)], { diamonds: 2 }), ['stone_pickaxe', 1])
  const stones = Array.from({ length: MAX_STONE }, () => pick('stone_pickaxe', 131))
  assert.equal(pickWanted(live(), [pick('iron_pickaxe', 235), ...stones], { diamonds: 0 }), null)
})

test('a carried diamond pickaxe that covers the rest asks for nothing more', () => {
  assert.equal(pickWanted(live(), [pick('diamond_pickaxe', 1561)], { diamonds: 13 }), null)
})

test('a finished tunnel or a found fortress needs no pickaxe budget', () => {
  assert.equal(cellsLeft({ ...live(), fortress: { x: 1960, y: 70, z: 2100 } }), 0)
  assert.equal(cellsLeft({ ...live(), fortressTunnel: { ...live().fortressTunnel, done: true } }), 0)
  assert.ok(cellsLeft({ ...live(), fortressTunnel: { ...live().fortressTunnel, done: true, walled: { x: 1933, y: 40, z: 1700 } } }) > 0)
  assert.equal(pickWanted(undefined, [], { diamonds: 13 }), null)
})

test('the tunnel left shrinks with the dug cells nearest the goal', () => {
  const near = live(); near.fortressTunnel.dug.push('1955,114,2050')
  assert.ok(cellsLeft(near) < 200)
  assert.deepEqual(pickWanted(near, [pick('iron_pickaxe', 235), pick('stone_pickaxe', 131)], { diamonds: 0 }), null)
})

test('banked counts every remembered chest', () => {
  const shared = { playerChestMemory: { seen: new Map([['1,2,3', [{ name: 'minecraft:diamond', count: 12 }, null]], ['4,5,6', [{ name: 'minecraft:diamond', count: 1 }]]]) } }
  assert.equal(banked(shared, 'diamond'), 13)
})

// Live 2026-12-09 16:09-16:13 JST: the top-up's half-hour skip ran out four minutes into the walk to the gate and
// the Bot turned round for one more stone pickaxe, 130 m back.
test('the pickaxes are topped up at home, and away from it only when less than one fresh stone pickaxe is carried', () => {
  const { topUpHere, HOME_M, ONE_STONE } = require('../src/modes/nether/tunnel-pick-budget')
  const origin = { x: 15334, y: 79, z: 11505 }
  assert.equal(topUpHere({ feet: { x: 15340, y: 79, z: 11520 }, origin, uses: ONE_STONE }), true, 'at home')
  assert.equal(topUpHere({ feet: { x: origin.x + HOME_M + 20, y: 70, z: origin.z }, origin, uses: ONE_STONE }), false, 'on the way to the gate with a pickaxe')
  assert.equal(topUpHere({ feet: { x: 15462, y: 72, z: 11654 }, origin, uses: ONE_STONE - 1 }), true, 'by the gate with a worn one: back for more')
  assert.equal(topUpHere({ feet: { x: 15462, y: 72, z: 11654 }, origin: null, uses: 500 }), true, 'no house known: as before')
  assert.equal(topUpHere({ feet: null, origin, uses: 500 }), true)
})

test('the bag keeps the tunnel\'s stone pickaxes while the tunnel has cells left', () => {
  const { stoneKept } = require('../src/modes/nether/tunnel-pick-budget')
  assert.equal(stoneKept(live()), MAX_STONE)
  assert.equal(stoneKept({ ...live(), fortress: { x: 1960, y: 70, z: 2100 } }), 0)
  assert.equal(stoneKept(undefined), 0)
})
