'use strict'

const assert = require('node:assert/strict')

// Shared by travel and expedition fixtures. A lid has air below it, so
// placement must actually click the inward face of a neighbouring wall.
module.exports = function pitInteractions (getBlock, bag, changed, placed) {
  const normal = { 2: [0, -1], 3: [0, 1], 4: [-1, 0], 5: [1, 0] }
  function previewPlaceAgainst ({ clicked, position, face }) {
    const [dx, dz] = normal[face] ?? []
    return { ready: clicked.x + dx === position.x && clicked.z + dz === position.z && clicked.y === position.y &&
      getBlock(clicked.x, clicked.y, clicked.z).boundingBox === 'block' &&
      getBlock(position.x, position.y, position.z).name === 'minecraft:air' }
  }
  return {
    previewPlaceAgainst,
    async placeAgainst (request) {
      const { position, slot } = request
      assert.ok(previewPlaceAgainst(request).ready)
      assert.equal(getBlock(position.x, position.y - 1, position.z).boundingBox, 'empty')
      const row = bag.find(item => item.slot === slot && item.count > 0 && slot <= 8)
      assert.ok(row)
      row.count--
      changed.set([position.x, position.y, position.z].join(','), row.name.replace('minecraft:', ''))
      placed.push({ ...position })
    }
  }
}
