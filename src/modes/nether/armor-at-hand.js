'use strict'

// Armour the home's chests can give at once is put on before the next entry to the nether.
//
// The kit asks for iron pieces and waits ten minutes of each forty for their iron (dragon-supplies.js `prepare`); a
// kit committed for a way back in asks for no armour at all (kit-commit.js). Live 2026-12-10 05:42 JST the Bot stood
// at the blazes' spawner in an iron helmet and nothing else (its chestplate broke at 05:39) and a wither skeleton
// took its 20 health in five blows of 4.35, ten seconds after it arrived. The home's chests held an iron chestplate,
// a pair of golden boots and fifteen leather all the while: the kit's ten minutes for iron were spent, so the
// chestplate was never asked for, and leather is no part of the kit.
//
// For each armour slot that is empty, with no piece for it in the bag: a piece lying in a chest of the home, the
// best kind first; else a piece that the material in the bag and one chest of the home make (diamonds, iron ingots,
// leather). Only the home's large chests (dragon-stored-items.js `homeChest`): a mine's rooms are the mine's own
// and their way is long. A worn piece of any kind covers its slot here; the iron kit replaces worn pieces as before.
// The caller bounds the time (dragon-supplies.js: ten minutes of the kit's own time without one more piece).
//
// From farther than NEAR_HOME_M the walk is made only for FAR_POINTS armour points or more over the empty slots
// together: the first walk from the gate brought a chestplate, leggings and boots (nine points, six minutes each way,
// thirty seconds in the house: live 2026-12-10 05:55-06:09 JST); twenty minutes later the gold boots broke and the
// Bot set out on the same twelve minutes for a pair of leather boots, one point (06:23:15).
const { storedItems } = require('../dragon-stored-items')

const SLOTS = ['chestplate', 'leggings', 'helmet', 'boots'] // the most armour first
const COST = { helmet: 5, chestplate: 8, leggings: 7, boots: 4 }
const READY = ['diamond', 'iron', 'golden', 'chainmail', 'leather']
const MADE = [['diamond', 'diamond'], ['iron', 'iron_ingot'], ['leather', 'leather']]
const SLOT = /_(helmet|chestplate|leggings|boots)$/
const POINTS = {
  leather: { helmet: 1, chestplate: 3, leggings: 2, boots: 1 }, golden: { helmet: 2, chestplate: 5, leggings: 3, boots: 1 },
  chainmail: { helmet: 2, chestplate: 5, leggings: 4, boots: 1 }, iron: { helmet: 2, chestplate: 6, leggings: 5, boots: 2 },
  diamond: { helmet: 3, chestplate: 8, leggings: 6, boots: 3 }
}
const NEAR_HOME_M = 64, FAR_POINTS = 3
const MINE_POINTS = 2 // a piece whose material is fetched from a mine's room is worth at least this
// The gate stands 185 m from the house; farther than this the walk is the long trip's, not the kit's.
const FAR_M = 400

const slotOf = item => item?.name && item.count !== 0 ? SLOT.exec(item.name)?.[1] ?? null : null
const carriedOf = (carried, name) => carried.reduce((sum, item) => sum + (item?.name === 'minecraft:' + name && item.count > 0 ? item.count : 0), 0)

// Armour slots that have a piece, worn or in the bag.
const covered = (worn = [], carried = []) => new Set([...worn, ...carried].map(slotOf).filter(Boolean))

// Every piece the home gives now, a slot at a time: [{ slot, take, count, make, points }].
// `mined(material)`: what the mines' rooms hold of it (mine-fetch.js `reachableStored`); a piece made with it is
// fetched through the supplies (`fromMine`). Live 2026-12-11 11:17 JST the kit left with golden boots only, the home
// holding no armour and no leather, while the mines' rooms held leather 51 and diamonds 10; an enderman's five blows
// of 4.46 killed the Bot 25 s after it reached the forest (11:16:14).
function pieces (shared, feet, worn = [], carried = [], { mined = null } = {}) {
  if (!feet || !shared?.playerHouse?.origin) return []
  const have = covered(worn, carried), out = []
  const home = (name, count) => storedItems(shared, name, feet, count, { maxHomeDistance: FAR_M, minCount: count }).some(entry => entry.home)
  // Material is counted over all the home's chests together (they stand in one room: the supply takes from one after
  // another), each large chest once though the index lists it under both its halves. Live 2026-12-10 13:13 JST the
  // Bot left for the nether with no armour at all while the home held leather 2, 3, 2, 2 and 2 in five chests: no
  // one chest made a piece. A slot's material is taken off the pool before the next slot is named.
  const pool = {}
  const stock = material => {
    if (pool[material] != null) return pool[material]
    const counted = []
    for (const entry of storedItems(shared, material, feet, 1, { maxHomeDistance: FAR_M, minCount: 1 })) {
      if (!entry.home) continue
      if (counted.some(o => o.pos.y === entry.pos.y && Math.abs(o.pos.x - entry.pos.x) + Math.abs(o.pos.z - entry.pos.z) === 1 && o.count === entry.count)) continue
      counted.push(entry)
    }
    pool[material] = carriedOf(carried, material) + counted.reduce((sum, entry) => sum + entry.count, 0)
    homeHas[material] = pool[material]
    let inMines = 0
    try { inMines = mined ? Number(mined(material)) || 0 : 0 } catch { inMines = 0 }
    return (pool[material] += inMines)
  }
  const homeHas = {}
  for (const slot of SLOTS) {
    if (have.has(slot)) continue
    const ready = READY.find(kind => home(`${kind}_${slot}`, 1))
    if (ready) { out.push({ slot, take: `${ready}_${slot}`, count: 1, make: null, points: POINTS[ready][slot] }); continue }
    for (const [kind, material] of MADE) {
      if (stock(material) < COST[slot]) continue
      const fromMine = homeHas[material] < COST[slot]
      // A trip down a mine for a piece of one point is not made: live 2026-12-11 12:19-12:31 JST the leather helmet
      // was begun by the house, sent the Bot to rooms 124-147 m off, and was dropped there by the far rule, twice.
      if (fromMine && POINTS[kind][slot] < MINE_POINTS) continue
      pool[material] -= COST[slot]
      homeHas[material] = Math.max(0, homeHas[material] - COST[slot])
      out.push({ slot, take: material, count: COST[slot], make: `${kind}_${slot}`, points: POINTS[kind][slot], ...(fromMine ? { fromMine: true } : {}) })
      break
    }
  }
  return out
}

// The next piece: { slot, take, count, make } or null. `take` is what the bag must hold `count` of (the piece itself,
// or its material), `make` the piece crafted from it (null for a piece taken as it lies).
function next (shared, feet, worn = [], carried = [], options = {}) {
  const all = pieces(shared, feet, worn, carried, options)
  if (!all.length) return null
  const origin = shared.playerHouse.origin
  const far = Math.hypot(feet.x - origin.x - 3, feet.z - origin.z - 3) > NEAR_HOME_M
  // From afar a piece whose material is all in the bag is still made (no walk): live 2026-12-11 14:20 JST, leather 7
  // carried at the gate and no helmet.
  const inBag = all.find(piece => piece.make && carriedOf(carried, piece.take) >= piece.count)
  if (far && all.reduce((sum, piece) => sum + piece.points, 0) < FAR_POINTS) {
    if (!inBag) return null
    const { slot, take, count, make } = inBag
    return { slot, take, count, make }
  }
  const { slot, take, count, make, fromMine } = all[0]
  return { slot, take, count, make, ...(fromMine ? { fromMine } : {}) }
}

module.exports = { next, pieces, covered, SLOTS, COST, FAR_M, NEAR_HOME_M, FAR_POINTS }
