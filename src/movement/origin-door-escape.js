'use strict'

// When a hinged door closes or swings open onto the Bot's standing edge (e.g.
// (15341.6, 79, 11519.6) overlapping both the closed east panel [0.8125, 1] and
// the open south panel [0.8125, 1] by 0.0875 m), bodyFree() rejects the origin
// in both door states. Allow stepping out of the origin's own door panel ONLY
// along a connector that stays on the same side of the panel mid-plane, never
// increases overlap with the panel, and remains strictly free of all other blocks.
const MAX_PANEL_OVERLAP = 3 / 16 + 0.01

function originDoorEscape ({ roundedOrigin, geometryBlockAt, world, HALF_WIDTH, HEIGHT, EPSILON, HAZARD, wallSkin }) {
  const cx = Math.floor(roundedOrigin.x), cz = Math.floor(roundedOrigin.z)
  const yLo = Math.floor(roundedOrigin.y + EPSILON), yHi = Math.floor(roundedOrigin.y + HEIGHT - EPSILON)
  const doorBoxes = []
  for (let y = yLo; y <= yHi; y++) {
    const block = geometryBlockAt({ x: cx, y, z: cz })
    if (!/_door$/.test(block.name) || block.waterloggedSolid) continue
    for (const shape of block.shapes) doorBoxes.push({ y, shape })
  }
  if (!doorBoxes.length) return null

  const boxOverlap = (pos, { y, shape }) => {
    if (pos.y + HEIGHT <= y + shape[1] + EPSILON || pos.y >= y + shape[4] - EPSILON) return 0
    const ox = Math.min(pos.x + HALF_WIDTH, cx + shape[3]) - Math.max(pos.x - HALF_WIDTH, cx + shape[0])
    const oz = Math.min(pos.z + HALF_WIDTH, cz + shape[5]) - Math.max(pos.z - HALF_WIDTH, cz + shape[2])
    return ox > 0 && oz > 0 ? Math.min(ox, oz) : 0
  }
  const overlap = pos => doorBoxes.reduce((max, item) => Math.max(max, boxOverlap(pos, item)), 0)
  const initialOverlap = overlap(roundedOrigin)
  if (initialOverlap <= 0 || initialOverlap > MAX_PANEL_OVERLAP) return null

  const freeExceptOriginDoor = (position, horizontalSkin) => {
    for (let x = Math.floor(position.x - HALF_WIDTH + EPSILON); x <= Math.floor(position.x + HALF_WIDTH - EPSILON); x++) {
      for (let z = Math.floor(position.z - HALF_WIDTH + EPSILON); z <= Math.floor(position.z + HALF_WIDTH - EPSILON); z++) {
        for (let y = Math.floor(position.y + EPSILON); y <= Math.floor(position.y + HEIGHT - EPSILON); y++) {
          const block = geometryBlockAt({ x, y, z })
          if (block.waterloggedSolid && !(block.waterloggedLowerSlab && position.y >= y + 0.5 - EPSILON)) return false
          if (HAZARD.test(block.name)) {
            const raw = block.name === 'firefly_bush' && world.getBlock(x, y, z)
            if (!(block.name === 'firefly_bush' && block.shapes.length === 0 && raw?.known === true && String(raw.name).replace(/^minecraft:/, '') === 'firefly_bush' && raw.boundingBox === 'empty' && !raw.extra?.length)) return false
          }
          if (x === cx && z === cz && /_door$/.test(block.name)) continue
          for (const shape of block.shapes) {
            if (position.x + HALF_WIDTH > x + shape[0] + horizontalSkin && position.x - HALF_WIDTH < x + shape[3] - horizontalSkin &&
                position.y + HEIGHT > y + shape[1] + EPSILON && position.y < y + shape[4] - EPSILON &&
                position.z + HALF_WIDTH > z + shape[2] + horizontalSkin && position.z - HALF_WIDTH < z + shape[5] - horizontalSkin) return false
          }
        }
      }
    }
    return true
  }
  if (!freeExceptOriginDoor(roundedOrigin, wallSkin(roundedOrigin))) return null

  const overlapped = doorBoxes.filter(item => boxOverlap(roundedOrigin, item) > 0)
  const canExitTo = candidate => overlapped.every(({ shape }) => {
    const dx = shape[3] - shape[0], dz = shape[5] - shape[2]
    if (dx < dz) {
      const mx = cx + (shape[0] + shape[3]) / 2
      return (roundedOrigin.x - mx) * (candidate.x - mx) > 0
    }
    if (dz < dx) {
      const mz = cz + (shape[2] + shape[5]) / 2
      return (roundedOrigin.z - mz) * (candidate.z - mz) > 0
    }
    return false
  })
  const stepFree = (point, prevOverlap) => freeExceptOriginDoor(point, wallSkin(point)) && overlap(point) <= prevOverlap + 1e-6

  return { overlap, canExitTo, stepFree }
}

module.exports = { originDoorEscape }
