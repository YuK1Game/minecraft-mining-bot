'use strict'

const model = require('./waterguard-blueprint')
const starter = require('./waterguard-starter-blueprint')
const { accessLayout, entryFloorCells, doorState } = require('./waterguard-access')
const { low } = require('../low-block')
const key = p => `${p.x},${p.y},${p.z}`
const read = (getBlock, p) => getBlock(p.x, p.y, p.z)
const air = block => block?.known === true && /^minecraft:(?:air|cave_air|void_air)$/.test(block.name ?? '') && Array.isArray(block.extra) && !block.extra.length

// During expansion the public home still names the starter until its final
// adoption is durable. Routing may use the final entrance earlier, once the
// former wooden doorway is received gone and the real final passage works.
// This view never changes the saved home, its facilities or ownership.
function routingOrigin (ctx, origin = ctx.shared?.playerHouse?.origin) {
  if (!starter.isStarter(origin) || typeof ctx.getBlock !== 'function') return origin
  const progress = ctx.memory?.early?.waterguard ?? ctx.shared?.playerWaterguard
  if (!progress?.starter?.upgrade?.started || !progress.origin || !['x', 'y', 'z', 'rotation'].every(axis => (progress.origin[axis] ?? 0) === (origin[axis] ?? 0))) return origin
  const oldDoor = starter.plan(origin).placements.find(step => step.expectedCells[0]?.shape === 'door')
  if (!oldDoor.cells.every(p => air(read(ctx.getBlock, p)))) return origin
  const final = { ...origin }; delete final.constructionStage
  const layout = accessLayout(final), doors = [layout.outer, layout.inner], passage = new Set()
  for (const door of doors) {
    const state = doorState(ctx.getBlock, door.step)
    if (state === 'unknown' || state !== 'absent' && !door.buttons.every(button => model.standing(button, ctx.getBlock))) return origin
    for (const p of door.step.cells) passage.add(key(p))
    for (const button of door.buttons.filter(button => model.standing(button, ctx.getBlock))) for (const p of button.cells) passage.add(key(p))
  }
  for (const p of entryFloorCells(final)) {
    const floor = read(ctx.getBlock, p)
    if (floor?.known !== true || floor.boundingBox !== 'block' || low(floor) || !Array.isArray(floor.extra)) return origin
    for (const dy of [1, 2]) {
      const body = { ...p, y: p.y + dy }
      if (!passage.has(key(body)) && !air(read(ctx.getBlock, body))) return origin
    }
  }
  return final
}

function routingHouse (ctx, house = ctx.shared?.playerHouse) {
  if (!house?.origin) return house
  const origin = routingOrigin(ctx, house.origin)
  return origin === house.origin ? house : { ...house, origin }
}

// The server sometimes sends a fresh publishing centre at the house
// without a new movement correction. Switch to the local door planner
// only. This is neither an exact arrival nor an entry/interaction receipt.
function localApproach (ctx, target) {
  const feet = ctx.getFeet?.(), state = ctx.runtime?.raw?.(), pub = state?.chunkPublisher
  if (!feet || !pub?.center || state.dimension !== 'overworld' || pub.dimension !== state.dimension || !ctx.getBlock) return false
  if (![feet, pub.center].every(p => Math.hypot(p.x - target.x, p.z - target.z) <= 14 && Math.abs(p.y - target.y) <= 4)) return false
  return require('./waterguard-placement-plan').standable(ctx.getBlock, feet)
}

module.exports = { routingOrigin, routingHouse, localApproach }
