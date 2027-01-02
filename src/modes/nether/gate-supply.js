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

// Once the return route is verified, avoid another, wider
// sweep just for an optional bow. A real source still wins. At any hour:
// with the limit for the day only, the sweep given up by day began at dusk
// (live 2027-01-02 09:24:27 and 09:38:19 JST, time 11400 at the first, for
// (220, 13) and (28, 205)), and both trips sat the night out in a pit. This rule
// never applies to the End, where the bow is required.
function stopWidening (ctx, held, stored) {
  const n = ctx.memory?.nether
  if (ctx.memory?.stage !== 'nether' || !n?.roundTrip || !n.sheltered || !n.homeGate ||
      !ctx.shared?.expeditionStarterOnly || !require('../supply-roam').triedHeadings(ctx.memory.early?.supplySearch, 'string')) return false
  const raw = ctx.runtime.raw()
  if (raw?.dimension !== 'overworld' || !require('./probe-kit').defended(ctx.runtime.armor?.())) return false
  const clock = require('../../runtime/world-clock').overworldClock(ctx.shared, raw.dimension)
  if (!require('../../travel/night-stop').dayPhase(clock).known || held('string') > 0 || stored('string') >= 3 || stored('bow') > 0) return false
  const feet = ctx.getFeet?.(), actors = ctx.operations.perception?.entities?.()
  if (!feet || !Array.isArray(actors) || actors.some(a => a.kind === 'item' && /^(?:minecraft:)?(?:bow|string)$/.test(a.name ?? a.item?.name))) return false
  return !mobInView(ctx, 'string') && !inView(ctx, 'string').length &&
    !nextStored(ctx.shared, 'bow', feet, 1) && !nextStored(ctx.shared, 'string', feet, 3)
}

module.exports = { gateSupply, stopWidening }
