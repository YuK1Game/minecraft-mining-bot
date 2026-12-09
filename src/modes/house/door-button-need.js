'use strict'

// A plank for the door that lost its button, before the other work.
//
// The fixer (door-button-fix.js) puts a button back from a button or a plank the Bot carries, and remembers for ten
// minutes that it had neither. The station step asks for a plank first then, but only on its own way to the house's
// furnace. Every other way in still walked to the door: live 2026-12-09 15:45-15:48 JST a creeper took the button
// at (15342, 80, 11518) again, the food step went for coal in the chest (15334, 79, 11513) and the plank step for the
// two planks in the chest (15335, 80, 11513), both behind that door, and the Bot stood outside it with five cooked
// fish and one raw: 792 times 「付け直すボタンも板材もありません」 in three minutes.
// While the door waits for a plank and the Bot carries neither plank nor button, the expedition's step is the plank
// (runtime), and no chest inside the house is counted as a source of anything (dragon-stored-items.js): the plank
// comes from a log or a chest outside. A Bot that is inside the house is not kept from its chests.
const { buttonWantsPlank } = require('./door-button-fix')
const { waterguardInside } = require('./waterguard-access')

const MAKES_BUTTON = /^minecraft:(?:[a-z_]*button|[a-z_]+_planks)$/

const inside = (ctx, at) => { const origin = ctx.shared?.playerHouse?.origin; try { return !!origin && !!at && waterguardInside(origin, at) } catch { return false } }

function buttonPlankNeeded (ctx) {
  if (!buttonWantsPlank((ctx?.now ?? Date.now)())) return false
  const inventory = ctx.runtime?.inventory?.()
  if (inventory?.known !== true || inside(ctx, ctx.getFeet?.())) return false
  return !(inventory.items ?? []).some(item => item?.count > 0 && MAKES_BUTTON.test(item.name ?? ''))
}

// The chests the shut door keeps the Bot from, as a test of a chest's cell; null while no door waits.
function behindShutDoor (ctx) {
  return buttonPlankNeeded(ctx) ? pos => inside(ctx, { x: pos.x + 0.5, y: pos.y, z: pos.z + 0.5 }) : null
}

async function buttonNeed ({ ctx, supplies }) {
  if (!buttonPlankNeeded(ctx)) { if (ctx.shared) delete ctx.shared.buttonNeedSaid; return null }
  if (ctx.shared && ctx.shared.buttonNeedSaid !== true) {
    ctx.shared.buttonNeedSaid = true
    ctx.log?.('プレイヤーモード: 外扉のボタンを作る板材もボタンも持っていないため、ほかの調達より先に板材を用意します（扉の中のチェストは使いません）')
  }
  return supplies.acquire('planks', 1)
}

module.exports = { buttonNeed, buttonPlankNeeded, behindShutDoor }
