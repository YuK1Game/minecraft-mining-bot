'use strict'

// Where a food animal standing lower than the Bot is aimed at: near the top of its body, the part nearest the eye.
//
// The hunt aimed 0.3 above the animal's feet whatever the height between them. An animal a block or two down a bank
// was "out of reach" with its back an arm's length under the Bot: a sheep 1.1 m off and 2 below is 3.8 m from the eye
// at its feet and 2.6 m at its back. The hunt walked its three steps along the edge, gave up and went for another
// animal, for hours with nothing to eat (live 2026-12-02 04:27-05:25 JST: 「狩りは空振り sheep#25180 歩数=3 距離=1.1m
// 高低-2.0」, 「pig#25031 距離=2.3m 高低-2.0」, 「pig#25288 距離=2.6m 高低-1.0」, hunger 12 -> 9).
// Only the hunt's aim, and only for an animal lower than the Bot: level and higher animals are aimed at as before.
const TOP = new Map([['minecraft:cow', 1.3], ['minecraft:mooshroom', 1.3], ['minecraft:sheep', 1.3], ['minecraft:pig', 0.9], ['minecraft:chicken', 0.7], ['minecraft:rabbit', 0.4]])
const EYE = 1.62, LOWER = 0.75, SKIN = 0.15

// `eyeAbove`: the eye's height over the animal's feet. `usual`: the aim height used for a level animal.
function huntAimHeight (type, eyeAbove, usual = 0.3) {
  const top = TOP.get(type)
  if (!top || !Number.isFinite(eyeAbove) || eyeAbove - EYE < LOWER) return usual
  return Math.max(usual, top - SKIN)
}

module.exports = { huntAimHeight, TOP }
