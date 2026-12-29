'use strict'

const { createBuildWalk } = require('../player-build-walk')
const { flat } = require('../dragon-stronghold-navigation')
const pending = reason => ({ done: false, reason })
const same = (a, b) => a && b && a.x === b.x && a.y === b.y && a.z === b.z
const surveyed = new WeakMap()

function refitting (record) {
  if (record?.stage !== 'stronghold' || !record.stronghold || !Number.isFinite(record.lastDeath?.at)) return false
  if (record.stronghold.refitting === record.lastDeath.at) return true
  // A loss before departure orders replacement armour through recovery
  // before the journey can start its own refit. Use the same furnace and
  // count the tools and bucket already carried on this life.
  const r = record.recovery
  return !record.stronghold.departed && r?.fromStage === 'stronghold' && r.at === record.lastDeath.at &&
    r.rearm === true && r.lootChecked === true && /^(?:iron_\w+|shield|bucket)$/.test(r.gather?.name)
}

function furnaceFor (ctx, candidates, available, resume) {
  const saved = ctx.memory?.stage === 'stronghold' && ctx.memory.stronghold?.ironOven
  if (resume && saved) return saved
  return candidates.find(p => !same(p, saved) && available(p))
}

// A partial collection can precede a restart. If an order remains open
// and its ore has left the bag, check a received worksite furnace before
// digging another batch. A location is only a hint to open its slots.
async function worksiteOven (ctx, branch) {
  const site = branch?.plan?.shaft?.approach, order = branch?.request
  if (!site || order?.resource !== 'raw_iron' || order.delivered || order.requester !== 'stronghold' ||
      !ctx.shared || ctx.cancelled() || !ctx.getFeet() || flat(site, ctx.getFeet()) > 96) return null
  const key = [ctx.runtime.raw()?.connectionId, branch.plan.id, order.targetHeld, flat(site, ctx.getFeet()) <= 48].join(':')
  if (surveyed.get(ctx.shared) === key) return null
  const read = ctx.getBlock, candidates = []
  const sx = Math.floor(site.x), sy = Math.floor(site.y), sz = Math.floor(site.z)
  // The furnace and its workbench can be a single block below the
  // received surface section. Ask for missing sections once, then use
  // only what the world actually received. Do not visit an unknown block.
  if (typeof ctx.runtime.mineObserve === 'function') {
    const cells = []
    for (let x = Math.floor((sx - 24) / 16); x <= Math.floor((sx + 24) / 16); x++) {
      for (let z = Math.floor((sz - 24) / 16); z <= Math.floor((sz + 24) / 16); z++) {
        for (let y = Math.floor((sy - 8) / 16); y <= Math.floor((sy + 8) / 16); y++) {
          const p = { x: x * 16, y: y * 16, z: z * 16 }
          if (read(p.x, p.y, p.z)?.known !== true) cells.push(p)
        }
      }
    }
    while (cells.length && !ctx.cancelled()) {
      try { await ctx.runtime.mineObserve({ cells: cells.splice(0, 24), reason: 'refit_worksite' }, { signal: ctx.signal }) } catch { break }
    }
    if (ctx.cancelled()) return null
  }
  for (let x = sx - 24; x <= sx + 24; x++) {
    await new Promise(resolve => setImmediate(resolve))
    if (ctx.cancelled()) return null
    for (let z = sz - 24; z <= sz + 24; z++) for (let y = sy - 8; y <= sy + 8; y++) {
      const b = read(x, y, z)
      if (b?.known !== true || !/^minecraft:(?:lit_)?furnace$/.test(b.name)) continue
      let table = false
      for (let i = x - 3; i <= x + 3 && !table; i++) for (let j = z - 3; j <= z + 3; j++) {
        const near = read(i, y, j)
        if (near?.known === true && near.name === 'minecraft:crafting_table') { table = true; break }
      }
      if (table) candidates.push({ x, y, z, inspect: true })
    }
  }
  if (ctx.cancelled()) return null
  surveyed.set(ctx.shared, key)
  // Ambiguous workstations cannot identify the unfinished batch.
  return candidates.length === 1 ? candidates[0] : null
}

// Deliver fuel already in the bag while the oven is close, before a
// stock-up trip. Eating a carried meal and emergency recovery come first.
function nearDelivery (ctx) {
  const saved = ctx.memory?.stronghold?.ironOven
  if (!saved || !refitting(ctx.memory) || ctx.cancelled() || ctx.shared.inventoryUncertain ||
      ctx.runtime.raw()?.dimension !== 'overworld' || !(ctx.runtime.raw()?.health > 12) ||
      !(ctx.operations.food?.snapshot?.()?.hunger >= 14)) return false
  const feet = ctx.getFeet(), bag = ctx.runtime.inventory()
  return !!feet && flat(feet, saved) <= 36 && Math.abs(feet.y - saved.y) <= 18 &&
    bag?.known === true && !bag.uncertain && bag.items?.some(row => row?.count > 0 && /^minecraft:(?:coal|charcoal)$/.test(row.name))
}

// Reading a furnace after a rejoin can give the three slots but no burn
// property. Keep the ore in place. The saved count only budgets charcoal;
// the furnace must be reopened to use any of its inputs or outputs.
async function bringFuel (ctx, { fuel, acquire, stand }) {
  const state = ctx.memory.stronghold, saved = state.ironOven
  if (!saved) return null
  const b = ctx.getBlock(saved.x, saved.y, saved.z)
  if (b?.known === true && !/^minecraft:(?:lit_)?furnace$/.test(b.name)) {
    delete state.ironOven
    return null
  }
  if (!fuel && !saved.inspect) {
    const result = await acquire('charcoal', Math.max(1, Math.ceil(saved.count / 8)))
    return { ...result, done: false }
  }
  const feet = ctx.getFeet()
  if (!feet || ctx.cancelled()) return pending('燃料を届けるかまどまでの位置を確認します。')
  if (flat(feet, saved) > 22) {
    await ctx.travelTo({ destination: { x: saved.x, z: saved.z } },
      { aborted: ctx.cancelled, until: () => !!ctx.getFeet() && flat(ctx.getFeet(), saved) < 13 })
    return pending(saved.inspect ? '採掘場のかまどで鉄の残りを確認します。' : '原鉄を入れたかまどに燃料を持ち帰ります。')
  }
  if (b?.known !== true) {
    await ctx.runtime.mineObserve?.({ cells: [saved], reason: 'refit_furnace' }, { signal: ctx.signal })
    return pending('原鉄を入れたかまどの地形を再受信します。')
  }
  if (!stand.here(saved) && ctx.hands?.block && (flat(feet, saved) >= 10 || Math.abs(feet.y - saved.y) > 3)) {
    const build = createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared.playerHouse, log: ctx.log })
    await build(saved, { done: p => stand.opens(p, saved), aborted: ctx.cancelled,
      limits: { allowShaft: false, pad: 6, rise: 6, maxNodes: 12000 } })
    if (ctx.cancelled()) return pending('燃料補給を中断しました。')
  }
  return null
}

module.exports = { refitting, furnaceFor, bringFuel, nearDelivery, worksiteOven }
