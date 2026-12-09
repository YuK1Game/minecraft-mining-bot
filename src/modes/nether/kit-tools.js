'use strict'

// The sword and the pickaxe the nether kit asks for when none that works is carried.
//
// The kit asked for an iron one each time. After the death of 2026-12-09 19:12 JST the sword was gone, the arm step
// took a stone sword out of the house's chest (a worn one, under the kit's twenty uses), and the kit stood on
// 「iron_sword 0/1 ← iron_ingot 1/6 ← coal 0/1」 and 「… ← planks 0/2 ← log 0/1」 from 19:17: the furnace had no fuel,
// the trees by the house give no log, and three skeletons stood at the door. Iron has been the day's scarce thing
// (the armour waited on it for hours), and a stone sword or pickaxe is two or three cobblestone and a stick, which
// the kit carries. The kit itself takes a stone one for a working one (dragon-supplies.js).
// So: iron when the ingots for it lie in the bag now, else stone.
const INGOTS = { sword: 2, pickaxe: 3 }

function toolWanted (kind, ingots = 0) {
  return ingots >= INGOTS[kind] ? 'iron_' + kind : 'stone_' + kind
}

module.exports = { toolWanted, INGOTS }
