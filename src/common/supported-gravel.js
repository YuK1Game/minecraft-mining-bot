'use strict'

const foundation = new Set(require('./standing-ground').STANDING_GROUND.map(name => 'minecraft:' + name))

// An unbroken stack of ordinary, dry gravel on a known full block will
// stand when touched from the side or shortened from above. Never supports
// an undercut. The limit includes the base, as in storage-site-terrain.
function supportedGravel (read, cell, minY = -Infinity) {
  if (!cell || ![cell.x, cell.y, cell.z].every(Number.isSafeInteger)) return false
  for (let drop = 0; drop < 8 && cell.y - drop >= minY; drop++) {
    const block = read({ x: cell.x, y: cell.y - drop, z: cell.z })
    if (block?.known !== true || block.boundingBox !== 'block' || block.extra?.length ||
      block.protected || block.protectionSource || block.natural === false) return false
    if (block.name !== 'minecraft:gravel') return drop > 0 && foundation.has(block.name)
    if (block.diggable === false) return false
  }
  return false
}

module.exports = { supportedGravel }
