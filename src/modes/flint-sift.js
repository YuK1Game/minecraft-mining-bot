'use strict'

// Flint from the gravel carried: a gravel set down on solid ground beside the feet and dug again, until a flint drops.
// Each dig of gravel gives flint one time in ten, and the gravel again otherwise. With 24 gravel in the bag and arrows
// asking for sixteen flint, the gathering walked to new gravel for every dig and threw ten away to make room (live
// 2026-12-05 10:49-11:00 JST, early.nether_kit, 「arrow 16/32 ← flint 0/1」, gravel 24, flint 0).
// One placement and one dig per round, up to ROUNDS rounds per call; the caller asks again.
const { placementSupportOk } = require('../quarry/storage/storage-site-terrain')
const { placementNeighbourOk } = require('../actions/placement-neighbour')
const { canSeePlacementFloor } = require('../actions/interaction-sight')
const ROUNDS = 6
const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const open = b => b?.known === true && AIR.test(b.name ?? '') && !b.extra?.length && !b.protected && !b.protectionSource
const centre = p => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 })
const stopped = ctx => ctx.cancelled() || ctx.shared?.inventoryUncertain || ctx.runtime.combatOwns?.()

function stock (ctx) {
  const bag = ctx.runtime.inventory()
  if (bag?.known !== true || bag.uncertain || ctx.shared?.inventoryUncertain) return null
  const items = (bag.items ?? []).filter(i => i?.slot >= 0 && i.slot < 36 && i.count > 0)
  const gravel = items.filter(i => i.name === 'minecraft:gravel')
  const count = rows => rows.reduce((n, i) => n + i.count, 0)
  return { gravel: count(gravel), flint: count(items.filter(i => i.name === 'minecraft:flint')), stack: gravel.find(i => i.slot < 9) ?? gravel[0] }
}

function clear (ctx, { x, y, z }) {
  return open(ctx.getBlock(x, y, z)) && open(ctx.getBlock(x, y + 1, z)) &&
    placementSupportOk(ctx.getBlock(x, y - 1, z)) &&
    SIDES.every(([dx, dz]) => placementNeighbourOk(ctx.getBlock(x + dx, y, z + dz)))
}

// Pick the closest legal face within pickup range, excluding the player's own bounding box.
function spot (ctx, inside = () => false, feet = ctx.getFeet()) {
  if (!feet) return null
  const x0 = Math.floor(feet.x), y = Math.floor(feet.y + 0.01), z0 = Math.floor(feet.z)
  const eye = { ...feet, y: feet.y + 1.62 }
  let nearest = 1.35, found = null
  for (const [dx, dz] of SIDES) {
    const p = { x: x0 + dx, y, z: z0 + dz }
    const x = p.x + 0.5 - feet.x, z = p.z + 0.5 - feet.z, distance = Math.hypot(x, z)
    if (distance >= nearest || Math.abs(x) < 0.8 && Math.abs(z) < 0.8 || inside(p) || !clear(ctx, p)) continue
    if (!canSeePlacementFloor(q => ctx.getBlock(q.x, q.y, q.z), eye, p)) continue
    found = p
    nearest = distance
  }
  return found
}

async function nearby (ctx, inside) {
  if (!ctx.walk || !ctx.cells) return
  const here = ctx.getFeet()
  if (!here) return
  for (const stand of ctx.cells()?.values() ?? []) {
    const feet = centre(stand)
    const distance = Math.hypot(feet.x - here.x, feet.y - here.y, feet.z - here.z)
    if (distance < 0.2 || distance > 6 || inside(stand) || !clear(ctx, stand) || !spot(ctx, inside, feet)) continue
    if (!stopped(ctx)) { try { await ctx.walk(feet) } catch {} }
    return
  }
}

async function until (ctx, test, ms) {
  const now = ctx.now ?? Date.now, end = now() + ms
  for (let i = 0; i <= ms / 100 && !stopped(ctx); i++) {
    const have = stock(ctx)
    if (have && test(have)) return true
    if (now() >= end) break
    await (ctx.sleep ? ctx.sleep(100) : new Promise(resolve => setTimeout(resolve, 100)))
  }
  return false
}

const said = (ctx, line) => { if (ctx.shared && ctx.shared.flintSiftSaid !== line) { ctx.shared.flintSiftSaid = line; ctx.log?.('プレイヤーモード: ' + line) } }

// true means this call handled a placement, not that it obtained flint.
async function siftFlint (ctx, { inside = () => false, batch = 1 } = {}) {
  if (stopped(ctx) || ctx.runtime.raw()?.dimension !== 'overworld') return false
  const initial = stock(ctx)
  if (!initial?.gravel) return false
  const goal = initial.flint + Math.max(1, Math.min(initial.gravel, batch))
  if (!spot(ctx, inside)) await nearby(ctx, inside)
  let ran = false
  for (let round = 0; round < ROUNDS && !stopped(ctx); round++) {
    let before = stock(ctx)
    if (!before?.gravel) break
    if (before.stack.slot > 8) {
      try { await ctx.operations.inventory.equip(before.stack.slot) } catch { break }
      before = stock(ctx)
      if (stopped(ctx) || !before?.gravel || before.stack.slot > 8) break
    }
    const p = spot(ctx, inside)
    if (!p) { if (!ran) said(ctx, `砂利 ${before.gravel} 個を置き直して火打石を作る場所が足元にありません。`); break }
    const read = () => ctx.getBlock(p.x, p.y, p.z)
    try { await ctx.operations.interactions.placeBlock({ position: p, slot: before.stack.slot, face: 1, sift: true }) } catch (error) {
      said(ctx, '砂利を置けませんでした（' + String(error?.code ?? error?.message ?? error).slice(0, 80) + '）。')
      break
    }
    ran = true
    if (!await until(ctx, have => have.gravel === before.gravel - 1 && read()?.known === true && read().name === 'minecraft:gravel', 1500)) break
    const placed = stock(ctx), block = read()
    if (stopped(ctx) || !placed || block?.known !== true || block.name !== 'minecraft:gravel' || inside(p)) break
    said(ctx, `手持ちの砂利 ${before.gravel} 個を足元に置いて掘り直し、火打石を作ります。`)
    await ctx.hands.mine({ ...p, accessPreparation: 'quarry', expectedName: block.name, expectedRuntimeId: block.runtimeId })
    // Air can arrive well before pickup. A stack left over from the placement cannot prove a drop.
    const received = have => open(read()) && (have.flint > placed.flint || have.gravel > placed.gravel)
    if (!await until(ctx, received, 1500)) {
      if (stopped(ctx) || !ctx.walk || !stock(ctx) || !clear(ctx, p) || !spotInReach(ctx, p)) break
      try { await ctx.walk(centre(p)) } catch { break }
      if (!await until(ctx, received, 1000)) break
    }
    if (stock(ctx)?.flint >= goal) break
  }
  return ran
}

function spotInReach (ctx, p) {
  const feet = ctx.getFeet()
  return feet && Math.hypot(feet.x - p.x - 0.5, feet.y - p.y, feet.z - p.z - 0.5) <= 1.5
}

module.exports = { siftFlint, spot, ROUNDS }
