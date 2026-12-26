'use strict'

const { inside } = require('../house/house-exit')
const { reservedShaftCell } = require('../mining/mine-location')

const ground = /^minecraft:(?:grass_block|dirt|coarse_dirt|podzol|stone|andesite|granite|diorite|moss_block)$/
const plants = /^minecraft:(?:leaf_litter|short_grass|tallgrass|fern|dandelion|poppy|short_dry_grass)$/
const air = /^minecraft:(?:air|cave_air|void_air)$/
const valid = b => b?.known === true && !b.extra?.length && !b.protected && !b.protectionSource
const key = p => [p.x, p.y, p.z].join()
const distance = (feet, p) => Math.hypot(feet.x - p.x - 0.5, feet.y - p.y, feet.z - p.z - 0.5)
const pending = reason => ({ done: false, reason })

// Same eight-by-four floor and headroom as the portal and its staircase.
// Only small vegetation on the floor may be removed. No foundation,
// house, shaft, tree, torch, chest or unknown cell is a clearing target.
function inspect (read, site, house, plan) {
  const clear = []
  if (site.x + 4 >= house.x && site.x - 3 <= house.x + 6 && site.z + 1 >= house.z && site.z - 2 <= house.z + 8) return null
  for (let dx = -3; dx <= 4; dx++) for (let dz = -2; dz <= 1; dz++) {
    const x = site.x + dx, y = site.y, z = site.z + dz
    const base = read(x, y - 1, z)
    if (!valid(base) || base.boundingBox !== 'block' || !ground.test(base.name) ||
        inside(house, { x: x + 0.5, y, z: z + 0.5 }) || reservedShaftCell(plan, { x, y, z })) return null
    for (let i = 0; i < (dz === 0 || dz === -1 ? 5 : 2); i++) {
      const b = read(x, y + i, z)
      if (!valid(b)) return null
      if (air.test(b.name)) continue
      if (i || b.boundingBox !== 'empty' || b.diggable === false || !plants.test(b.name)) return null
      clear.push({ x, y, z, expectedName: b.name, accessPreparation: b.name === 'minecraft:leaf_litter' ? 'tree_access' : 'site_levelling' })
    }
  }
  return clear
}

function choose (ctx, house, plan, skipped) {
  const anchor = require('../house/waterguard-starter-blueprint').isStarter(house)
    ? require('../house/waterguard-starter-access').layout(house).outer.outside : house
  const seen = new Map()
  const read = (x, y, z) => {
    const id = [x, y, z].join()
    if (!seen.has(id)) seen.set(id, ctx.getBlock(x, y, z))
    return seen.get(id)
  }
  let best = null
  for (let x = Math.floor(anchor.x) - 14; x <= Math.floor(anchor.x) + 14; x++) {
    for (let z = Math.floor(anchor.z) - 14; z <= Math.floor(anchor.z) + 14; z++) {
      for (let y = house.y - 2; y <= house.y + 2; y++) {
        const site = { x, y, z }
        if (skipped.has(key(site))) continue
        const clear = inspect(read, site, house, plan)
        if (!clear) continue
        const nearDoor = Math.hypot(x + 1.5 - anchor.x, z + 0.5 - anchor.z)
        const cost = clear.length + nearDoor + Math.max(0, 8 - nearDoor) * 4
        if (!best || cost < best.cost) best = { site, cost }
      }
    }
  }
  return best?.site
}

async function prepareGateSite (ctx, nether) {
  const house = ctx.shared?.playerHouse?.origin
  if (!ctx.shared?.expeditionStarterOnly || !house || !ctx.hands?.canMine || !ctx.hands?.mine ||
      ctx.runtime.raw()?.dimension !== 'overworld' || ctx.cancelled?.()) return null
  const plan = ctx.memory?.early?.mine?.branch?.plan
  const task = ctx.shared.gateClearing ??= { skipped: new Set(), misses: 0 }
  const reset = () => { task.skipped.add(key(task.site)); delete task.site; task.misses = 0 }
  task.site ??= choose(ctx, house, plan, task.skipped)
  if (!task.site) return null
  const site = task.site
  const cells = inspect(ctx.getBlock, site, house, plan)
  if (!cells || task.misses >= 5) {
    reset()
    return pending('ゲート用の平地と作業に使える足場を選び直します。')
  }
  if (!cells.length) {
    nether.site = site
    delete ctx.shared.gateClearing
    return pending('本拠点近くにゲート用の平地と空間を確認しました。')
  }
  const feet = ctx.getFeet()
  cells.sort((a, b) => distance(feet, a) - distance(feet, b))
  const target = cells.find(p => distance(feet, p) < 4.4 && ctx.hands.canMine(p))
  if (target) {
    const result = await ctx.hands.mine(target)
    if (ctx.cancelled?.()) return pending('ゲート用地の整備を中断しました。')
    const b = ctx.getBlock(target.x, target.y, target.z)
    if (result && valid(b) && air.test(b.name)) {
      task.misses = 0
      return pending(`ゲート用地の草や落ち葉を取り除いています（残り${cells.length - 1}マス）。`)
    }
    task.misses++
    return pending('ゲート用地の草や落ち葉がなくなったことを確認しています。')
  }
  const dest = cells[0]
  if (distance(feet, dest) > 3) {
    await ctx.hands.approach?.({ x: dest.x + 0.5, y: dest.y, z: dest.z + 0.5 }, 2)
  } else {
    const stands = []
    for (let x = site.x - 3; x <= site.x + 4; x++) for (let z = site.z - 2; z <= site.z + 1; z++) {
      const p = { x, y: site.y, z }
      if (distance(feet, p) > 0.9 && Math.hypot(x - dest.x, z - dest.z) <= 2 && air.test(ctx.getBlock(x, p.y, z)?.name)) stands.push(p)
    }
    const stand = stands.sort((a, b) => distance(feet, a) - distance(feet, b))[task.misses % stands.length]
    if (stand) await ctx.hands.walk({ x: stand.x + 0.5, y: stand.y, z: stand.z + 0.5 })
  }
  if (!ctx.cancelled?.()) task.misses = distance(ctx.getFeet(), dest) < distance(feet, dest) - 0.5 ? 0 : task.misses + 1
  return pending(`本拠点近くのゲート用地へ向かっています（草と落ち葉${cells.length}マス）。`)
}

module.exports = { prepareGateSite }
