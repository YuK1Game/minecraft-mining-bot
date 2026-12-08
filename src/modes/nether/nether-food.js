'use strict'

// The food line the nether turns back at, shared by the trip and the kit that sends it.
//
// The kit let the Bot go in with 4 cooked food (its count had not risen for ten minutes), and the nether's hunt turned
// back below 8 at once: in through the gate, out again, about once a minute from 20:17 (live 2026-12-08, the gate at
// 15462,72,11654, 「体力・補給・接敵状況から退路へ戻ります」 eleven times in ten minutes). One number for both.
const NETHER_FOOD_MIN = 8
// …and the line the kit sends it in at, above the turn-back line: with exactly 8 the Bot left for the gate (live
// 2026-12-09 01:49 JST, cooked food 8 of 32) and ate one on the way, so the trip would turn back on its first look.
const NETHER_FOOD_ENTER = NETHER_FOOD_MIN + 4

module.exports = { NETHER_FOOD_MIN, NETHER_FOOD_ENTER }
