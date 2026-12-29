'use strict'

// Match the exclusion distances used for obsidian trips. A stone
// ceiling does not protect a working gallery from a warden below it.
async function danger (ctx, cells) {
  const mid = cells.clear[Math.floor(cells.clear.length / 2)]
  const near = (p, radius) => cells.clear.some(q => Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z) <= radius)
  const warden = () => ctx.runtime.hostiles?.()?.some(a => a.alive !== false && a.entityType === 'minecraft:warden' &&
    (a.positionKnown === false || !a.position || near(a.position, 32)))
  if (warden()) return 'ウォーデン'
  if (!mid || mid.y > 16) return null
  // Only a positive receipt excludes a route. The normal excavation
  // checks still apply to every cell, including unreceived terrain.
  const r = 16 + Math.ceil(Math.max(...cells.clear.map(q => Math.hypot(q.x-mid.x, q.y-mid.y, q.z-mid.z))))
  for (let dy = -r; dy <= r; dy++) {
    if (dy % 3 === 0) {
      await new Promise(resolve => setImmediate(resolve))
      if (ctx.cancelled()) return null
    }
    for (let dx = -r; dx <= r; dx++) {
      const span = Math.floor(Math.sqrt(r*r - dx*dx - dy*dy))
      for (let dz = -span; dz <= span; dz++) {
        const x = mid.x + dx, y = mid.y + dy, z = mid.z + dz
        const b = ctx.getBlock(x, y, z)
        if (b?.known === true && b.name === 'minecraft:sculk_shrieker' && near({ x, y, z }, 16)) return 'スカルクシュリーカー'
      }
    }
  }
  return warden() ? 'ウォーデン' : null
}

// A return to a previously finished gallery bypasses the new-section
// check. Include the far end of the cut as well as its approach.
async function veinRisk (ctx, chosen) {
  const stand = chosen.stand
  const entry = { x: Math.floor(stand.x), y: Math.ceil(stand.y), z: Math.floor(stand.z) }
  const threat = await danger(ctx, { clear: [entry, chosen.ore] })
  if (!threat || ctx.cancelled()) return null
  const { cellRest } = require('../supply-cell-rest')
  cellRest(ctx.shared, ctx.runtime.raw().dimension, { now: ctx.now, getBlock: ctx.getBlock }).miss(chosen.ore, 0, 0)
  return `鉱脈付近で${threat}を確認したため、横穴を開けずに別の採掘先を探します。`
}

module.exports = { danger, veinRisk }
