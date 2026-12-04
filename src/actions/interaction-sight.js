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
const SIGHT_EPS = 1e-9
const CLICKED_GRAZE_MAX = 0.05
const sameCell = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.z === b.z

function cellPassable (read, pos, clicked, eye, point, options) {
  if (sameCell(pos, clicked)) return true
  const block = read(pos)
  // Only read-only proposals pass this callback. Live interactions never do.
  if (options.throughWater === true && plainWater(block) || options.throughRunningWater === true && runningWater(block)) return true
  return sightPassable(block) || ladderRayClear(block, pos, eye, point, read) || bottomSlabRayClear(block, pos, eye, point) || trapdoorRayClear(block, pos, eye, point) || ownDoorRayClear(block, pos, eye, point, read) || !!options.plannedClearance?.(block, pos)
}

function clickedFaceExposed (read, clicked, eye, point, options) {
  if (!clicked) return false
  const faceNeighbors = []
  if (Math.abs(point.x - clicked.x) < SIGHT_EPS) faceNeighbors.push({ x: clicked.x - 1, y: clicked.y, z: clicked.z })
  else if (Math.abs(point.x - (clicked.x + 1)) < SIGHT_EPS) faceNeighbors.push({ x: clicked.x + 1, y: clicked.y, z: clicked.z })
  if (Math.abs(point.y - clicked.y) < SIGHT_EPS) faceNeighbors.push({ x: clicked.x, y: clicked.y - 1, z: clicked.z })
  else if (Math.abs(point.y - (clicked.y + 1)) < SIGHT_EPS) faceNeighbors.push({ x: clicked.x, y: clicked.y + 1, z: clicked.z })
  if (Math.abs(point.z - clicked.z) < SIGHT_EPS) faceNeighbors.push({ x: clicked.x, y: clicked.y, z: clicked.z - 1 })
  else if (Math.abs(point.z - (clicked.z + 1)) < SIGHT_EPS) faceNeighbors.push({ x: clicked.x, y: clicked.y, z: clicked.z + 1 })
  const neighbors = faceNeighbors.length
    ? faceNeighbors
    : [
        { x: clicked.x - 1, y: clicked.y, z: clicked.z },
        { x: clicked.x + 1, y: clicked.y, z: clicked.z },
        { x: clicked.x, y: clicked.y - 1, z: clicked.z },
        { x: clicked.x, y: clicked.y + 1, z: clicked.z },
        { x: clicked.x, y: clicked.y, z: clicked.z - 1 },
        { x: clicked.x, y: clicked.y, z: clicked.z + 1 }
      ]
  return neighbors.some(pos => cellPassable(read, pos, clicked, eye, point, options))
}

function interactionSightFailure (read, eye, point, clicked, options = {}) {
  const distance = Math.hypot(point.x - eye.x, point.y - eye.y, point.z - eye.z)
  if (!Number.isFinite(distance) || distance > 4.5) return { code: 'OUT_OF_REACH', message: '操作対象が手の届く範囲外です。' }
  const blocked = { code: 'SIGHT_BLOCKED', message: '操作対象への視線が遮られているか、未取得です。' }
  const d = [point.x - eye.x, point.y - eye.y, point.z - eye.z]
  const start = [eye.x, eye.y, eye.z]
  // Traverse every voxel the continuous segment crosses (3D DDA) instead of fixed-step sampling,
  // so diagonal rays cannot skip over blocking cells or squeeze through sealed block edges/vertices.
  const cur = start.map((v, i) => d[i] < 0 && Math.abs(v - Math.floor(v)) < SIGHT_EPS ? Math.floor(v) - 1 : Math.floor(v))
  const posOf = c => ({ x: c[0], y: c[1], z: c[2] })
  if (!cellPassable(read, posOf(cur), clicked, eye, point, options)) return blocked
  if (distance < SIGHT_EPS) return null
  const step = d.map(v => v > 0 ? 1 : v < 0 ? -1 : 0)
  const tNext = d.map((v, i) => v === 0 ? Infinity : ((v > 0 ? cur[i] + 1 : cur[i]) - start[i]) / v)
  const canStepAxis = (base, axis) => {
    const next = [...base]
    next[axis] += step[axis]
    return cellPassable(read, posOf(next), clicked, eye, point, options)
  }
  const canCrossCorner = (base, axes) => {
    if (axes.length === 2) return canStepAxis(base, axes[0]) || canStepAxis(base, axes[1])
    for (const a of axes) {
      if (!canStepAxis(base, a)) continue
      const mid = [...base]
      mid[a] += step[a]
      for (const b of axes) if (b !== a && canStepAxis(mid, b)) return true
    }
    return false
  }
  for (let iter = 0; iter < 64; iter++) {
    const tMin = Math.min(tNext[0], tNext[1], tNext[2])
    if (tMin >= 1 - SIGHT_EPS) return null
    const axes = []
    for (let i = 0; i < 3; i++) if (tNext[i] <= tMin + SIGHT_EPS) axes.push(i)
    if (axes.length > 1 && !canCrossCorner(cur, axes)) return blocked
    for (const i of axes) {
      cur[i] += step[i]
      tNext[i] = ((step[i] > 0 ? cur[i] + 1 : cur[i]) - start[i]) / d[i]
    }
    const pos = posOf(cur)
    if (cellPassable(read, pos, clicked, eye, point, options)) continue
    // Allow a tiny (<=0.05m) graze of a known adjacent corner block immediately before
    // entering an exposed clicked face (matches reachable side-bay placements), while still
    // blocking sealed cells and mid-ray corner leaks.
    const block = read(pos)
    if (block?.known !== true || !clicked) return blocked
    const tLeave = Math.min(tNext[0], tNext[1], tNext[2], 1)
    if ((tLeave - tMin) * distance > CLICKED_GRAZE_MAX) return blocked
    const nextCell = [...cur]
    for (let i = 0; i < 3; i++) if (tNext[i] <= tLeave + SIGHT_EPS) nextCell[i] += step[i]
    if (!sameCell(posOf(nextCell), clicked) || !clickedFaceExposed(read, clicked, eye, point, options)) return blocked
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
