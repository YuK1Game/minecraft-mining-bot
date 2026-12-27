'use strict'

// Worn-out iron armour is replaced before the Bot goes back into the Nether.
//
// The nether kit (dragon-supply-kit.js) asks only for gold boots; the iron helmet, chestplate and leggings were counted
// as present at any durability. The Bot went in with head 140, chest 41, legs 26, gold boots 18 and died twice among
// magma cubes and a ghast, health 19.6 -> 0 in seven seconds (live 2026-12-07 19:33 and 19:42 JST, legs 4 afterwards).
// A worn piece (see MIN_LEFT and HARD_LEFT), or an empty slot, asks for one fresh iron piece in the bag; the worn
// piece is used to the end (iron is spent, AGENTS.md) and dragon-wear.js puts the fresh one on when the slot empties.
const MIN_LEFT = 0.4
// Below MIN_LEFT a piece is replaced only from ingots already in the bag. The trip to the mine for the ingots waits
// until HARD_LEFT: at 0.4 for every piece the Bot left for seven iron ingots with leggings at 70 of 225 while the
// nether waited (live 2026-12-09 12:36-12:45 JST), and iron armour took 75 minutes of the seven hours of kit work
// that morning; a pair of gold boots costs hours in the mine, and two fifths of each pair were never worn.
const HARD_LEFT = 0.15
const COST = { helmet: 5, chestplate: 8, leggings: 7, boots: 4 }
const PIECES = ['helmet', 'chestplate', 'leggings']
const SLOT = /_(helmet|chestplate|leggings|boots)$/
const BETTER = /^minecraft:(?:iron|diamond|netherite)_/
const GOLD_BOOTS = /^(?:minecraft:)?golden_boots$/

const left = item => item?.durabilityKnown !== true || !Number.isFinite(item.maxDurability) || item.maxDurability <= 0
  ? 1
  : item.durabilityRemaining / item.maxDurability
const fresh = item => left(item) >= MIN_LEFT
const ingots = (carried, name) => carried.reduce((sum, item) => sum + (item?.name === 'minecraft:' + name && item.count > 0 ? item.count : 0), 0)
// A slot is covered by a piece above MIN_LEFT, or by one above HARD_LEFT while its ingots are not in the bag.
const covers = (item, carried, ingot, piece) => left(item) >= MIN_LEFT || left(item) >= HARD_LEFT && ingots(carried, ingot) < COST[piece]

// The first piece to make: [name, 1] or null when every slot is covered. `passed`: names the kit goes on without
// for now (dragon-supplies.js, a piece not obtained within the kit's stall time).
function armorWanted (worn = [], carried = [], passed = null) {
  for (const piece of PIECES) {
    if (passed?.has('iron_' + piece)) continue
    const on = worn.find(item => SLOT.exec(item?.name ?? '')?.[1] === piece)
    if (on && BETTER.test(on.name) && covers(on, carried, 'iron_ingot', piece)) continue
    const spare = carried.some(item => item?.count > 0 && SLOT.exec(item.name ?? '')?.[1] === piece && BETTER.test(item.name) && fresh(item))
    if (!spare) return ['iron_' + piece, 1]
  }
  // The gold boots the nether wants (piglins leave a gold-shod Bot alone) wear out too: 4 of 91 were left on the way in
  // and none in the bag (live 2026-12-09 03:05 JST). A worn pair asks for a fresh pair in the bag.
  const boots = worn.find(item => SLOT.exec(item?.name ?? '')?.[1] === 'boots')
  if (passed?.has('golden_boots')) return null
  if (!(boots && GOLD_BOOTS.test(boots.name) && covers(boots, carried, 'gold_ingot', 'boots')) &&
      !carried.some(item => item?.count > 0 && GOLD_BOOTS.test(item.name ?? '') && fresh(item))) return ['golden_boots', 1]
  return null
}

const IRON_PIECES = PIECES.map(piece => 'iron_' + piece)
const IRON_PIECE = /^minecraft:iron_(helmet|chestplate|leggings)$/
// The iron the kit's armour has to show for itself, in ingots: ingots and raw iron carried, and the ingots in each iron
// piece carried or worn. Making a piece leaves it as it was; only iron that came in raises it.
function ironAtHand (items = []) {
  let sum = 0
  for (const item of items) {
    if (!(item?.count > 0)) continue
    if (item.name === 'minecraft:iron_ingot' || item.name === 'minecraft:raw_iron') sum += item.count
    const piece = IRON_PIECE.exec(item.name ?? '')?.[1]
    if (piece) sum += COST[piece] * item.count
  }
  return sum
}

// Iron enough for a piece without a mine: ingots and raw iron in the bag and `home` (the same in the home's chests).
// → null when it is enough, else { need, have }. The kit sent the Bot for a chestplate with three ingots at home and
// five raw iron in an old mine it cannot enter: eight minutes of walking at 08:40 and the walk back from the gate at
// 09:19 (live 2026-12-10 JST), no iron either time. Iron armour had cost 75 minutes of kit work the day before.
function ironShort (name, carried = [], home = 0) {
  const piece = IRON_PIECE.exec('minecraft:' + String(name).replace(/^minecraft:/, ''))?.[1]
  if (!piece) return null
  const have = ingots(carried, 'iron_ingot') + ingots(carried, 'raw_iron') + Math.max(0, home)
  return have >= COST[piece] ? null : { need: COST[piece], have }
}

function resupplying (ctx) {
  return ctx.shared?.expeditionStarterOnly === true && ctx.memory?.stage === 'nether' &&
    ctx.memory.nether?.roundTrip === true && !ctx.memory.recovery && !ctx.memory.lootRecovery &&
    !ctx.mineSupplyWork && ctx.runtime.raw()?.dimension === 'overworld'
}

function checkOvens (ctx) {
  if (resupplying(ctx)) return true
  const r = ctx.memory?.recovery
  return ctx.shared?.expeditionStarterOnly === true && ctx.memory?.stage === 'nether' &&
    ctx.memory.nether?.roundTrip === true && r?.rearm && r.lootChecked && !!r.gather?.name &&
    ctx.memory.lootRecovery?.dimension !== 'overworld' && !ctx.mineSupplyWork &&
    ctx.runtime.raw()?.dimension === 'overworld'
}

// The second trip needs its missing fighting kit. The home reserve
// handles its own replacement pick, iron boots, sword and bucket.
function tripIronCost (worn, carried) {
  const all = [...worn, ...carried]
  const passed = new Set()
  let amount = 0
  for (const name of ['shield', 'flint_and_steel']) {
    if (!all.some(row => row?.name === 'minecraft:' + name && row.count > 0)) amount++
  }
  for (let i = 0; i < PIECES.length; i++) {
    const want = armorWanted(worn, carried, passed)?.[0]
    if (!IRON_PIECES.includes(want)) break
    amount += COST[want.slice(5)]
    passed.add(want)
  }
  return amount
}

module.exports = { armorWanted, ironAtHand, ironShort, IRON_PIECES, MIN_LEFT, HARD_LEFT, resupplying, checkOvens, tripIronCost }
