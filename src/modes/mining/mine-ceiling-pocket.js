'use strict'

const { at, solid } = require('./mine-common')
const { inspectDig } = require('./mine-excavate')
const { veinCell, isMineNaturalBlock, pocketOf } = require('./mine-vein-geometry')

const ceilingOrder = (ctx, resource) => !!ctx.shared?.expeditionStarterOnly && ['diamond', 'raw_iron', 'raw_gold'].includes(resource)

// Shared by scheduling and extraction. A stand in a single adjoining
// wall column can expose an ore immediately overhead. Never tunnel
// through a second column of ordinary rock to reach one.
function ceilingPocket (ctx, branch, layer, anchor, frontier, ore) {
  const read = p => at(ctx, p)
  const pocket = pocketOf(branch.plan, { layer: layer.id, anchor, position: { ...ore, y: layer.y },
    frontier, read, overOre: true, progress: branch.vein?.cut ? branch.progress : null })
  if (!pocket || !veinCell(branch.plan, ore, read(ore)) || inspectDig(ctx, ore, branch, 'vein').clear !== false) return null
  const floor = read(pocket.floor)
  if (!solid(floor) || !isMineNaturalBlock(floor) ||
      !pocket.cells.every(p => typeof inspectDig(ctx, p, branch, 'vein').clear === 'boolean')) return null
  return pocket
}

module.exports = { ceilingPocket, ceilingOrder }
