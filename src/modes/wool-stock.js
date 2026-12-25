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

module.exports = { woolColour, pickUpWool, COLOURS }
