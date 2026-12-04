'use strict'

const AIR = new Set(['minecraft:air', 'minecraft:cave_air', 'minecraft:void_air'])
const { ladderRayClear, bottomSlabRayClear, rayMissesBox } = require('../common/ladder-shape')
const { receivedBoxes } = require('./received-block-shape')
const { hingedDoorShape } = require('../movement/iron-door-shape')
const sightPassable = block => block?.known === true && !block.extra?.length && (AIR.has(block.name) || block.name === 'minecraft:torch' && block.boundingBox === 'empty')
const trapdoorRayClear = (block, position, eye, point) => {
  if (block?.known !== true || block.extra?.length || !/^minecraft:(?:trapdoor|[a-z_]+_trapdoor)$/.test(block.name ?? '')) return false
  const boxes = receivedBoxes(block)
  return !!boxes?.length && boxes.every(box => rayMissesBox(box, position, eye, point))
}

// The eye inside a door's own cell, beside its thin panel: the first cells of every ray are the door's (the lower half
// at the feet, the upper at the eye), and the ray is clear when it misses the panel. Without this, standing in the
// base's inner doorway, the button on the wall beside it was 「給水・操作対象の実際の面へ視線が届きません」 and the door
// could not be opened from where the Bot stood (live 2026-12-02 09:22 JST, eye (15338.49, 80.62, 11516.71), button
// (15338, 80, 11517)). Only the cell the eye is in: a door anywhere else on the ray blocks it as before.
const ownDoorRayClear = (block, position, eye, point, read) => {
  if (block?.known !== true || block.extra?.length || !/^minecraft:(?:[a-z_]+_door|wooden_door)$/.test(block.name ?? '') || /trapdoor/.test(block.name)) return false
  if (position.x !== Math.floor(eye.x) || position.z !== Math.floor(eye.z) || position.y !== Math.floor(eye.y)) return false
  // The pinned Bedrock registry exposes one static door box for every orientation; use the actual received halves.
  let boxes = null
  try { boxes = hingedDoorShape((x, y, z) => read({ x, y, z }), position) } catch { boxes = null }
  return !!boxes?.length && boxes.every(box => rayMissesBox(box, position, eye, point))
}

// Shared by the actual interaction and site previews. The clicked support
// itself is solid; only the intervening cells need to be clear.
// Null when the click can be sent, or why not: { code, message }. The code is
// what a caller decides on (OUT_OF_REACH: stand closer; SIGHT_BLOCKED: stand
// somewhere else); the message is for the log.
// `throughRunningWater`: a block is placed through water as through air (the game aims a placement past liquids). Only
// the plot's fill into running water asks for it (house-placement.js `intoFlow`): with water a wall to the ray, no
// stand saw any face beside a flooded rim cell and every fill was PLACEMENT_UNREACHED (live 2026-12-02 04:12-04:17 JST).
const plainWater = block => block?.known === true && !block.extra?.length && /^minecraft:(?:flowing_)?water$/.test(block.name ?? '')
const runningWater = block => plainWater(block) && Number(block.properties?.liquid_depth) !== 0
function interactionSightFailure (read, eye, point, clicked, { plannedClearance = null, throughRunningWater = false, throughWater = false } = {}) {
  const distance = Math.hypot(point.x - eye.x, point.y - eye.y, point.z - eye.z)
  if (!Number.isFinite(distance) || distance > 4.5) return { code: 'OUT_OF_REACH', message: '操作対象が手の届く範囲外です。' }
  const steps = Math.max(1, Math.ceil(distance / 0.05))
  for (let step = 0; step < steps; step++) {
    const ratio = step / steps
    const pos = {
      x: Math.floor(eye.x + (point.x - eye.x) * ratio),
      y: Math.floor(eye.y + (point.y - eye.y) * ratio),
      z: Math.floor(eye.z + (point.z - eye.z) * ratio)
    }
    if (pos.x === clicked.x && pos.y === clicked.y && pos.z === clicked.z) continue
    const block = read(pos)
    // Only read-only proposals pass this callback. Live interactions never do.
    if (throughWater === true && plainWater(block) || throughRunningWater === true && runningWater(block)) continue
    if (!sightPassable(block) && !ladderRayClear(block, pos, eye, point, read) && !bottomSlabRayClear(block, pos, eye, point) && !trapdoorRayClear(block, pos, eye, point) && !ownDoorRayClear(block, pos, eye, point, read) && !plannedClearance?.(block, pos)) return { code: 'SIGHT_BLOCKED', message: '操作対象への視線が遮られているか、未取得です。' }
  }
  return null
}
const interactionSightError = (read, eye, point, clicked, options) => interactionSightFailure(read, eye, point, clicked, options)?.message ?? null

function canSeePlacementFloor (read, eye, position, options) {
  const point = { x: position.x + 0.5, y: position.y, z: position.z + 0.5 }
  const support = { x: position.x, y: position.y - 1, z: position.z }
  return interactionSightError(read, eye, point, support, options) === null
}

module.exports = { canSeePlacementFloor, interactionSightError, interactionSightFailure, sightPassable }
