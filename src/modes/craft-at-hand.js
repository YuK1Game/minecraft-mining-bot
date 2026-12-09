'use strict'

// Whether the bag already holds what one craft turns into the thing asked for.
//
// What a recorded chest holds is taken before it is made (owner 2026-12-02: a second boat was made while one lay
// in a chest). For the plain parts of every recipe that rule sent the Bot 54 m to a home chest for two planks with
// four logs in the bag, by a way that had failed for an hour (live 2026-12-09 13:10 JST): planks and sticks made
// from the bag are not walked for. A chest beside the Bot is still used first (dragon-stored-items.js `nearOnly`).
//
// A furnace too, away from the house (`away`, field-kitchen.js FAR_M): the field kitchen sets one down where the Bot
// stands so that a catch is not carried home, and the one furnace lying in a home chest sent the Bot home for it all
// the same, 65 m back through the pond it had just left, with 77 cobblestone in the bag (live 2026-12-09 22:54 JST,
// 「furnace は記録済みのチェスト (15336, 79, 11513) に 1 個あるため、作る前にそこから取り出します」). By the house the
// chest's furnace is still taken first.
function madeFromBag (name, missing, held, { away = false } = {}) {
  if (!(missing > 0)) return false
  if (name === 'planks') return held('log') * 4 >= missing
  if (name === 'stick') return (held('planks') + held('log') * 4) * 2 >= missing
  if (name === 'furnace') return away === true && held('cobblestone') >= 8 * missing && (held('crafting_table') >= 1 || held('planks') >= 4 || held('log') >= 1)
  return false
}

module.exports = { madeFromBag }
