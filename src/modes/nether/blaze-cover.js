'use strict'

const { walkableCells } = require('../player-drops')
const { cellsNear } = require('./tunnel-refuge')
const { give, back } = require('./fight-yield')
const { nearPost } = require('./blaze-spawner')
const { key } = require('./tunnel-cells')

const wall = /^minecraft:(?:nether_bricks?|red_nether_bricks?|netherrack|basalt|blackstone|cobblestone|stone|dirt|obsidian|soul_soil)$/
const mid = p => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 })
const cell = p => ({ x: Math.floor(p.x), y: Math.floor(p.y + 0.001), z: Math.floor(p.z) })
const gap = (p, q) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z)

// Only a received full block actually between the bodies stops a shot.
// An unknown cell, fence, stair or slab does not prove cover.
function screened (get, from, feet, height) {
  const dx = feet.x - from.x, dy = feet.y + height - from.y - 1.4, dz = feet.z - from.z
  const steps = Math.ceil(Math.hypot(dx, dy, dz) * 5)
  for (let i = 1; i < steps; i++) {
    const t = i / steps
    const b = get(Math.floor(from.x + t * dx), Math.floor(from.y + 1.4 + t * dy), Math.floor(from.z + t * dz))
    if (b?.known && b.boundingBox === 'block' && !b.extra?.length && wall.test(b.name)) return true
  }
  return false
}

function blazeCover (ctx, nether, actors) {
  const feet = ctx.getFeet()
  if (!nearPost(ctx.memory, feet, ctx.getBlock)) return null
  const shooters = actors.filter(a => a.entityType === 'minecraft:blaze' && a.alive !== false &&
    a.positionKnown !== false && a.position && gap(a.position, feet) <= 24)
  if (shooters.length < 2) return null
  const exposure = p => {
    const stand = mid(p)
    return shooters.filter(a => gap(a.position, stand) <= 16 &&
      ![0.6, 1.2, 1.62].every(y => screened(ctx.getBlock, a.position, stand, y))).length
  }
  const allow = p => exposure(p) < 2
  async function retreat () {
    const at = cell(feet), open = exposure(at), dug = nether.fortressTunnel?.dug
    if (open < 2 || !dug?.length || ctx.cancelled?.() || !ctx.hands?.walk) return null
    const reached = new Set([...walkableCells(ctx.where(), ctx.getBlock).values()].map(key))
    const stands = cellsNear(new Set(dug), at, ctx.getBlock)
      .filter(p => reached.has(key(p)) && gap(p, at) >= 2 && shooters.every(a => gap(a.position, mid(p)) > 3))
      .map(p => ({ p, risk: exposure(p) })).filter(row => row.risk < 2)
      .sort((a, b) => a.risk - b.risk || gap(a.p, at) - gap(b.p, at))
    if (!stands.length || ctx.cancelled?.()) return null
    const reason = '複数のブレイズの射線を避けるため、戦利品の回収を中断して通路へ下がります。'
    ctx.activity?.(reason)
    give(ctx.shared, 3000)
    let moved = false
    try { moved = await ctx.hands.walk(mid(stands[0].p), { sprint: true }) } finally { back(ctx.shared) }
    return moved ? { done: false, reason } : null
  }
  return { exposure, allow, retreat }
}

module.exports = { blazeCover }
