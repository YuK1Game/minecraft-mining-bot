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
