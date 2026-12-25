'use strict'

// Which colour of wool a recorded chest can give for a bed.
//
// The supplies ask 'wool' by its kind (a bed takes three of one colour, house-needs.js bestWool), but a chest holds
// white_wool, brown_wool... and the chest reader compares the whole name, so no chest ever held 'wool'. With
// white 7, brown 9, black 2, gray 1 in the home's large chest (15333, 79, 11513) the Bot looked for sheep it could not
// walk to for seven minutes and more (live 2026-12-11 18:17:53-18:25 JST, 「bed 0/1 ← wool 0/3」, stronghold#33).
// So the colour is chosen here: the one the bag and one chest together make `target` of, most carried first.
const { storedItems } = require('./dragon-stored-items')

const COLOURS = ['white', 'light_gray', 'gray', 'black', 'brown', 'red', 'orange', 'yellow', 'lime', 'green', 'cyan', 'light_blue', 'blue', 'purple', 'magenta', 'pink']

function carried (items, name) {
  return (items ?? []).reduce((n, item) => n + (item?.count > 0 && String(item.name ?? '').replace(/^minecraft:/, '') === name ? item.count : 0), 0)
}

// → 'white_wool' (or another colour), or null when no one chest and the bag make target of one colour.
function woolColour (shared, feet, target, items) {
  if (!feet || !(target > 0)) return null
  let best = null
  for (const colour of COLOURS) {
    const name = `${colour}_wool`, have = carried(items, name)
    if (have >= target) return name
    // One chest's count, not the sum: the two halves of a large chest are both recorded with the same slots.
    const stored = storedItems(shared, name, feet, target - have, { maxHomeDistance: Infinity, minCount: 1, allowSingle: true })
      .reduce((most, entry) => Math.max(most, entry.count), 0)
    if (have + stored < target) continue
    if (!best || have > best.have || have === best.have && stored > best.stored) best = { name, have, stored }
  }
  return best?.name ?? null
}

// A hunt can end within sword reach but outside pickup reach. Walk to
// matching drops first. The existing pickup check needs a per-colour gain.
async function pickUpWool (ctx, actors) {
  const items = ctx.runtime.inventory()?.items
  const names = new Set(actors.filter(a => a.kind === 'item' && a.alive === true && a.positionKnown === true).map(a => a.name))
  const candidates = COLOURS.map(c => c + '_wool').filter(name => names.has('minecraft:' + name))
  for (const name of candidates.sort((a, b) => carried(items, b) - carried(items, a))) {
    if (await require('./supply-drops').pickUpSupply(ctx, name)) return true
    if (ctx.cancelled() || ctx.shared.inventoryUncertain || ctx.runtime.combatOwns?.()) return true
  }
  return false
}

// One white fleece short. Re-read the recipe at each step: Bedrock
// can offer bone meal directly or a separate white dye craft.
async function lastWhite (ctx, items, actors) {
  const now = ctx.now ?? Date.now
  if (carried(items, 'white_wool') !== 2 || !ctx.operations.crafting?.preview || !ctx.house?.craft ||
      now() < (ctx.shared.woolCraftRetry ?? 0)) return null
  const mixed = items.some(i => i.count > 0 && /_wool$/.test(i.name) && i.name !== 'minecraft:white_wool')
  if (mixed && !['white_dye', 'bone_meal', 'bone'].some(n => carried(items, n)) && carried(items, 'string') < 4) {
    for (const name of ['bone', 'string']) {
      if (name === 'string' && carried(items, name) < 3) continue
      if (actors.some(a => a.name === 'minecraft:' + name) && await require('./supply-drops').pickUpSupply(ctx, name, 10)) {
        return { phase: 'working', reason: '白い羊毛に使える材料を回収しました。' }
      }
    }
  }
  for (const name of ['white_wool', 'white_dye', 'bone_meal']) {
    if (ctx.cancelled() || ctx.shared.inventoryUncertain) return null
    if (name !== 'white_wool' && (!mixed || carried(items, 'white_dye'))) continue
    if (name === 'bone_meal' && carried(items, 'bone_meal')) continue
    const output = 'minecraft:' + name, plan = ctx.operations.crafting.preview(output, { times: 1 })
    if (!plan?.ready || plan.needsCraftingTable || plan.output?.name !== output || !(plan.output.count > 0) ||
        !plan.materials?.length || plan.materials.some(m => !/^minecraft:(?:string|bone|bone_meal|white_dye|lily_of_the_valley|[a-z_]+_wool)$/.test(m.name) || m.name === output)) continue
    const before = carried(items, name)
    const made = await ctx.house.craft(output, 1)
    const after = ctx.runtime.inventory()
    if (!made || ctx.cancelled() || !after?.known || after.uncertain || ctx.shared.inventoryUncertain ||
      carried(after.items, name) < before + plan.output.count) {
      ctx.shared.woolCraftRetry = now() + 30000
      return null
    }
    return { phase: 'working', reason: `ベッド用に ${name} を作り、持ち物で確認しました。` }
  }
  return null
}

// Before a bed exists, an adult sheep passed while building is a source
// of both wool and food. Never turn this detour into a search expedition.
async function starterWool (ctx) {
  const wg = ctx.memory?.early?.waterguard
  if (!ctx.shared.expeditionStarterOnly || !wg?.origin || wg.stage !== 'B1' || !wg.starter || wg.starter.ready ||
    wg.pending || wg.pendingUnit || ctx.shared.inventoryUncertain || ctx.cancelled()) return null
  const period = require('../travel/night-stop').dayPhase(ctx.runtime.travel?.()?.travelClock?.())
  const inv = ctx.runtime.inventory(), feet = ctx.getFeet()
  if (!period.known || period.dayTime > 9500 || !feet || !inv?.known || inv.uncertain ||
    require('./house/house-needs').bestWool(inv.items) >= 3 || inv.items.some(i => /(?:_|:)bed$/.test(i.name) && i.count > 0)) return null
  if (wg.origin.constructionStage === 'starter') {
    const bed = require('./house/house-spawn').bedOf(wg.origin)
    if (!bed || /bed$/.test(ctx.getBlock(bed.x, bed.y, bed.z)?.name)) return null
  }
  const actors = ctx.operations.perception?.entities?.() ?? []
  const craft = await lastWhite(ctx, inv.items, actors)
  if (craft || ctx.cancelled() || ctx.shared.inventoryUncertain) return craft
  if (await pickUpWool(ctx, actors)) return { phase: 'working', reason: 'ベッド用の羊毛の回収を確認します。' }
  const tired = require('./supply-mob-rest').mobRest(ctx.shared, { now: ctx.now })
  const range = require('./house/house-needs').bestWool(inv.items) === 2 ? 32 : 24
  const sheep = actors.find(a => a.entityType === 'minecraft:sheep' && a.alive === true && !a.baby && !a.isBaby &&
    a.position && !tired.resting(a.runtimeId) && Math.hypot(a.position.x - feet.x, a.position.z - feet.z) <= range &&
    Math.abs(a.position.y - feet.y) <= 5 && Math.hypot(a.position.x - wg.origin.x - 8, a.position.z - wg.origin.z - 9) <= 40)
  if (!sheep || ctx.cancelled()) return null
  await require('./dragon-supply-gather').collect(ctx, 'wool', { localOnly: true, actorId: sheep.runtimeId })
  return { phase: 'working', reason: '近くの羊からベッド用の羊毛と食料を集めます。' }
}

module.exports = { woolColour, pickUpWool, starterWool, COLOURS }
