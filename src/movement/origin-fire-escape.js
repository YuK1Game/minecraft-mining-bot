'use strict'

// When a fire or soul_fire block ignites at the Bot's current standing cell
// (e.g. a ghast fireball in the Nether, live 2026-12-07 03:10 JST), bodyFree()
// rejects the origin with NAVIGATION_ORIGIN_UNSUPPORTED and no walk can start
// to leave the fire. Allow ONLY the initial short connector out of the
// already-occupied fire cell(s) to an adjacent fully safe land cell.
// Never exempt lava, other hazards, or any fire cell outside the origin.
const { knownEmptyFirefly } = require('../common/terrain-hazards')

const FIRE_BODY = /^(?:minecraft:)?(?:fire|soul_fire)$/

function originFireEscape ({ roundedOrigin, geometryBlockAt, world, HALF_WIDTH, HEIGHT, EPSILON, HAZARD, wallSkin }) {
  const xLo = Math.floor(roundedOrigin.x - HALF_WIDTH + EPSILON), xHi = Math.floor(roundedOrigin.x + HALF_WIDTH - EPSILON)
  const zLo = Math.floor(roundedOrigin.z - HALF_WIDTH + EPSILON), zHi = Math.floor(roundedOrigin.z + HALF_WIDTH - EPSILON)
  const yLo = Math.floor(roundedOrigin.y + EPSILON), yHi = Math.floor(roundedOrigin.y + HEIGHT - EPSILON)
  const fireCells = new Set()
  for (let x = xLo; x <= xHi; x++) {
    for (let z = zLo; z <= zHi; z++) {
      for (let y = yLo; y <= yHi; y++) {
        const block = geometryBlockAt({ x, y, z })
        if (FIRE_BODY.test(block.name) && !block.waterloggedSolid) fireCells.add(`${x},${y},${z}`)
      }
    }
  }
  if (!fireCells.size) return null

  const freeExceptOriginFire = (position, horizontalSkin) => {
    for (let x = Math.floor(position.x - HALF_WIDTH + EPSILON); x <= Math.floor(position.x + HALF_WIDTH - EPSILON); x++) {
      for (let z = Math.floor(position.z - HALF_WIDTH + EPSILON); z <= Math.floor(position.z + HALF_WIDTH - EPSILON); z++) {
        for (let y = Math.floor(position.y + EPSILON); y <= Math.floor(position.y + HEIGHT - EPSILON); y++) {
          const block = geometryBlockAt({ x, y, z })
          if (block.waterloggedSolid && !(block.waterloggedLowerSlab && position.y >= y + 0.5 - EPSILON)) return false
          if (HAZARD.test(block.name)) {
            if (fireCells.has(`${x},${y},${z}`) && FIRE_BODY.test(block.name)) continue
            const raw = block.name === 'firefly_bush' && world.getBlock(x, y, z)
            if (!knownEmptyFirefly(raw, block.shapes)) return false
          }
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

  if (!freeExceptOriginFire(roundedOrigin, wallSkin(roundedOrigin))) return null
  const stepFree = point => freeExceptOriginFire(point, wallSkin(point))
  return { stepFree }
}

module.exports = { originFireEscape }
