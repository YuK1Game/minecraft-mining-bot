'use strict'

const { at, open, solid } = require('./mine-common')

// The highest received rung when the ladder stops 2+ below the shaft's top, and a stand beside it: { x, y, z } or null.
function lowLadderEntry (ctx, shaft) {
  if (!shaft?.ladder || !Number.isFinite(shaft.topY)) return null
  const rung = y => at(ctx, { x: shaft.ladder.x, y, z: shaft.ladder.z })
  if (rung(shaft.topY - 1)?.name === 'minecraft:ladder' || rung(shaft.topY)?.name === 'minecraft:ladder') return null
  let top = null
  for (let y = shaft.topY - 2; y >= shaft.topY - 12 && y > shaft.bottomY; y--) {
    const b = rung(y)
    if (b?.known !== true) return null
    if (b.name === 'minecraft:ladder') { top = y; break }
    if (!open(b)) return null
  }
  if (top === null || !open(rung(top + 1))) return null
  const sides = [[0, 1], [0, -1], [1, 0], [-1, 0]].map(([dx, dz]) => ({ x: shaft.ladder.x + dx, y: top, z: shaft.ladder.z + dz }))
    .filter(c => solid(at(ctx, { ...c, y: top - 1 })) && open(at(ctx, c)))
  const clear = sides.find(c => open(at(ctx, { ...c, y: top + 1 })))
  if (clear) return clear
  // A block over the stand's head (cobblestone at (15360, 75, 11502), live 2026-12-07 14:54 JST) is dug from the rung.
  const head = sides.find(c => { const b = at(ctx, { ...c, y: top + 1 }); return solid(b) && !/bedrock|chest|furnace|crafting_table|ladder|_door|barrel|shulker/.test(b.name ?? '') })
  return head ? { ...head, dig: [{ x: head.x, y: top + 1, z: head.z }] } : null
}

// A worn shaft's accepted dismount can still be in a fill column below
// the original top. Only release the shaft on the received dry landing,
// never while on the ladder, mid-air or waiting to clear the head block.
function atLowLanding (ctx, shaft, feet) {
  if (!shaft?.ladder || typeof ctx.getBlock !== 'function' || !feet ||
      feet.y < shaft.topY - 12.05 || feet.y > shaft.topY - 1.95 ||
      Math.abs(feet.y - Math.round(feet.y)) > 0.05 ||
      Math.abs(Math.floor(feet.x) - shaft.ladder.x) + Math.abs(Math.floor(feet.z) - shaft.ladder.z) !== 1) return false
  const low = lowLadderEntry(ctx, shaft)
  return !!low && !low.dig && Math.floor(feet.x) === low.x && Math.floor(feet.z) === low.z &&
    Math.abs(feet.y - low.y) <= 0.05 && at(ctx, low)?.name !== 'minecraft:ladder'
}

module.exports = { lowLadderEntry, atLowLanding }
