'use strict'

const { createMineActions } = require('./mine-actions')
const { createMineLighting } = require('./mine-lighting')
const { createMineStorage } = require('./mine-storage')
const { createMineSupplies } = require('./mine-supplies')
const { createMineTools } = require('./mine-tools')
const { mineSteps, stepCells } = require('./mine-geometry')
const { sameWorld, mineWorldScope } = require('./mine-state')
const { air, fillMaterial, scopeOf } = require('./mine-observed')
const { solid } = require('./mine-common')
const { createVeinFillStand } = require('./mine-vein-fill')

// Created with the ordinary expedition context. memory/supplies/saveMine are
// attached by DragonRuntime before the first method runs, so all operations
// share that run's cancellation and checkpoint fence.
// Where the wall cell behind a rung may be placed from. The sight check (visibleMinePlacement) still decides.
function ladderSupportStand ({ shaft, depth, request, feet, block }) {
  if (!feet) return false
  const x = Math.floor(feet.x), z = Math.floor(feet.z), y = Math.floor(feet.y + 0.01)
  // A finished shaft whose wall is lost part way (the rung fell with it) is mended from the rung the Bot holds on
  // next to it: no stand at the bottom's depth reaches it (live 2026-11-29 14:27 JST, wall and rung at Y65 gone,
  // 「MINE_FINISH_STAND_UNAVAILABLE」 from Y66). Any wall cell from below the feet to just over the head counts: a Bot on
  // the top rung of an unfinished ladder (feet Y74.88, wall missing at Y76) was refused for 20 minutes when only one
  // cell up was allowed (live 2026-12-08 04:52-05:12 JST, (15360,74,11501), 「MINE_FINISH_STAND_UNAVAILABLE」 x35).
  if (x === shaft.ladder.x && z === shaft.ladder.z && /ladder$/.test(block({ x, y, z })?.name ?? '')) {
    const dy = request.position.y - y
    if (dy >= -1 && dy <= 2) return true
  }
  const stands = depth === shaft.topY ? [...shaft.columns, shaft.approach, shaft.topLanding].filter(Boolean) : shaft.columns
  if (Math.abs(feet.y - depth) > 1 && Math.abs(feet.y - request.position.y) > 2) return false
  return stands.some(p => Math.floor(p.x) === x && Math.floor(p.z) === z) &&
    solid(block({ x, y: Math.floor(feet.y - 0.01), z }))
}

function createMinePorts (ctx) {
  const actions = createMineActions(ctx), lighting = createMineLighting(ctx, actions), storage = createMineStorage(ctx, actions)
  const supplies = createMineSupplies(ctx, actions, storage), tools = createMineTools(ctx, actions)
  async function approachLadderSupport (request) {
    const branch = ctx.memory.early.mine.branch, shaft = branch.plan.shaft, depth = branch.shaft.depth
    return lighting.placementStand(request, feet => ladderSupportStand({ shaft, depth, request, feet, block: actions.block }))
  }
  const approachVeinFill = createVeinFillStand(ctx, lighting, actions)
  async function recoverFinishStand () {
    const branch = ctx.memory?.early?.mine?.branch, intent = branch?.intent, task = branch?.segmentTask
    const scope = scopeOf(ctx)
    if (!intent || !scope || branch.pendingAction || intent.liveScope !== scope ||
      !sameWorld(branch.plan?.scope, mineWorldScope(ctx.runtime.mineState?.() ?? ctx.runtime.raw()))) return false
    if (intent.kind === 'fill' && intent.purpose === 'ladder_support') {
      const target = intent.target, support = branch.plan.shaft?.ladder?.support, depth = branch.shaft?.depth
      const name = fillMaterial(actions.inventory())
      if (!target || !support || !Number.isSafeInteger(depth) || target.x !== support.x || target.z !== support.z ||
        ![depth, depth - 1].includes(target.y) || !name || !air(actions.block(target))) return false
      const stand = await approachLadderSupport({ position: target, name, supportPurpose: intent.purpose })
      return stand.reached?.code === 'MINE_POSITION_RECEIVED' && stand.reached.serverConfirmed === true
    }
    if (!task || intent.kind !== 'finish' || intent.step !== task.stepId ||
      branch.progress?.[task.layer]?.cursor !== task.cursor) return false
    const step = mineSteps(branch.plan, { layer: task.layer })[task.cursor]
    return step?.id === task.stepId && await lighting.recoverFloorStand(stepCells(branch.plan, step))
  }
  return { mine: actions.mine, place: actions.place, walk: actions.walk, confirmPosition: actions.confirmPosition, ladderMove: actions.ladderMove, observe: actions.observe,
    reconcilePlacement: actions.reconcilePlacement,
    recoverFinishStand, approachLadderSupport, approachVeinFill, refitKit: supplies.refitKit,
    ensureSupplies: async (plan, options = {}) => {
      const ready = await tools(options)
      return ready.serverConfirmed === true ? supplies.ensure(plan, options) : ready
    }, ensureSegment: (plan, segment) => lighting.finish(plan, segment.clear ? segment : stepCells(plan, segment)),
    storage, lighting, house: actions.house, scope: () => scopeOf(ctx), inventory: actions.inventory }
}

module.exports = { createMinePorts, ladderSupportStand }
