'use strict'

// Full natural blocks only. Nearby spikes and potent variants are unsafe
// to disturb, even when the requested face is otherwise reachable.
const caveStone = name => name === 'minecraft:cinnabar' || name === 'minecraft:sulfur'
const unsafeSulfur = name => /(?:sulfur_spike|potent_sulfur)/.test(name ?? '')
const ordinaryStone = b => caveStone(b?.name) && b.known === true && b.boundingBox === 'block' &&
  b.natural !== false && !b.protected && !b.protectionSource && !b.extra?.length && Number.isSafeInteger(b.runtimeId)

module.exports = { caveStone, unsafeSulfur, ordinaryStone }
