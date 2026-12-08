'use strict'

// Worn-out iron armour is replaced before the Bot goes back into the Nether.
//
// The nether kit (dragon-supply-kit.js) asks only for gold boots; the iron helmet, chestplate and leggings were counted
// as present at any durability. The Bot went in with head 140, chest 41, legs 26, gold boots 18 and died twice among
// magma cubes and a ghast, health 19.6 -> 0 in seven seconds (live 2026-12-07 19:33 and 19:42 JST, legs 4 afterwards).
// A worn piece below MIN_LEFT of its durability, or an empty slot, asks for one fresh iron piece in the bag; the worn
// piece is used to the end (iron is spent, AGENTS.md) and dragon-wear.js puts the fresh one on when the slot empties.
const MIN_LEFT = 0.4
const PIECES = ['helmet', 'chestplate', 'leggings']
const SLOT = /_(helmet|chestplate|leggings|boots)$/
const BETTER = /^minecraft:(?:iron|diamond|netherite)_/
const GOLD_BOOTS = /^(?:minecraft:)?golden_boots$/

const fresh = item => item?.durabilityKnown !== true || !Number.isFinite(item.maxDurability) || item.maxDurability <= 0 ||
  item.durabilityRemaining / item.maxDurability >= MIN_LEFT

// The first iron piece to make: [name, 1] or null when every slot is covered.
function armorWanted (worn = [], carried = []) {
  for (const piece of PIECES) {
    const on = worn.find(item => SLOT.exec(item?.name ?? '')?.[1] === piece)
    if (on && BETTER.test(on.name) && fresh(on)) continue
    const spare = carried.some(item => item?.count > 0 && SLOT.exec(item.name ?? '')?.[1] === piece && BETTER.test(item.name) && fresh(item))
    if (!spare) return ['iron_' + piece, 1]
  }
  // The gold boots the nether wants (piglins leave a gold-shod Bot alone) wear out too: 4 of 91 were left on the way in
  // and none in the bag (live 2026-12-09 03:05 JST). A pair below MIN_LEFT asks for a fresh pair in the bag.
  const boots = worn.find(item => SLOT.exec(item?.name ?? '')?.[1] === 'boots')
  if (!(boots && GOLD_BOOTS.test(boots.name) && fresh(boots)) &&
      !carried.some(item => item?.count > 0 && GOLD_BOOTS.test(item.name ?? '') && fresh(item))) return ['golden_boots', 1]
  return null
}

module.exports = { armorWanted, MIN_LEFT }
