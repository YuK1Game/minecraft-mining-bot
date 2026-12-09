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
const { storedItems } = require('../dragon-stored-items')

const SLOTS = ['chestplate', 'leggings', 'helmet', 'boots'] // the most armour first
const COST = { helmet: 5, chestplate: 8, leggings: 7, boots: 4 }
const READY = ['diamond', 'iron', 'golden', 'chainmail', 'leather']
const MADE = [['diamond', 'diamond'], ['iron', 'iron_ingot'], ['leather', 'leather']]
const SLOT = /_(helmet|chestplate|leggings|boots)$/
// The gate stands 185 m from the house; farther than this the walk is the long trip's, not the kit's.
const FAR_M = 400

const slotOf = item => item?.name && item.count !== 0 ? SLOT.exec(item.name)?.[1] ?? null : null
const carriedOf = (carried, name) => carried.reduce((sum, item) => sum + (item?.name === 'minecraft:' + name && item.count > 0 ? item.count : 0), 0)

// Armour slots that have a piece, worn or in the bag.
const covered = (worn = [], carried = []) => new Set([...worn, ...carried].map(slotOf).filter(Boolean))

// The next piece: { slot, take, count, make } or null. `take` is what the bag must hold `count` of (the piece itself,
// or its material), `make` the piece crafted from it (null for a piece taken as it lies).
function next (shared, feet, worn = [], carried = []) {
  if (!feet || !shared?.playerHouse?.origin) return null
  const have = covered(worn, carried)
  const home = (name, count) => storedItems(shared, name, feet, count, { maxHomeDistance: FAR_M, minCount: count }).some(entry => entry.home)
  for (const slot of SLOTS) {
    if (have.has(slot)) continue
    for (const kind of READY) if (home(`${kind}_${slot}`, 1)) return { slot, take: `${kind}_${slot}`, count: 1, make: null }
    for (const [kind, material] of MADE) {
      const held = carriedOf(carried, material)
      if (held >= COST[slot] || home(material, COST[slot] - held)) return { slot, take: material, count: COST[slot], make: `${kind}_${slot}` }
    }
  }
  return null
}

module.exports = { next, covered, SLOTS, COST, FAR_M }
