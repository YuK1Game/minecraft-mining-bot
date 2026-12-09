'use strict'

// How many eyes of ender the run asks for, in one place: the nether's rods, the pearls and the stronghold read it.
//
// The portal has twelve frames, and each holds an eye already one time in ten. The walk goes to the stronghold the
// seed predicts (stronghold-seed.js), so only a few eyes are thrown to find the way down, and one thrown eye in five
// breaks. Twenty were asked for before: six more pearls, each an enderman or some fifteen gold ingots of barter.
const EYES_WANTED = 14
// On the way, before the portal room is found: fewer than this left sends the Bot back to make more.
const EYES_TO_THROW = 2

module.exports = { EYES_WANTED, EYES_TO_THROW }
