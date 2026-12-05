'use strict'

// Room in a full inventory under the expedition.
//
// While the expedition owns the work, the ordinary jobs for a full inventory
// (player-storage.js, player-discard.js) do not run. Taking rubble out of the
// full reserve chest (dragon-reserve-room.js), mining and hunting fill the 36
// slots, and then nothing more can be picked up or dug: real Realm 2026-11-19
// 03:04-03:09 JST, 36/36 slots (cobblestone 64x9, cobbled deepslate 64x3,
// diorite, granite, andesite, leaf litter, ...), the trip home dug its step and
// was refused 「DIG_START_FAILED: 持ち物が満杯です。」 every ten seconds, no cooked
// food made.
//
// With 35 or more slots taken, the stacks the ordinary discard would throw
// (player-discard.js: stone beyond the cobblestone/dirt reserve, weaker tools,
// saplings ...) are thrown from a spot 3-6 m away, as there. Flint and feathers
// stay: the expedition makes its arrows from them. A throw counts only by the
// server's answer. Nothing to throw, or no spot: one log line a minute and the
// step goes on.
const { throwable, leftovers, discardJunk } = require('./player-discard')
const { matches } = require('./dragon-supply-kit')
const { mergeKeep } = require('./house/waterguard-carry')

const FULL = 35, AGAIN_MS = 60000
const KEPT = /^minecraft:(?:flint|feather)$/

function crowded (inventory) {
  if (inventory?.known !== true || inventory.uncertain) return false
  const taken = new Set((inventory.items ?? []).filter(item => item?.count > 0 && Number.isInteger(item.slot) && item.slot >= 0 && item.slot < 36).map(item => item.slot))
  return taken.size >= FULL
}

// Every one of the 36 slots taken: nothing can be crafted, picked up or dug into the bag.
function packed (inventory) {
  if (inventory?.known !== true || inventory.uncertain) return false
  return new Set((inventory.items ?? []).filter(item => item?.count > 0 && Number.isInteger(item.slot) && item.slot >= 0 && item.slot < 36).map(item => item.slot)).size >= 36
}

// The inventory as the discard may see it: without what the expedition still uses.
function offered (inventory, keep = {}) {
  if (inventory?.known !== true) return inventory
  const rows = inventory.items ?? [], left = mergeKeep(keep), protectedSlots = new Set()
  // Discard sends whole stacks. Protect the entire received stack holding
  // any part of a building batch instead of fabricating a smaller count.
  for (const row of [...rows].filter(row => row?.count > 0 && row.slot >= 0 && row.slot < 36).sort((a, b) => b.count - a.count || a.slot - b.slot)) {
    const keys = Object.keys(left).filter(name => left[name] > 0 && matches(name, row))
    if (!keys.length) continue
    protectedSlots.add(row.slot)
    for (const name of keys) left[name] = Math.max(0, left[name] - row.count)
  }
  return { ...inventory, items: rows.filter(item => !KEPT.test(item?.name ?? '') && !protectedSlots.has(item.slot)) }
}

async function packRoom ({ shared, getInventory, getFeet, drop, walk, why = () => null, cells, keep = {}, log = () => {}, now = Date.now, dig = null, seal = null }) {
  const seen = getInventory()
  if (!crowded(seen)) return null
  if (now() < Number(shared.dragonPackAt ?? 0)) return null
  const view = () => offered(getInventory(), typeof keep === 'function' ? keep() : keep)
  // Nothing the ordinary discard throws: with every slot taken, one stack of leftovers goes (player-discard.js).
  const full = packed(seen)
  const pick = throwable(view()).length ? throwable : full && leftovers(view()).length ? leftovers : null
  if (!pick) { shared.dragonPackAt = now() + AGAIN_MS; log('プレイヤーモード: 持ち物が満杯ですが、捨てられる物がありません'); return null }
  const thrown = await discardJunk({ drop, walk, why, cells, getInventory: view, getFeet, shared, say: text => log(`プレイヤーモード: ${text}`), now, pick, dig, seal })
  if (!thrown) { shared.dragonPackAt = now() + AGAIN_MS; return null }
  return { phase: 'waiting', reason: `持ち物が満杯のため、いらない物を ${thrown} 枠捨てました。` }
}

module.exports = { packRoom, crowded, packed, offered, FULL }
