'use strict'

const { walkableCells, collectable } = require('./player-drops')
const { discarded } = require('./player-discard')
const { cellKey } = require('../movement/plan-cache')
const { cellRest } = require('./supply-cell-rest')
const { count } = require('./dragon-supply-kit')
const { standable } = require('./house/house-steps')
const { placementSupportOk } = require('../quarry/storage/storage-site-terrain')

const distance = (p, at) => Math.hypot(at.x - p.x - 0.5, at.y - p.y, at.z - p.z - 0.5)

async function pickUpSupply (ctx, name, radius = 16, eligible = null) {
  if (!ctx.getFeet || !ctx.hands?.walk || !ctx.operations?.perception?.entities || !ctx.getBlock) return false
  const start = ctx.getFeet(), dimension = ctx.runtime.raw().dimension
  const stop = () => ctx.cancelled() || ctx.shared.inventoryUncertain || ctx.runtime.combatOwns?.()
  const held = () => {
    const inventory = ctx.runtime.inventory()
    return inventory?.known === true && inventory.uncertain !== true ? count(name, inventory.items ?? []) : null
  }
  const before = held()
  if (!start || before === null || stop()) return false
  const rested = cellRest(ctx.shared, dimension + ':' + name + '_pickup', { now: ctx.now, getBlock: ctx.getBlock })
  const itemCell = p => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) })
  const from = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
  const drops = (ctx.operations.perception?.entities?.() ?? []).filter(item => item.kind === 'item' &&
    item.dimension === dimension && item.name === 'minecraft:' + name && item.alive === true &&
    item.positionKnown === true && item.position && from(item.position, start) <= radius &&
    (!eligible || eligible(item)) && !discarded(ctx.shared, item, (ctx.now ?? Date.now)()) && !rested.resting(itemCell(item.position)))
  if (!drops.length) return false
  const cells = walkableCells({ ...start, y: start.y + 1.62 }, ctx.getBlock)
  for (const drop of drops.sort((a, b) => from(a.position, start) - from(b.position, start))) {
    if (!collectable(drop, cells)) continue
    const stands = [...cells.values()].filter(p => {
      if (distance(p, drop.position) > 1.5) return false
      return collectable(drop, new Map([[cellKey(p.x, p.y, p.z), p]]))
    })
    const stand = stands.sort((a, b) => distance(a, drop.position) - distance(b, drop.position) ||
      distance(a, start) - distance(b, start))[0]
    if (!stand || stop()) continue
    const arrived = await ctx.hands.walk({ x: stand.x + 0.5, y: stand.y, z: stand.z + 0.5 })
    if (arrived && !stop() && held() === before) await (ctx.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms))))(400)
    const after = held()
    if (stop() || ctx.runtime.raw().dimension !== dimension || after == null) return false
    if (after > before) return true
    const cell = itemCell(drop.position)
    rested.miss(cell, 0, 0)
    return false
  }
  return false
}

// A server-reported drop is a reason to look nearby, never a pickup receipt.
// Try a cluster only once before the ordinary resource search takes over.
async function seekFlintDrops (ctx, sourceInReach = () => false) {
  if (!ctx.travelTo || !ctx.operations?.perception?.entities || ctx.cancelled() || ctx.shared.inventoryUncertain ||
      ctx.runtime.raw()?.dimension !== 'overworld' || ctx.runtime.combatOwns?.()) return false
  const feet = ctx.getFeet(), clock = ctx.now ?? Date.now
  if (!feet) return false
  const fresh = value => {
    const age = clock() - (typeof value === 'string' ? Date.parse(value) : value)
    return value != null && age >= 0 && age < 4 * 60000
  }
  const seen = () => (ctx.operations.perception.entities() ?? []).filter(i => i.kind === 'item' && i.alive === true &&
    i.dimension === 'overworld' && i.positionKnown === true && i.position && i.count > 0 && i.runtimeId != null &&
    /^minecraft:(?:gravel|flint)$/.test(i.name) && fresh(i.updatedAt) &&
    !discarded(ctx.shared, i, clock()))
  const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
  const drops = seen().filter(i => flat(i.position, feet) > 16 && flat(i.position, feet) <= 64 &&
    Math.abs(i.position.y - feet.y) <= 12)
  if (!drops.length || sourceInReach()) return false
  const rested = cellRest(ctx.shared, 'overworld:gravel_cluster', { now: ctx.now, getBlock: ctx.getBlock })
  const cell = i => ({ x: Math.floor(i.position.x), y: Math.floor(i.position.y), z: Math.floor(i.position.z) })
  const compare = (a, b) => Number(b.name === 'minecraft:flint') - Number(a.name === 'minecraft:flint') ||
    flat(a.position, feet) - flat(b.position, feet)
  for (const item of drops.sort(compare)) {
    const { x, y, z } = cell(item)
    if (rested.resting({ x, y, z }) || !placementSupportOk(ctx.getBlock(x, y - 1, z)) || !standable(ctx.getBlock, x, y, z)) continue
    const group = drops.filter(i => flat(i.position, item.position) <= 5)
    if (item.name !== 'minecraft:flint' && group.reduce((n, i) => n + i.count, 0) < 2) continue
    for (const i of group) rested.miss(cell(i), 0, 0)
    const until = () => {
      const p = ctx.getFeet()
      return !!p && flat(p, item.position) <= 10 || !seen().some(i => i.runtimeId === item.runtimeId)
    }
    ctx.log?.(`プレイヤーモード: 火打石用の落とし物が見える (${x}, ${y}, ${z}) の近くへ移動します。`)
    try { await ctx.travelTo({ destination: { x, z } }, { aborted: ctx.cancelled, until }) } catch {}
    return true
  }
  return false
}

module.exports = { pickUpSupply, seekFlintDrops }
