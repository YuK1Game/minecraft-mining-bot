'use strict'

// A short temporary crosscut from a finished slab to the face of a
// received diamond seam. Closed segments stay closed. Only natural
// cells the vein rules admit may be opened, with a solid shell.
const { at, air, open, solid, key, inventory, fillCount, count, live, scope } = require('./mine-common')
const { classifyMineCell, mineSteps, segmentPoint, stepCells } = require('./mine-geometry')
const { refitDiamonds } = require('./mine-commissioning')
const { supportsResource } = require('./mine-layers')
const { bottomSlab } = require('./mine-observed')
const { isMineNaturalBlock, veinCell, pocketOf } = require('./mine-vein-geometry')
const { inspectDig } = require('./mine-excavate')
const { insideMine } = require('./mine-location')
const { occupied } = require('./mine-carry')
const { digTool } = require('../dig-tool')
const { hostileWithin } = require('../work-danger')
const { cellRest } = require('../supply-cell-rest')

const ORE = /^minecraft:(?:deepslate_)?diamond_ore$/
const WALL = /^minecraft:(?:stone|deepslate|tuff|calcite|andesite|diorite|granite|smooth_basalt)$/
const stone = b => solid(b) && isMineNaturalBlock(b)
const along = (cut, i, h = 0) => ({ x: cut.entry.x + i * cut.dx, y: cut.entry.y + h, z: cut.entry.z + i * cut.dz })
const ready = (ctx, branch) => refitDiamonds(ctx, branch.request) && live(ctx) &&
  !ctx.memory.recovery && !ctx.memory.lootRecovery && !ctx.runtime.combatOwns?.() &&
  ctx.runtime.raw()?.health >= 16 && Array.isArray(ctx.runtime.hostiles?.()) && !hostileWithin(ctx, 10)
const MAX_APPROACH = 4

function checked (ctx, branch, cut, start = 1) {
  if (!cut?.entry || !cut.ore || !Number.isInteger(cut.length) || cut.length < 1 || cut.length > MAX_APPROACH ||
      !Number.isInteger(cut.dx) || !Number.isInteger(cut.dz) || Math.abs(cut.dx) + Math.abs(cut.dz) !== 1 ||
      ![-1, 0, 1, 2].includes(cut.ore.y - cut.entry.y) ||
      key(along(cut, cut.length + 1, cut.ore.y - cut.entry.y)) !== key(cut.ore)) return false
  const target = at(ctx, cut.ore)
  if (!ORE.test(target?.name) || !digTool(inventory(ctx)?.items, target.name) ||
      !bottomSlab(at(ctx, along(cut, 0, -1))) || !open(at(ctx, cut.entry)) || !open(at(ctx, along(cut, 0, 1)))) return false
  // The final stand may be immediately over or under the ore. Its
  // extraction is still the ordinary one-cell floor or ceiling pocket.
  const h = cut.ore.y - cut.entry.y
  if (h === -1 || h === 2) {
    const role = classifyMineCell(branch.plan, cut.ore)
    if (role.protected || role.role !== 'vein_candidate' || inspectDig(ctx, cut.ore, branch, 'vein').clear !== false ||
        !stone(at(ctx, along(cut, cut.length + 1, h === -1 ? -2 : 3)))) return false
  }
  for (let i = start; i <= cut.length + 1; i++) {
    if (!stone(at(ctx, along(cut, i, -1))) || !stone(at(ctx, along(cut, i, 2)))) return false
    for (const h of [0, 1]) {
      const p = along(cut, i, h), b = at(ctx, p)
      if (!veinCell(branch.plan, p, b, { progress: branch.progress })) return false
      // A recovered wall bench leaves a single foot-level recess.
      if (!(i === 1 && h === 0 && air(b) && !b.protected && !b.protectionSource)) {
        if (!stone(b) || !(WALL.test(b.name) || (i > cut.length && ORE.test(b.name))) ||
            inspectDig(ctx, p, branch, 'vein').clear !== false) return false
      }
      for (const sign of [-1, 1]) {
        if (!stone(at(ctx, { x: p.x + sign * cut.dz, y: p.y, z: p.z - sign * cut.dx }))) return false
      }
      if (i > cut.length && !stone(at(ctx, along(cut, i + 1, h)))) return false
    }
  }
  return true
}

function findCut (ctx, branch, id) {
  const { plan, progress, request } = branch, level = plan.layers.find(l => l.id === id), state = progress[id]
  if (!ready(ctx, branch) || !insideMine(ctx, branch) || !supportsResource(level, 'diamond') ||
      !branch.lobbyReady?.[id] || !branch.shaft?.landings?.[id] || !state?.cursor || branch.segmentTask ||
      branch.vein || branch.pendingAction || branch.intent || branch.retiring || count(ctx, 'diamond') >= request.targetHeld ||
      occupied(inventory(ctx)) > 32 || fillCount(ctx) < 16) return null
  const steps = mineSteps(plan, { layer: id })
  const rest = cellRest(ctx.shared, ctx.runtime.raw().dimension, { now: ctx.now, getBlock: ctx.getBlock })
  const segments = new Map(plan.segments.filter(s => s.layer === id && s.kind === 'branch').map(s => [s.id, s]))
  const feet = ctx.getFeet()
  let best
  for (let cursor = 0; cursor < state.cursor; cursor++) {
    const step = steps[cursor], segment = segments.get(step?.segmentId)
    if (!segment || state.blocked?.some(b => cursor >= b.fromCursor && cursor < b.toCursor)) continue
    for (let i = step.offset; i < step.offset + step.count; i++) {
      const entry = segmentPoint(segment, i)
      for (const sign of [-1, 1]) for (let length = 1; length <= MAX_APPROACH; length++) {
        const cost = length * 10 + Math.hypot(entry.x - feet.x, entry.y - feet.y, entry.z - feet.z)
        if (best && cost >= best.cost) continue
        const cut = { entry, dx: sign * segment.right.x, dz: sign * segment.right.z, length }
        for (const h of [0, 1, 2, -1]) {
          const ore = along(cut, length + 1, h)
          if (!ORE.test(at(ctx, ore)?.name) || rest.resting(ore)) continue
          cut.ore = ore
          if (!checked(ctx, branch, cut)) continue
          const stand = { x: entry.x + 0.5, y: entry.y - 0.5, z: entry.z + 0.5 }
          best = { layer: id, cells: { ...stepCells(plan, step), cut }, stand, ore, cost }
          break
        }
      }
    }
  }
  return best ?? null
}

// Look through one other commissioned room per survey. After a change
// of level re-read the target rather than trusting cached terrain.
function survey (ctx, branch, id) {
  if (!refitDiamonds(ctx, branch.request) || branch.intent || !ready(ctx, branch)) return null
  const { plan, progress } = branch
  const current = plan.layers.find(l => l.id === id)
  if (!current || !progress[id] || (current.lastDiamondStep || current.oreRoute) &&
      !require('./mine-between').throughSeam(current, mineSteps(plan, { layer: id }), progress[id].cursor)) return null
  const others = plan.layers.filter(l => l.id !== id && branch.lobbyReady?.[l.id] && supportsResource(l, 'diamond'))
    .sort((a, b) => Math.abs(a.y - current.y) - Math.abs(b.y - current.y))
  const search = ctx.shared.mineCutSurvey ??= {}
  const stamp = [scope(ctx), plan.id, id].join('/')
  if (stamp !== search.stamp) Object.assign(search, { stamp, index: 0, focus: null })
  const other = search.focus ?? (others.length ? others[search.index++ % others.length].id : null)
  const chosen = findCut(ctx, branch, id) ?? (other && findCut(ctx, branch, other))
  search.focus = chosen?.layer === id ? null : chosen?.layer
  return chosen ?? null
}

// Revalidate at the wall and before each two-block column. Restore the
// entire access with the original vein ledger, including after a reload.
function nextCut (ctx, branch) {
  const { cut, frontier, anchor, layer, opened } = branch.vein
  if (!cut?.entry || !cut.ore || layer !== branch.request.layer || key(cut.entry) !== key(anchor) || !ready(ctx, branch)) return null
  const tip = along(cut, cut.length)
  if (frontier.some(p => key(p) === key(tip))) {
    const terminal = along(cut, cut.length + 1)
    const started = opened.some(p => p.x === terminal.x && p.z === terminal.z)
    return started || checked(ctx, branch, cut, cut.length + 1) ? { tip } : null
  }
  let index = 1
  while (index <= MAX_APPROACH && frontier.some(p => key(p) === key(along(cut, index)))) index++
  if (!checked(ctx, branch, cut, index)) return null
  const base = along(cut, index)
  const pocket = pocketOf(branch.plan, { layer, anchor: along(cut, index - 1), position: base, frontier,
    progress: branch.progress, read: p => at(ctx, p) })
  return pocket ? { ...cut.ore, pocket, requested: true } : null
}

module.exports = { findCut, survey, checked, nextCut }
