'use strict'

const { createStoragePorts } = require('../player-storage-ports')
const { waterguardKeep } = require('../house/waterguard-carry')
const { occupied } = require('../mining/mine-carry')
const { air, cell, dir, flat, distance } = require('../dragon-stronghold-navigation')
const { placementSupportOk } = require('../../quarry/storage/storage-site-terrain')
const { count } = require('../dragon-supply-kit')
const { observedScope } = require('../../movement/server-position-verifier')
const { observedDryStand } = require('../../movement/water-ledges')

// A stair cut can use three blocks per level. Before the descent keep
// the last iron pick for work that needs it and use stone for plain rock.
// This optional craft uses only parts on hand and cannot start a supply trip.
const attempts = new WeakMap()
const PICK = 'minecraft:stone_pickaxe'
const STICK = 'minecraft:stick'

async function descentPick (ctx, s, inventory) {
  const here = ctx.getFeet?.()
  const deep = s?.portal && here && here.y - s.portal.y > 80 && flat(here, s.portal) <= 32
  const anchor = deep ? s.portal : s?.destination
  if (!s?.departed || !s.kitReady || !deep && (!s.triangulated || s.portal || s.surface) || !anchor ||
      !here || !Number.isFinite(flat(here, anchor)) || ctx.shared?.dragonSurfaceTrip !== true ||
      ctx.shared.mineFetch || !ctx.supplies?.station || !ctx.operations?.crafting?.craft) return null
  const scope = observedScope(ctx.runtime.mineState?.())
  const safe = () => {
    if (!scope || ctx.cancelled() || ctx.shared.inventoryUncertain || ctx.runtime.combatOwns?.() ||
        observedScope(ctx.runtime.mineState?.()) !== scope) return false
    const raw = ctx.runtime.raw(), feet = ctx.getFeet(), actors = ctx.runtime.hostiles?.()
    return raw.dimension === 'overworld' && raw.health >= 14 && ctx.operations.food?.snapshot?.()?.hunger >= 18 &&
      feet && observedDryStand(ctx.getBlock, feet) && Array.isArray(actors) &&
      actors.every(a => a.alive === false || a.positionKnown !== false && a.position && distance(feet, a.position) > 12)
  }
  const slots = occupied(inventory)
  if (!safe() || !slots) return null
  const rows = inventory.items
  const picks = rows.filter(i => i?.count > 0 && /:(stone|iron|diamond|netherite)_pickaxe$/.test(i.name))
  const stoneBefore = count('stone_pickaxe', rows)
  const iron = picks.find(i => i.name === 'minecraft:iron_pickaxe')
  if (!iron || picks.length !== 1 + stoneBefore || stoneBefore >= (deep ? 2 : 1) ||
      iron.durabilityRemaining > 144 || !count('crafting_table', rows)) return null
  // Packed ice on the way can consume the only pick well before the
  // stair cut. Only use a stop with a workbench site already beside us.
  const enRoute = flat(here, anchor) > 80
  if (enRoute) {
    if (picks[0].durabilityKnown !== true || !(picks[0].durabilityRemaining <= 80)) return null
    const { x, y, z } = cell(here)
    if (!dir.some(([dx, dz]) => placementSupportOk(ctx.getBlock(x + dx, y - 1, z + dz)) &&
        air(ctx.getBlock(x + dx, y, z + dz)) && air(ctx.getBlock(x + dx, y + 1, z + dz)))) return null
  }
  const keep = waterguardKeep(ctx.memory?.early?.waterguard)
  const stone = Math.max(64, keep.cobblestone ?? 0)
  const needSticks = count('stick', rows) < 2 + (keep.stick ?? 0)
  if (count('cobblestone', rows) < stone + 3) return null
  if (needSticks && (count('planks', rows) < 2 || keep.planks || rows.some(i => /_planks$/.test(i.name) && keep[i.name.slice(10)]))) return null
  if (slots >= 36 && !(needSticks && count('stick', rows) && count('planks', rows) === 2)) return null
  const key = [scope, anchor.x, anchor.z, enRoute, needSticks, stoneBefore].join(':')
  const last = attempts.get(ctx.shared)
  const tried = last?.key === key ? last.tried : 0
  if (tried >= 2) return null
  attempts.set(ctx.shared, { key, tried: tried + 1 })

  const getInventory = () => {
    const seen = ctx.runtime.inventory()
    return !ctx.shared.inventoryUncertain && occupied(seen) != null ? seen : null
  }
  const bench = createStoragePorts({ ...ctx, getInventory, disposed: ctx.cancelled })
  const changed = () => ctx.cancelled() || observedScope(ctx.runtime.mineState?.()) !== scope || !getInventory()
  const recheck = '要塞へ下りる前に現在位置と持ち物を再確認します。'
  if (needSticks) {
    const made = await bench.craftSmall(STICK, 1)
    if (changed()) return recheck
    if (!made) return null
    return '要塞の階段を掘る石のツルハシ用に棒を作りました。'
  }
  const table = await ctx.supplies.station('crafting_table')
  if (changed()) return recheck
  const ready = () => {
    const bag = getInventory()
    return !!bag && safe() && count('stone_pickaxe', bag.items) === stoneBefore && count('cobblestone', bag.items) >= stone + 3 &&
      count('stick', bag.items) >= 2 + (keep.stick ?? 0)
  }
  if (!table || !ready()) return null
  const made = await bench.craftAtTable(table, PICK, 1, ready)
  if (changed()) return recheck
  if (made && count('stone_pickaxe', getInventory()?.items ?? []) > stoneBefore) {
    return '要塞の階段用に石のツルハシを1本作り、持ち物で確認しました。'
  }
  return null
}

module.exports = { descentPick }
