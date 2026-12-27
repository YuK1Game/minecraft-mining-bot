'use strict'

const { homeFurnaces } = require('./house-furnace-work')

function previous (ctx, p) {
  return ctx.memory?.early?.furnaceWork?.ovens?.find(o => o.at?.x === p.x && o.at?.y === p.y && o.at?.z === p.z)
}

function idleOven (ctx, p) {
  const prior = previous(ctx, p)
  if (prior?.intent || prior?.minimum?.count > 0 || prior?.observed?.slots?.[0]?.count > 0 || prior?.observed?.slots?.[2]?.count > 0) return false
  const b = ctx.getBlock(p.x, p.y, p.z)
  return b?.known === true && b.name === 'minecraft:furnace'
}

// A saved charge is only a reason to open this oven once. The live
// three-slot check belongs to house-smelt, as does the food receipt.
function queuedOven (ctx) {
  if (!ctx.shared?.expeditionStarterOnly || !ctx.memory?.early?.furnaceWork?.ovens?.length) return null
  for (const at of homeFurnaces(ctx)) {
    const prior = previous(ctx, at), charge = prior?.observed?.slots?.[1]
    if (!charge?.count || charge.known === false || !/^minecraft:(?:coal|charcoal)$/.test(charge.name) || !idleOven(ctx, at)) continue
    const id = [at.x, at.y, at.z].join()
    const key = [prior.seenRound, prior.observed.generation, charge.name, charge.stackId, charge.count].join('/')
    const tried = ctx.shared.ovenChargeChecks ??= {}
    if (tried[id] !== key) return { at, mark: () => { tried[id] = key } }
  }
  return null
}

module.exports = { idleOven, queuedOven }
