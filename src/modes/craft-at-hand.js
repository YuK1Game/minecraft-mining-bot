'use strict'

// Whether the bag already holds what one craft turns into the thing asked for.
//
// What a recorded chest holds is taken before it is made (owner 2026-12-02: a second boat was made while one lay
// in a chest). For the plain parts of every recipe that rule sent the Bot 54 m to a home chest for two planks with
// four logs in the bag, by a way that had failed for an hour (live 2026-12-09 13:10 JST): planks and sticks made
// from the bag are not walked for. A chest beside the Bot is still used first (dragon-stored-items.js `nearOnly`).
function madeFromBag (name, missing, held) {
  if (!(missing > 0)) return false
  if (name === 'planks') return held('log') * 4 >= missing
  if (name === 'stick') return (held('planks') + held('log') * 4) * 2 >= missing
  return false
}

module.exports = { madeFromBag }
