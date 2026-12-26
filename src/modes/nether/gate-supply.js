'use strict'

const { count, nether } = require('../dragon-supply-kit')
const { framePlan } = require('../dragon-nether-portal')
const { mobInView, inView } = require('../dragon-supply-gather')
const { nextStored } = require('../dragon-stored-items')
const { insideMine } = require('../mining/mine-location')
const { NETHER_FOOD_MIN } = require('./nether-food')

const frameCost = framePlan({ x: 0, y: 0, z: 0 }).filter(step => step.item === 'minecraft:obsidian').length
const meals = Math.ceil(nether.find(([name]) => name === 'food')[1] / 2)

// When a daytime search for spiders has no target, collect the materials
// for the first frame. Construction and ignition remain the gate's job.
function gateSupply (ctx, held, stored) {
  const early = ctx.memory?.early
  if (ctx.memory?.stage !== 'early' || !early?.reserveReady || early.outfitted || !early.reserveAt ||
      ctx.runtime.raw()?.dimension !== 'overworld' || ctx.memory.nether?.homeGate ||
      !held('flint_and_steel') || !held('diamond_pickaxe') || held('obsidian') >= frameCost) return null
  if (early.mine?.pond?.attempt) return ['obsidian', frameCost]
  if (held('food') >= NETHER_FOOD_MIN && held('water_bucket') &&
      (ctx.shared.mineDescent?.since || insideMine(ctx, early.mine?.branch) || require('./gate-excavation').undergroundGate(ctx))) return ['obsidian', frameCost]
  if (held('food') < meals || stored('string') >= 3 || stored('bow') > 0) return null
  const feet = ctx.getFeet?.()
  if (!feet || mobInView(ctx, 'string') || inView(ctx, 'string').length ||
      nextStored(ctx.shared, 'bow', feet, 1) || nextStored(ctx.shared, 'string', feet, 3 - held('string'))) return null
  if (held('water_bucket')) return ['obsidian', frameCost]
  if (held('bucket')) return ['water_bucket', 1]
  const { x, y, z } = early.reserveAt
  const slots = ctx.shared.playerChestMemory?.seen?.get([x, y, z].join(','))
  return slots?.length === 54 && count('bucket', slots) > 1 ? ['bucket', 1] : null
}

module.exports = { gateSupply }
