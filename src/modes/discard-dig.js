'use strict'

// A place to throw rubble from, dug when none is there: four cells to one side, at the feet's height.
//
// The discard throws from a walkable cell 3-6 m away and walks back before the pickup delay ends (player-discard.js).
// Up a pillar in a one-wide shaft no such cell exists, and a full bag stood there: no stone pickaxe could be crafted
// 「クラフト結果を置く空きスロットがありません」, 「いらない物を捨てる場所がありません」 nineteen times, the obsidian step
// held for fourteen minutes (live 2026-12-05 16:37-16:51 JST, (15370,63,11628), 36/36 slots).
const { createBuildWalk } = require('./player-build-walk')

const SIDE = 4
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]

// `dig(cell)` for player-discard.js: true once the Bot stands in that cell.
function discardDigger (ctx) {
  if (typeof ctx?.hands?.block !== 'function') return null
  return async cell => {
    const walk = createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared?.playerHouse, log: ctx.log })
    try {
      const out = await walk(cell, { done: c => c.x === cell.x && c.y === cell.y && c.z === cell.z, aborted: () => ctx.cancelled?.() === true })
      return out?.ok === true
    } catch { return false }
  }
}

// After the throw, the dug side is closed at its mouth (feet height) with a block from the bag: the stacks thrown at its
// end were walked over and taken up again within a minute or so, four times (live 2026-12-05 17:00-17:06 JST, the
// same cobbled deepslate 64 / tuff 11 / cobbled deepslate 51 thrown again and again, the bag 33 <-> 36).
function discardSealer (ctx) {
  if (typeof ctx?.hands?.place !== 'function') return null
  return async cell => { try { return !!await ctx.hands.place(cell, { any: true }) } catch { return false } }
}

// The mouth of a side dug from `home` towards `end`.
const mouthOf = (home, end) => {
  const x = Math.floor(home.x), y = Math.floor(home.y + 0.05), z = Math.floor(home.z)
  return { x: x + Math.sign(end.x - x), y, z: z + Math.sign(end.z - z) }
}

// The cells tried, nearest side first.
const sideCells = feet => {
  const x = Math.floor(feet.x), y = Math.floor(feet.y + 0.05), z = Math.floor(feet.z)
  return SIDES.map(([dx, dz]) => ({ x: x + SIDE * dx, y, z: z + SIDE * dz }))
}

module.exports = { discardDigger, discardSealer, mouthOf, sideCells, SIDE }
