'use strict'

// Flint from the gravel carried: a gravel set down on solid ground beside the feet and dug again, until a flint drops.
// Each dig of gravel gives flint one time in ten, and the gravel again otherwise. With 24 gravel in the bag and arrows
// asking for sixteen flint, the gathering walked to new gravel for every dig and threw ten away to make room (live
// 2026-12-05 10:49-11:00 JST, early.nether_kit, 「arrow 16/32 ← flint 0/1」, gravel 24, flint 0).
// One placement and one dig per round, up to ROUNDS rounds per call; the caller asks again.
const ROUNDS = 6, WAIT_MS = 5000
const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const FALLS = /(?:sand|gravel|concrete_powder)$/
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]

const held = (ctx, name) => (ctx.runtime.inventory()?.items ?? []).filter(item => item?.name === `minecraft:${name}` && item.count > 0).reduce((n, item) => n + item.count, 0)
const open = b => b?.known === true && AIR.test(b.name ?? '') && !b.extra?.length
const ground = b => b?.known === true && b.boundingBox === 'block' && !FALLS.test(b.name ?? '') && !b.extra?.length && !/chest|furnace|crafting|door|bed|shulker|water|lava/.test(b.name ?? '')

// A cell beside the feet, at their height, open with open air over it and solid ground under it.
function spot (ctx) {
  const feet = ctx.getFeet()
  if (!feet) return null
  const x0 = Math.floor(feet.x), y = Math.floor(feet.y + 0.01), z0 = Math.floor(feet.z)
  for (const [dx, dz] of SIDES) {
    const p = { x: x0 + dx, y, z: z0 + dz }
    if (open(ctx.getBlock(p.x, p.y, p.z)) && open(ctx.getBlock(p.x, p.y + 1, p.z)) && ground(ctx.getBlock(p.x, p.y - 1, p.z))) return p
  }
  return null
}

async function until (ctx, test, ms = WAIT_MS) {
  const end = (ctx.now?.() ?? Date.now()) + ms
  while (!test()) {
    if (ctx.cancelled() || (ctx.now?.() ?? Date.now()) > end) return false
    await (ctx.sleep ? ctx.sleep(100) : new Promise(resolve => setTimeout(resolve, 100)))
  }
  return true
}

const said = (ctx, line) => { if (ctx.shared && ctx.shared.flintSiftSaid !== line) { ctx.shared.flintSiftSaid = line; ctx.log?.('プレイヤーモード: ' + line) } }

// true when a round ran (a flint may or may not have dropped); false when nothing could be done here.
async function siftFlint (ctx, { inside = () => false } = {}) {
  if (ctx.runtime.raw()?.dimension !== 'overworld' || held(ctx, 'gravel') < 1) return false
  let ran = false
  for (let round = 0; round < ROUNDS; round++) {
    if (ctx.cancelled() || held(ctx, 'gravel') < 1) break
    const p = spot(ctx)
    if (!p || inside(p)) { if (!ran) said(ctx, `砂利 ${held(ctx, 'gravel')} 個を置き直して火打石を作る場所が足元にありません。`); break }
    const item = (ctx.runtime.inventory()?.items ?? []).find(i => i?.name === 'minecraft:gravel' && i.count > 0)
    if (!item) break
    let slot = item.slot
    if (slot > 8) {
      try { await ctx.operations.inventory.equip(slot) } catch { break }
      slot = (ctx.runtime.inventory()?.items ?? []).find(i => i?.name === 'minecraft:gravel' && i.count > 0 && i.slot <= 8)?.slot
      if (slot == null) break
    }
    const flint = held(ctx, 'flint')
    try { await ctx.operations.interactions.placeBlock({ position: p, slot, face: 1, sift: true }) } catch { break }
    if (!await until(ctx, () => ctx.getBlock(p.x, p.y, p.z)?.name === 'minecraft:gravel')) break
    const block = ctx.getBlock(p.x, p.y, p.z)
    const mined = await ctx.hands.mine({ ...p, accessPreparation: 'quarry', expectedName: block.name, expectedRuntimeId: block.runtimeId })
    if (!mined) break
    if (!ran) said(ctx, `手持ちの砂利 ${held(ctx, 'gravel') + 1} 個を足元に置いて掘り直し、火打石を作ります。`)
    ran = true
    // The drop lies at the cell beside the feet, in pickup range: the bag is read again before the next round.
    await until(ctx, () => held(ctx, 'flint') > flint || held(ctx, 'gravel') > 0 && open(ctx.getBlock(p.x, p.y, p.z)), 1500)
    if (held(ctx, 'flint') > flint) break
  }
  return ran
}

module.exports = { siftFlint, spot, ROUNDS }
