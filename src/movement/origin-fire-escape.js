'use strict'

// When a fire or soul_fire block ignites at the Bot's current standing cell
// (e.g. a ghast fireball in the Nether, live 2026-12-07 03:10 JST), bodyFree()
// rejects the origin with NAVIGATION_ORIGIN_UNSUPPORTED and no walk can start
// to leave the fire. Allow ONLY the initial short connector out of the
// already-occupied fire cell(s) to an adjacent fully safe land cell.
// Never exempt lava, other hazards, or any fire cell outside the origin.
const { knownEmptyFirefly } = require('../common/terrain-hazards')

// A sweet berry bush is the same: no collision box, it pricks who moves in it, and a body a corner of which has got into
// one could start no walk at all. Live 2027-01-01 16:00-16:08 JST, feet (-13.157, 119, -34.811), the bush at
// (-14, 119, -36) 0.11 inside the body: every walk and every dig-and-stack route refused for over seven minutes.
const FIRE_BODY = /^(?:minecraft:)?(?:fire|soul_fire|sweet_berry_bush)$/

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

// The fire a body already stands in, and the fire touching it, for the route out. A fireball lights a patch, not one
// cell: with the Bot's cell and the open cell beside it both burning, the only start node beside the origin was fire,
// the start was refused 「The starting footprint has no known safe support」 for all three escape cells, and health
// ran from 17 to 0 in the gate at (1937, 72, 1454) (live 2026-12-10 09:56:27-34 JST). The patch is the fire or
// soul fire cells in the body's two rows that touch the origin's fire, at most 2 cells from the origin cell; the
// cell under the target is never in it, so a route that ends must end out of the fire. Lava and other hazards stay.
const PATCH_REACH = 2
function originFirePatch ({ origin, target, blockAt, HALF_WIDTH, HEIGHT, EPSILON }) {
  if (![origin?.x, origin?.y, origin?.z].every(Number.isFinite)) return null
  const fire = (x, y, z) => { try { return FIRE_BODY.test(blockAt({ x: x + 0.5, y: y + 0.5, z: z + 0.5 })?.name ?? '') } catch { return false } }
  const ox = Math.floor(origin.x), oz = Math.floor(origin.z), y0 = Math.floor(origin.y + EPSILON), y1 = Math.floor(origin.y + HEIGHT - EPSILON)
  const tx = Number.isFinite(target?.x) ? Math.floor(target.x) : null, tz = Number.isFinite(target?.z) ? Math.floor(target.z) : null
  const key = (x, y, z) => `${x},${y},${z}`
  const patch = new Set(), queue = []
  for (let x = Math.floor(origin.x - HALF_WIDTH + EPSILON); x <= Math.floor(origin.x + HALF_WIDTH - EPSILON); x++) {
    for (let z = Math.floor(origin.z - HALF_WIDTH + EPSILON); z <= Math.floor(origin.z + HALF_WIDTH - EPSILON); z++) {
      for (let y = y0; y <= y1; y++) if (fire(x, y, z)) { patch.add(key(x, y, z)); queue.push([x, y, z]) }
    }
  }
  if (!patch.size) return null
  while (queue.length) {
    const [x, y, z] = queue.shift()
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) {
      const nx = x + dx, ny = y + dy, nz = z + dz
      if (ny < y0 || ny > y1 || Math.max(Math.abs(nx - ox), Math.abs(nz - oz)) > PATCH_REACH || (nx === tx && nz === tz)) continue
      if (patch.has(key(nx, ny, nz)) || !fire(nx, ny, nz)) continue
      patch.add(key(nx, ny, nz)); queue.push([nx, ny, nz])
    }
  }
  if (tx !== null) for (const k of [...patch]) { const [x, , z] = k.split(',').map(Number); if (x === tx && z === tz) patch.delete(k) }
  return patch.size ? patch : null
}

// Each slice of the plan, and only it, reads the patch as open: a plan run between two slices of an asynchronous plan
// does not. `swap(value)` sets the navigator's patch and answers the one before.
function * sliceWithPatch (inner, patch, swap) {
  let input
  for (;;) {
    const previous = swap(patch)
    let step
    try { step = inner.next(input) } finally { swap(previous) }
    if (step.done) return step.value
    input = yield step.value
  }
}

module.exports = { originFireEscape, originFirePatch, sliceWithPatch, FIRE_BODY }
