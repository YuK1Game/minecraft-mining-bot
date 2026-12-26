'use strict'

// Food from what the recorded chests hold, before the hunt, the rod and the farm.
//
// Owner rule, 2026-12-02 01:33 JST: 「必要なアイテムは基本的に作る前に全チェストにあるかどうかをまずチェックして、
// あればそこから使ってください」. Every other thing followed it (dragon-stored-items.js); food did not. The bag's raw
// meat went into the chests with every full bag (dragon-pack-stash.js, the mine's deposits), and nothing took it back:
// the food step knew only the hunt. With nine raw meat and seven coal in the home's chests the Bot stood at
// 「food 0/6 ← log 0/2」 for twenty minutes at hunger 12, its fishing stand out of reach, a cow missed and the one
// tree near refused (live 2026-12-09 10:15-10:35 JST), and it was the same each time the six cooked pieces of a
// food trip were eaten: 64 minutes of seven hours went to 「食料を先に用意します」 that morning.
//
// One step of it: cooked food from a chest first, then raw meat for the house's furnace (the food step cooks what
// the bag holds once the Bot is at home, dragon-early-food.js). The chests, their rests and the walk home are the
// stored items' own; a chest that gave nothing rests there and the hunt goes on as before.
const { nextStored, takeStored } = require('./dragon-stored-items')
const SNACKS = ['golden_carrot', 'pumpkin_pie', 'apple', 'carrot', 'melon_slice', 'sweet_berries', 'cookie', 'beetroot', 'potato', 'dried_kelp']

// The chest that would be taken from now, for `name`, wherever the Bot stands in the overworld.
function stocked (ctx, name, missing, have) {
  const feet = ctx.getFeet?.()
  if (!feet || !(missing > 0)) return null
  const reserved = require('./dragon-reserve-seen').foodFloor(ctx, name, have)
  return nextStored(ctx.shared, name, feet, missing, { inMine: false, have, now: (ctx.now ?? Date.now)(), maxHomeDistance: Infinity, minCount: 1, allowSingle: true, reserved })
}

// held(name): the bag's count of `food` / `raw_food`. leaveMine(): the mine's own way out for a supply of the surface
// (a result while it goes on, null once outside). Answers a result of the supplies while a chest is walked to or
// taken from, null when no chest has food (the food step then hunts as before).
async function takeFoodStock (ctx, target, { held, bank, takeAny = null, pending, inMine = false, leaveMine = null, approachHome = null, nearOnly = false } = {}) {
  if (ctx.runtime?.raw?.()?.dimension !== 'overworld' || ctx.cancelled?.()) return null
  const cooked = held('food'), raw = held('raw_food')
  const lacking = target - cooked - raw
  if (!(lacking > 0)) return null
  const hasCooked = stocked(ctx, 'food', lacking, cooked), hasRaw = hasCooked ? null : stocked(ctx, 'raw_food', lacking, raw)
  // Eaten as they are, with no cooked or raw meat stored: apples, carrots and the like (not counted as the kit's
  // food). Live 2026-12-11 19:14-19:18 JST the Bot stood at health 5.18 with nothing in the bag and walked out for a
  // log while the home's chests held five apples and a carrot.
  const snack = !hasCooked && !hasRaw ? SNACKS.find(name => stocked(ctx, name, 1, held(name))) : null
  if (snack) {
    if (inMine && typeof leaveMine === 'function') {
      const leaving = await leaveMine()
      if (leaving || ctx.cancelled?.()) return leaving ?? null
    }
    const entry = stocked(ctx, snack, 1, held(snack))
    return takeStored(ctx, snack, held(snack) + Math.max(1, Math.min(lacking, entry?.count ?? 1)), { held, bank, takeAny, pending, inMine: false, approachHome, allowFarHome: true, allowSingle: true, nearOnly })
  }
  if (!hasCooked && !hasRaw) return null
  if (inMine && typeof leaveMine === 'function') {
    const leaving = await leaveMine()
    if (leaving || ctx.cancelled?.()) return leaving ?? null
  }
  const options = { held, bank, takeAny, pending, inMine: false, approachHome, allowFarHome: true, allowSingle: true, nearOnly }
  if (hasCooked) return takeStored(ctx, 'food', cooked + lacking, options)
  return takeStored(ctx, 'raw_food', raw + lacking, options)
}

// Coal in a recorded chest the supplies would take from now: the cook's fuel before a tree is looked for.
// One visit brings the coal of a whole kit's food (FUEL_TRIP pieces, eight items each), where the chest holds it:
// asked one at a time, each eight fish were a walk of their own into the house, three in twenty minutes with twelve
// coal lying there (live 2026-12-10 00:00:35, 00:01:15 and 00:18:58 JST, 「food 10/32 ← coal 0/1」, each by a
// dig-and-stack way up to the chest at (15335, 80, 11513)).
const FUEL_TRIP = 4
function stockedFuel (ctx, { inMine = false } = {}) {
  const feet = ctx?.getFeet?.()
  if (!feet || !ctx.shared?.playerChestMemory || ctx.runtime?.raw?.()?.dimension !== 'overworld') return null
  const entry = nextStored(ctx.shared, 'coal', feet, 1, { inMine, have: 0, now: (ctx.now ?? Date.now)(), maxHomeDistance: Infinity, minCount: 1, allowSingle: true })
  return entry ? { name: 'coal', count: Math.max(1, Math.min(FUEL_TRIP, entry.count)) } : null
}

module.exports = { takeFoodStock, stockedFuel, FUEL_TRIP, SNACKS }
