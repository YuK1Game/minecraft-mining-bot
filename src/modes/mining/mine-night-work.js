'use strict'

const { inventory, count, live, scope, received } = require('./mine-common')
const { mineSteps, stepCells } = require('./mine-geometry')
const { insideMine } = require('./mine-location')
const { night } = require('./mine-night')
const { occupied } = require('./mine-carry')
const { digTool } = require('../dig-tool')

const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
function retreatTarget (feet, ladder, stands, enemies) {
  if (!enemies?.length || enemies.some(e => !e.position || e.positionKnown === false)) return null
  const distance = p => Math.hypot(p.x - ladder.x - 0.5, p.z - ladder.z - 0.5)
  const range = p => Math.min(...enemies.map(e => gap(p, e.position)))
  if (range(feet) < 4 || range(feet) > 14) return null
  let best = null
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    let from = feet
    for (let i = 1; i <= 7; i++) {
      const next = stands.get([Math.floor(feet.x) + i * dx, Math.floor(feet.z) + i * dz].join(','))
      if (!next || next.y !== from.y || distance(next) >= distance(from) || range(next) < range(from) ||
          enemies.some(e => gap(from, e.position) < 14 && gap(next, e.position) < gap(from, e.position))) break
      if (range(next) > range(best ?? feet) + 0.05) best = next
      from = next
    }
  }
  return best
}

// The daylight delivery stays intact. Work one planned section on this
// level using only carried tools and supplies, with no exit or new shaft.
async function workAtNight (ctx, { danger = false } = {}) {
  const note = ctx.shared?.mineNightHold, dark = note && night(ctx)
  const branch = ctx.memory?.early?.mine?.branch
  if (!dark || note.round !== Math.floor(dark.clock.time / 24000) || ctx.memory?.stage !== 'early' ||
      !branch?.plan || branch.retiring || branch.vein || branch.capacityDestination || branch.homeCapacityPending ||
      ctx.memory.recovery || ctx.memory.lootRecovery || !ctx.minePorts || !live(ctx) ||
      !(ctx.runtime.raw()?.health >= 14) || !insideMine(ctx, branch)) return null
  const feet = ctx.getFeet(), bag = inventory(ctx), plan = branch.plan
  const layer = plan.layers.find(row => Math.min(Math.abs(row.y - feet.y), Math.abs(row.y - 0.5 - feet.y)) < 0.12)
  if (!layer || !branch.shaft.landings?.[layer.id] || !branch.lobbyReady?.[layer.id] ||
      Math.floor(feet.x) === plan.shaft.ladder.x && Math.floor(feet.z) === plan.shaft.ladder.z) return null
  if (danger) {
    if (ctx.runtime.combatOwns?.() || !ctx.runtime.hostiles || branch.segmentTask) return null
    const stands = require('./mine-route').layerStands(ctx, plan, layer.id)
    const target = retreatTarget(feet, plan.shaft.ladder, stands, ctx.runtime.hostiles())
    if (!target) return null
    const reason = '夜間採掘を中断し、敵から離れるため坑道を戻っています。'
    ctx.activity?.(reason)
    return { phase: 'working', reason, result: await ctx.minePorts.walk(target) }
  }
  const progress = branch.progress?.[layer.id], cursor = progress?.cursor
  const step = Number.isInteger(cursor) && mineSteps(plan, { layer: layer.id })[cursor]
  if (!step || !['main', 'branch'].includes(step.kind) || branch.segmentTask && branch.segmentTask.stepId !== step.id) return null
  const key = [scope(ctx), plan.id, step.id, note.round].join('/')
  const prior = ctx.shared.mineNightSection
  if (prior?.key === key && prior.misses >= 5) return null
  const { stepLayer, remainingPickBlock } = require('./mine-controller')
  const cells = stepCells(plan, step)
  const guarded = ctx.runtime.hostiles?.()?.some(e => /creeper/.test(e.entityType) &&
      e.position && gap(e.position, cells.approach) < 12)
  if (!branch.segmentTask && (guarded || dark.phase.dayTime >= 23000)) {
    const room = plan.storage.find(r => r.layer === layer.id)?.access?.from
    if (!room || !prior || note.returned === key || gap(feet, room) < 3) return null
    note.returned = key
    const reason = guarded ? '支線の先にクリーパーがいるため、坑道を戻り収納室へ退避します。' : '夜間採掘を終え、地上へ戻る準備のため収納室へ向かいます。'
    ctx.activity?.(reason)
    const result = await require('./mine-stock').reachStorage(ctx, branch, layer.id)
    return { phase: 'working', reason, result }
  }
  if (!branch.segmentTask && (occupied(bag) > 32 ||
      count(ctx, 'cobblestone_slab') < cells.floor.length || count(ctx, 'torch') < cells.torch.length ||
      count(ctx, 'cobblestone') + count(ctx, 'cobbled_deepslate') < cells.clear.length ||
      !digTool(bag.items, remainingPickBlock(ctx, branch, step) ?? 'minecraft:stone'))) return null
  const before = scope(ctx)
  const activity = `夜間はY${layer.y}の坑道を採掘しています（第${cursor + 1}区間）。`
  ctx.activity?.(activity)
  // finishOnly keeps this call out of the old order's vein search. The
  // normal excavator still owns the approach, floor, light and seals.
  const out = await stepLayer(ctx, branch, layer.id, { finishOnly: true })
  if (!live(ctx, before)) return null
  const advanced = out.code === 'MINE_SEGMENT_ADVANCED' && out.serverConfirmed === true
  ctx.shared.mineNightSection = { key, misses: received(out) || out.status === 'partial' ? 0 : (prior?.key === key ? prior.misses : 0) + 1 }
  const reason = advanced ? `夜間採掘でY${layer.y}の第${cursor + 1}区間を掘り、床・照明・通路を確認しました。` : out.detail || activity
  if (advanced) ctx.log?.('採掘場: ' + reason)
  return { phase: 'working', reason, result: out }
}

module.exports = { workAtNight, retreatTarget }
