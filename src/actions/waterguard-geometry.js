'use strict'

// Aim at a received block's actual selection surface, including partial
// blocks. A registry shape is geometry, never proof that a world cell exists.
const { interactionSightError } = require('./interaction-sight')
const { propertiesMatch, possibleProperties, receivedBoxes, receivedFaceContains, NORMAL } = require('./received-block-shape')

function rayEntry (eye, point, at, box) {
  let enter = -Infinity, leave = Infinity, face = null
  for (let axis = 0; axis < 3; axis++) {
    const key = ['x', 'y', 'z'][axis], delta = point[key] - eye[key], low = at[key] + box[axis], high = at[key] + box[axis + 3]
    if (Math.abs(delta) < 1e-10) { if (eye[key] < low || eye[key] > high) return null; continue }
    let near = (low - eye[key]) / delta, far = (high - eye[key]) / delta
    if (near > far) [near, far] = [far, near]
    if (near > enter) { enter = near; face = axis === 0 ? (delta > 0 ? 4 : 5) : axis === 1 ? (delta > 0 ? 0 : 1) : (delta > 0 ? 2 : 3) }
    leave = Math.min(leave, far)
    if (enter > leave + 1e-8) return null
  }
  return enter >= 0 && enter <= 1 + 1e-7 && leave >= 0 ? { enter, face } : null
}

function visibleWaterguardFace ({ eye, target, block, getBlock, throughRunningWater = false, throughWater = false }) {
  const boxes = receivedBoxes(block)
  if (!boxes?.length || !eye || !['x', 'y', 'z'].every(key => Number.isFinite(eye[key]))) return null
  const AIR = /^minecraft:(?:air|cave_air|void_air)$/
  const plainWater = b => b?.known === true && (!Array.isArray(b.extra) || b.extra.length === 0) && /^minecraft:(?:flowing_)?water$/.test(b.name ?? '')
  const running = b => plainWater(b) && Number(b.properties?.liquid_depth) !== 0
  const sightOpts = throughWater === true ? { throughWater: true } : throughRunningWater === true ? { throughRunningWater: true } : undefined
  const candidates = []
  for (const box of boxes) for (let face = 0; face < NORMAL.length; face++) {
    const n = NORMAL[face], axis = n.x ? 0 : n.y ? 1 : 2, key = ['x', 'y', 'z'][axis], sign = n.x || n.y || n.z
    const plane = box[axis + (sign > 0 ? 3 : 0)]
    if (plane < 0 || plane > 1 || (eye[key] - target[key] - plane) * sign <= 1e-6) continue
    const neighbor = getBlock(target.x + n.x, target.y + n.y, target.z + n.z)
    const open = neighbor?.known === true && (AIR.test(neighbor.name ?? '') && (!Array.isArray(neighbor.extra) || neighbor.extra.length === 0) || throughWater === true && plainWater(neighbor) || throughRunningWater === true && running(neighbor))
    const other = [0, 1, 2].filter(i => i !== axis)
    for (const u of [0.5, 0.25, 0.75]) for (const v of [0.5, 0.25, 0.75]) {
      const values = [0, 0, 0]; values[axis] = plane
      for (let index = 0; index < 2; index++) { const a = other[index]; values[a] = box[a] + (box[a + 3] - box[a]) * (index === 0 ? u : v) }
      if (values.some(number => number < 0 || number > 1)) continue
      const clickPos = { x: values[0], y: values[1], z: values[2] }
      const point = { x: target.x + clickPos.x, y: target.y + clickPos.y, z: target.z + clickPos.z }
      const distance = Math.hypot(point.x - eye.x, point.y - eye.y, point.z - eye.z)
      if (distance > 4.5 || interactionSightError(p => getBlock(p.x, p.y, p.z), eye, point, target, sightOpts)) continue
      const hits = boxes.map(shape => rayEntry(eye, point, target, shape)).filter(Boolean).sort((a, b) => a.enter - b.enter)
      if (!hits.length || hits[0].face !== face || Math.abs(hits[0].enter - 1) > 1e-5) continue
      const edge = Math.abs(u - 0.5) + Math.abs(v - 0.5)
      candidates.push({ face, clickPos, point, distance, open, edge })
    }
  }
  const best = candidates.sort((a, b) => Number(b.open) - Number(a.open) || a.edge - b.edge || a.distance - b.distance || a.face - b.face)[0]
  return best ? { face: best.face, clickPos: best.clickPos, point: best.point, distance: best.distance } : null
}

module.exports = { propertiesMatch, possibleProperties, receivedBoxes, receivedFaceContains, visibleWaterguardFace, NORMAL }
