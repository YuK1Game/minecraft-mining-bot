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
  const near = live(); near.fortressTunnel.dug.push('1955,114,1700')
  assert.equal(pickWanted(near, [pick('diamond_pickaxe', 1561)], { diamonds: 13 }), null)
})

// Live 2026-12-09: a diamond pickaxe at 345 uses was 335 in the budget (「523 回分」 with two stone ones, 20:03 JST)
// and 45 in the rock: the hands keep its last 300 for obsidian and ore (dig-tool.js). The pickaxes were gone at
// 20:24, 9 m into the level tunnel.
test('a diamond pickaxe counts only the uses above the ones kept for obsidian', () => {
  const { usesOf, tripFloor, topUpHere, TRIP_STONE, ONE_STONE } = require('../src/modes/nether/tunnel-pick-budget')
  const { PREMIUM_KEEP } = require('../src/modes/dig-tool')
  assert.equal(usesOf(pick('diamond_pickaxe', 345)), 345 - PREMIUM_KEEP)
  assert.equal(usesOf(pick('diamond_pickaxe', 300)), 0)
  assert.equal(carriedUses([pick('diamond_pickaxe', 345), pick('stone_pickaxe', 47), pick('stone_pickaxe', 131)]), 45 + 47 + 131)
  // A new one is 1,261 uses of rock: the rest of the live tunnel (about 1,450 cells) takes two stone ones more.
  assert.deepEqual(pickWanted(live(), [pick('diamond_pickaxe', 1561)], { diamonds: 13 }), ['stone_pickaxe', 1])
  assert.deepEqual(pickWanted(live(), [pick('diamond_pickaxe', 1561), pick('stone_pickaxe', 131)], { diamonds: 0 }), ['stone_pickaxe', 2])
  assert.equal(pickWanted(live(), [pick('diamond_pickaxe', 1561), pick('stone_pickaxe', 131), pick('stone_pickaxe', 131)], { diamonds: 0 }), null)
  // One at its kept uses is no pickaxe for the tunnel: a second diamond one with the diamonds for it, else stone ones.
  // The number asked for counts the ones carried, so a worn one in the bag does not answer the request.
  assert.deepEqual(pickWanted(live(), [pick('diamond_pickaxe', 300)], { diamonds: 3 }), ['diamond_pickaxe', 2])
  assert.deepEqual(pickWanted(live(), [pick('diamond_pickaxe', 300), pick('stone_pickaxe', 0)], { diamonds: 0 }), ['stone_pickaxe', 2])
  // The least a trip carries: three stone pickaxes' worth, or the rest of the tunnel when that is less. Below it
  // the pickaxes are made wherever the Bot is.
  assert.equal(tripFloor(live()), TRIP_STONE * ONE_STONE)
  const near = live(); near.fortressTunnel.dug.push('1960,60,2100')
  assert.ok(tripFloor(near) < 2 * ONE_STONE, String(tripFloor(near)))
  assert.equal(tripFloor({ ...live(), fortressTunnel: { ...live().fortressTunnel, done: true } }), 0)
  const origin = { x: 15334, y: 79, z: 11505 }, gate = { x: 15462, y: 72, z: 11654 }
  assert.equal(topUpHere({ feet: gate, origin, uses: ONE_STONE, floor: tripFloor(live()) }), true, 'one pickaxe by the gate: two more are made there')
  assert.equal(topUpHere({ feet: gate, origin, uses: TRIP_STONE * ONE_STONE, floor: tripFloor(live()) }), false)
})

test('a finished tunnel needs no pickaxe budget; the fortress seen leaves the tunnel to it to be dug', () => {
  // Live 2026-12-10 01:25 JST: bricks seen at (1976, 69, 2105), the second tunnel 575 m from them, one stone pickaxe.
  const seen = { ...live(), fortress: { x: 1976, y: 69, z: 2105 } }
  assert.ok(cellsLeft(seen) > 1300, String(cellsLeft(seen)))
  seen.fortressTunnel.dug.push('1966,70,2077')
  assert.equal(cellsLeft(seen), 2 * (10 + 28) + 1, 'from the old stairs: the way to the bricks and down to their height')
  assert.equal(cellsLeft({ ...live(), fortressTunnel: { ...live().fortressTunnel, done: true } }), 0)
  assert.ok(cellsLeft({ ...live(), fortressTunnel: { ...live().fortressTunnel, done: true, walled: { x: 1933, y: 40, z: 1700 } } }) > 0)
  assert.equal(pickWanted(undefined, [], { diamonds: 13 }), null)
})

test('the tunnel left shrinks with the dug cells nearest the goal', () => {
  const near = live(); near.fortressTunnel.dug.push('1955,114,2050')
  assert.ok(cellsLeft(near) < 200)
  assert.deepEqual(pickWanted(near, [pick('iron_pickaxe', 235), pick('stone_pickaxe', 131)], { diamonds: 0 }), null)
})

// Live 2026-12-09 23:29 JST: the stairs down had reached (1960, 68, 2072), 32 m from the guess. Counted up to Y114 and
// down again that was 164 cells; it is 72.
test('on the stairs down by the fortress only the height still left is counted', () => {
  const end = live(); end.fortressTunnel.dug.push('1960,68,2072')
  assert.equal(cellsLeft(end), 2 * 32 + 8)
  assert.deepEqual(pickWanted(end, [pick('stone_pickaxe', 131)], { diamonds: 0 }), null)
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
  assert.equal(stoneKept({ ...live(), fortress: { x: 1960, y: 70, z: 2100 } }), MAX_STONE, 'the fortress seen, the tunnel still to dig')
  assert.equal(stoneKept({ ...live(), fortressTunnel: { ...live().fortressTunnel, done: true } }), 0)
  assert.equal(stoneKept(undefined), 0)
})

// Chest record of 2026-12-09: diamonds 1 + 1 in the house's chests, 7 in a mine's room at Y-15, 1 each at Y16 and Y-55.
test('the diamonds for the tunnel\'s pickaxe are counted in the home\'s chests when asked so', () => {
  const origin = { x: 15334, y: 79, z: 11505 }
  const d = count => [{ name: 'minecraft:diamond', count }]
  const shared = { playerHouse: { origin }, playerChestMemory: { seen: new Map([['15336,79,11513', d(1)], ['15335,79,11513', d(1)], ['15337,-15,11468', d(7)], ['15358,16,11503', d(1)], ['15320,-55,11384', d(1)]]) } }
  // (15335/15336, 79, 11513) are the two halves of one large chest with the same slots: its diamond is one.
  assert.equal(banked(shared, 'diamond'), 10)
  assert.equal(banked(shared, 'diamond', { home: true }), 1)
  assert.equal(banked({ playerChestMemory: shared.playerChestMemory }, 'diamond', { home: true }), 10, 'no house known: as before')
})

// The pearl hunt's tunnel (warped-forest.js): its cells are the ones counted while pearls are the goal, and a plan that
// is done for another place (the gate, after the walk back of tunnel-return.js) does not say nothing is left.
test('while pearls are the goal the cells counted are the ones to the warped forest\'s place', () => {
  const dug = []
  for (let z = 1480; z <= 2040; z++) dug.push(`1960,114,${z}`, `1960,115,${z}`)
  const nether = { gate: { x: 1932, y: 73, z: 1456 }, fortress: { x: 1976, y: 69, z: 2105 }, fortressTunnel: { goal: { x: 1932, z: 1456 }, done: true, dug },
    pearlGoal: 14, warpedCores: [{ x: 1976, z: 1912, score: 18, d: 458 }] }
  // From the trunk over the forest: sixteen blocks aside and 54 levels of stairs, three cells a level.
  assert.equal(cellsLeft(nether), 2 * 16 + 3 * 54)
  // An old stair's cells by the forest that the trunk does not lead to are not where the count begins (live
  // 2026-12-10 09:10 JST: 41 cells counted, the stairs took a whole pickaxe and more).
  const stray = [...dug, '1976,74,1912', '1976,75,1912', '1975,75,1912', '1975,76,1912']
  assert.equal(cellsLeft({ ...nether, fortressTunnel: { goal: { x: 1932, z: 1456 }, done: true, dug: stray } }), 2 * 16 + 3 * 54)
  // Arrived by its own tunnel: nothing left.
  assert.equal(cellsLeft({ ...nether, fortressTunnel: { goal: { x: 1976, z: 1912 }, done: true, dug } }), 0)
  // Without the pearl goal the fortress is the place again.
  assert.ok(cellsLeft({ ...nether, pearlGoal: undefined }) > 0)
})

// A trip back to a hunting place the dug tunnel leads to asks only the cobblestone its stay uses (trip-cobble.js).
// Live 2026-12-10 10:55:52 JST: 「cobblestone は採掘場の収納室…取りに下ります（持ち物 31、必要 128）」 with the food ready.
test('the cobblestone of a trip back to a place the dug way reaches is the stay\'s, not the journey\'s', () => {
  const { enough } = require('../src/modes/nether/trip-cobble')
  const { forestReached } = require('../src/modes/nether/tunnel-pick-budget')
  const dug = []
  for (let z = 1480; z <= 1950; z++) dug.push(`1960,114,${z}`, `1960,115,${z}`)
  const nether = { gate: { x: 1932, y: 73, z: 1456 }, fortressTunnel: { goal: { x: 1932, z: 1456 }, dug }, pearlGoal: 14, warped: { x: 1968, z: 1990, d: 540 } }
  // The trunk ends forty blocks short at Y114: the stairs down are still to dig.
  assert.equal(forestReached(nether), false)
  assert.equal(enough(nether), null)
  // Stairs down from its end, a step south and a level down each, to Y74 beside the place: reached.
  const stairs = [...dug]
  for (let i = 1; i <= 40; i++) stairs.push(`1960,${114 - i},${1950 + i}`, `1960,${115 - i},${1950 + i}`, `1960,${116 - i},${1950 + i}`)
  const down = { ...nether, fortressTunnel: { goal: { x: 1932, z: 1456 }, dug: stairs } }
  assert.equal(forestReached(down), true)
  assert.equal(enough(down), 24 + 2 + 3)
  // No pearl goal, no say.
  assert.equal(enough({ ...down, pearlGoal: undefined }), null)
  assert.equal(enough(null), null)
})
