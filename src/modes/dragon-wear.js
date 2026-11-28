'use strict'

// Armour in the bag is worn: a piece for an empty armour slot is put on before other work.
//
// Only the Nether step put armour on (equipBest in dragon-early.js). The Bot carried two leather helmets unworn and
// walked into a crowd of two skeletons, zombies and a creeper in a forest 130 m from the mine with no armour at all,
// and died there (live 2026-11-29 04:34-04:36 JST, health 19.3 -> 0 in two minutes).
// A piece for a slot that is empty is enough to act; a better piece for a worn slot waits for the Nether step's own
// choice (gold boots there). At most once every AGAIN_MS, so an equip the server does not confirm is not repeated
// every tick.
const AGAIN_MS = 60000
const SLOT = /_(helmet|chestplate|leggings|boots)$/
const KIND = { helmet: 0, chestplate: 1, leggings: 2, boots: 3 }

async function wearCarried (ctx, { now = Date.now } = {}) {
  const shared = ctx.shared
  if (now() - (shared.dragonWearAt ?? 0) < AGAIN_MS || typeof ctx.operations?.armor?.equipBest !== 'function') return null
  const inventory = ctx.runtime.inventory?.(), worn = ctx.runtime.armor?.()
  if (inventory?.known !== true || inventory.uncertain || worn?.known !== true) return null
  const filled = new Set((worn.worn ?? []).map((piece, index) => piece?.name ? (SLOT.exec(piece.name)?.[1] ?? index) : null).filter(value => value != null))
  const wearable = (inventory.items ?? []).find(item => item?.count > 0 && SLOT.test(item.name ?? '') && !filled.has(SLOT.exec(item.name)[1]) && !filled.has(KIND[SLOT.exec(item.name)[1]]))
  if (!wearable) return null
  shared.dragonWearAt = now()
  ctx.log?.(`プレイヤーモード: 持っている防具（${wearable.name.replace('minecraft:', '')}）を装着します`)
  try { await ctx.operations.armor.equipBest() } catch (error) { ctx.log?.(`プレイヤーモード: 防具を装着できません（${String(error?.message ?? error).slice(0, 80)}）`) }
  return null
}

module.exports = { wearCarried, AGAIN_MS }
