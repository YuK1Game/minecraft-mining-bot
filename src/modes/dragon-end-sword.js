'use strict'

// A landing can consume the rest of the travelling sword in one fight.
// Use carried materials only, at the outpost or on quiet island ground.
const { createStoragePorts } = require('./player-storage-ports')
const { observedScope } = require('../movement/server-position-verifier')
const { count } = require('./dragon-supply-kit')
const { distance } = require('./dragon-stronghold-navigation')
const tries = new WeakMap()

async function spareSword (ctx) {
  const { runtime, shared, cancelled, getFeet, getBlock } = ctx
  const scope = observedScope(runtime.mineState?.())
  if (!scope || !shared || !ctx.supplies?.station || !ctx.operations?.crafting?.craft || !getFeet()) return null
  const inventory = () => {
    const bag = runtime.inventory()
    return bag?.known && !bag.uncertain && !shared.inventoryUncertain && Array.isArray(bag.items) ? bag : null
  }
  const ready = () => {
    const bag = inventory(), feet = getFeet()
    if (!feet || !bag || cancelled() || runtime.combatOwns?.() || scope !== observedScope(runtime.mineState()) ||
        !(runtime.raw().health > 12) || Math.abs(feet.y - Math.round(feet.y)) > 0.02) return false
    if (runtime.raw().dimension === 'end') {
      if (Math.hypot(feet.x, feet.z) < 18 || !/^minecraft:(?:obsidian|end_stone|cobblestone)$/.test(getBlock(Math.floor(feet.x), Math.round(feet.y) - 1, Math.floor(feet.z))?.name)) return false
    } else if (runtime.raw().dimension !== 'overworld' || !ctx.memory?.stronghold?.bed ||
               distance(ctx.memory.stronghold.bed, feet) > 12) return false
    const actors = runtime.host?.()?.entities?.snapshot({ kind: 'all' })
    return count('stick', bag.items) >= 1 && count('cobblestone', bag.items) >= 34 &&
      Array.isArray(actors) && !actors.some(a => a.alive !== false && (a.hostile || a.kind === 'player' ||
        /^minecraft:(?:area_effect_cloud|dragon_fireball|ender_dragon)$/.test(a.entityType)) &&
        (!a.position || a.positionKnown === false || distance(a.position, feet) < 18))
  }
  const items = inventory()?.items
  if (!items || !count('stick', items) || !count('crafting_table', items) || !ready()) return null
  const wear = items.filter(i => /_sword$/.test(i.name) && i.count > 0)
    .reduce((n, i) => n + (i.durabilityRemaining ?? Infinity), 0)
  if (wear > 32) return null
  const last = tries.get(shared)
  if (last?.scope === scope && last.count >= 2) return null
  tries.set(shared, { scope, count: last?.scope === scope ? last.count + 1 : 1 })
  const before = count('stone_sword', items), sticks = count('stick', items)
  const table = await ctx.supplies.station('crafting_table')
  if (!table || !ready()) return null
  const bench = createStoragePorts({ ...ctx, getInventory: inventory, disposed: cancelled })
  const made = await bench.craftAtTable(table, 'minecraft:stone_sword', 1, ready)
  const now = inventory()
  if (cancelled() || !now || scope !== observedScope(runtime.mineState())) return null
  if (made && count('stone_sword', now.items) > before && count('stick', now.items) < sticks) {
    return { phase: 'working', reason: 'ドラゴン戦の予備の石の剣を作り、持ち物で確認しました。' }
  }
  return null
}

module.exports = { spareSword }
