'use strict'

const { inventory, count, live, scope, received, at, key: cellKey, solid } = require('./mine-common')
const { wallClosed } = require('./mine-shaft-boundary')
const { mineSteps, stepCells } = require('./mine-geometry')
const { insideMine } = require('./mine-location')
const { night, ironShift } = require('./mine-night')
const { occupied, cargo, constructionKeep } = require('./mine-carry')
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

// A full pack need not end a shift. Use only a commissioned room at
// this height, keeping both the delivery and construction materials.
async function storeCargo (ctx, branch, layer, note, bag) {
  if (branch.pendingAction || !ctx.minePorts.storage?.deposit || note.storageMisses >= 3) return null
  const room = require('./mine-commissioning').commissioningPlan(branch.plan, layer, { branch })
  if (!room.pairIds.length || room.pairIds.some(id => !branch.storage?.pairs?.[id])) return null
  const keep = constructionKeep(ctx, branch, layer), request = branch.request
  if (branch.refillTorches && !branch.torchOven && !count(ctx, 'furnace') &&
      require('./mine-commissioning').lightsInMine(ctx, request)) {
    const stone = require('./mine-light-refill').furnaceMaterial(ctx)
    if (stone) keep[stone] = Math.max(keep[stone] ?? 0, 40)
  }
  if (request?.resource) keep[request.resource] = Math.max(keep[request.resource] ?? 0, request.targetHeld ?? 0)
  if (ctx.memory.goal?.key === 'early.home_reserve') {
    for (const item of ['raw_iron', 'raw_gold']) keep[item] = count(ctx, item)
  }
  if (!cargo(bag, keep)?.length) return null
  const before = scope(ctx), used = occupied(bag)
  const reason = '夜間採掘の空きを作るため、同じ階の収納室へ余分な鉱石と石材を運びます。'
  ctx.activity?.(reason)
  const out = await require('./mine-stock').depositMine(ctx, branch, layer, keep)
  if (!live(ctx, before)) return null
  const after = occupied(inventory(ctx))
  const freed = received(out) && after != null && after < used
  note.storageMisses = freed ? 0 : (note.storageMisses ?? 0) + 1
  const line = freed ? `夜間採掘の資材を同じ階に収納し、空き${36 - after}枠を確認しました。` : out.detail || reason
  if (freed) ctx.log?.('採掘場: ' + line)
  return { phase: 'working', reason: line, result: out }
}

// A daytime order can seal a cave during construction. An optional
// night cut must stay enclosed from the first dig. Check the actual
// floor and all boundaries except already finished, lit connections.
function enclosedSection (ctx, branch, cells) {
  const read = p => at(ctx, p)
  const { inspectDig } = require('./mine-excavate')
  const cuts = [...cells.clear, ...cells.floor.map(f => f.position)]
  if (!cuts.every(p => solid(read(p)) && inspectDig(ctx, p, branch, 'corridor').clear === false)) return false
  const inside = new Set(cells.clear.map(cellKey))
  const walls = ctx.minePorts.lighting?.boundary?.(branch.plan, cells)
  return !!walls?.length && walls.every(p => wallClosed(read, p, read(p), inside.has(cellKey({ ...p, y: p.y - 1 }))))
}

// The daylight delivery stays intact. Work one planned section on this
// level using only carried tools and supplies, with no exit or new shaft.
async function workAtNight (ctx, { danger = false } = {}) {
  const note = ctx.shared?.mineNightHold, dark = note && night(ctx)
  const branch = ctx.memory?.early?.mine?.branch
  const { stage, recovery, lootRecovery } = ctx.memory ?? {}
  // A reserve being replenished after a Nether loss uses the same
  // commissioned iron level. Leave an unfinished recovery untouched.
  const recovered = recovery?.at && recovery.at === ctx.memory?.lastDeath?.at && ctx.memory.lastDeath.mineDrops
  const refit = ironShift(ctx, branch)
  const gearing = !recovery && require('./mine-commissioning').refitDiamonds(ctx, branch?.request)
  if (!dark || note.round !== Math.floor(dark.clock.time / 24000) || !(refit || gearing || (stage === 'early' && !recovery)) ||
      !branch?.plan || branch.retiring || branch.capacityDestination || branch.homeCapacityPending ||
      (lootRecovery && !refit) || !ctx.minePorts || !live(ctx) ||
      !(ctx.runtime.raw()?.health >= 14) || !insideMine(ctx, branch)) return null
  const feet = ctx.getFeet(), bag = inventory(ctx), plan = branch.plan
  if (branch.vein) {
    if (!(gearing || refit) || !branch.vein.cut || danger || ctx.runtime.combatOwns?.()) return null
    const result = await require('./mine-veins').workVein(ctx, branch)
    return { phase: 'working', reason: `夜間に横穴の${refit ? '鉄' : 'ダイヤ'}回収と埋め戻しを進めます。`, result }
  }
  // A server correction may leave a descent suspended on a rung. A
  // surface hold must not strand it there. Keep the original destination
  // and let reachLayer re-check the ladder, feet and landing receipts.
  const intent = branch.intent
  if (feet && Math.floor(feet.x) === plan.shaft.ladder.x && Math.floor(feet.z) === plan.shaft.ladder.z &&
      intent?.kind === 'ladder_move' && intent.liveScope === scope(ctx) && intent.from?.y > intent.to?.y &&
      !danger && !branch.pendingAction && !ctx.runtime.combatOwns?.() && Array.isArray(ctx.runtime.hostiles?.())) {
    const rung = at(ctx, { x: Math.floor(feet.x), y: Math.floor(feet.y), z: Math.floor(feet.z) })
    const target = plan.shaft.landings.find(p => p.stand && p.stand.y < plan.shaft.topY - 1 && gap(p.stand, intent.to) < 0.01)
    if (!target || !branch.shaft.landings?.[target.layer] || !rung?.known || rung.name !== 'minecraft:ladder' ||
        (note.descentMisses ?? 0) >= 3) return null
    const reason = 'はしごの途中から降下を再開し、地下の踊り場に向かいます。'
    ctx.activity?.(reason)
    const result = await require('./mine-route').reachLayer(ctx, branch, target.layer)
    if (!live(ctx, intent.liveScope)) return null
    if (received(result)) delete ctx.shared.mineNightHold
    else note.descentMisses = (note.descentMisses ?? 0) + 1
    return { phase: 'working', reason, result }
  }
  const layer = plan.layers.find(row => Math.min(Math.abs(row.y - feet.y), Math.abs(row.y - 0.5 - feet.y)) < 0.12)
  if (!layer || !branch.shaft.landings?.[layer.id] || !branch.lobbyReady?.[layer.id] ||
      Math.floor(feet.x) === plan.shaft.ladder.x && Math.floor(feet.z) === plan.shaft.ladder.z) return null
  if (refit && (layer.id !== branch.request.layer || !bag?.items.some(i => i.count > 0 && /_sword$/.test(i.name)))) return null
  if (danger) {
    if (ctx.runtime.combatOwns?.() || !ctx.runtime.hostiles || branch.segmentTask) return null
    const stands = require('./mine-route').layerStands(ctx, plan, layer.id)
    const target = retreatTarget(feet, plan.shaft.ladder, stands, ctx.runtime.hostiles())
    if (!target) return null
    const reason = '夜間採掘を中断し、敵から離れるため坑道を戻っています。'
    ctx.activity?.(reason)
    return { phase: 'working', reason, result: await ctx.minePorts.walk(target) }
  }
  if (gearing) {
    if (!branch.segmentTask && !branch.pendingAction && !branch.intent && !note.stockChecked &&
        Array.isArray(ctx.runtime.hostiles?.()) && !require('../work-danger').hostileWithin(ctx, 10)) {
      note.stockChecked = true
      const before = scope(ctx)
      const gained = await require('./mine-trip-stock').tripStock(ctx, branch, layer.id)
      if (!live(ctx, before)) return null
      if (gained > 0) return { phase: 'working', reason: '夜間に同じ収納室で予備装備用の鉄を' + gained + '個受け取りました。' }
    }
    const arrows = await require('./mine-night-stock').nightArrows(ctx, branch, note, layer)
    if (arrows) return arrows
  }
  if (!recovery && require('./mine-commissioning').lightsInMine(ctx, branch.request)) {
    // The last torch can go into a section dug this night, after the supplies were last asked.
    if (!gearing && !branch.segmentTask && count(ctx, 'torch') < 4) branch.refillTorches = true
    const light = await require('./mine-light-refill').refill(ctx, branch, dark.phase.dayTime)
    if (light) return light
  }
  if (gearing && layer.id !== branch.request.layer) return null
  if (recovered) {
    const loot = require('./mine-loot')
    if (loot.mineLoot(ctx.memory, ctx.runtime)?.layer === layer.id) {
      const pickup = await loot.recoverMineLoot(ctx, ctx.memory)
      if (pickup) return pickup
    }
  }
  if (!branch.segmentTask && occupied(bag) > 32) return storeCargo(ctx, branch, layer.id, note, bag)
  if (refit && branch.resumedIron && dark.phase.dayTime < 23000 && !branch.request.delivered) {
    const result = await require('./mine-seam-finish').inspectResumedIron(ctx, branch)
    if (result) return { phase: 'working', reason: '夜間に施工した坑道から、鉄鉱石を回収しています。', result }
  }
  const progress = branch.progress?.[layer.id], cursor = progress?.cursor
  const step = Number.isInteger(cursor) && mineSteps(plan, { layer: layer.id })[cursor]
  // A finished layer has no next step to trigger the usual end-of-night
  // return. Walk back along this level before dawn without climbing out.
  if (!step && gearing && cursor === progress?.stepCount && dark.phase.dayTime >= 22500 && !branch.segmentTask &&
      !branch.intent && !branch.pendingAction && note.returned !== layer.id && Array.isArray(ctx.runtime.hostiles?.()) &&
      !ctx.runtime.combatOwns?.() && !require('../work-danger').hostileWithin(ctx, 10)) {
    const room = plan.storage.find(r => r.layer === layer.id)?.access?.from
    if (room && gap(feet, room) > 8) {
      note.returned = layer.id
      const reason = '夜間の鉱脈回収を終え、朝の帰還に向けて地下の収納室へ戻ります。'
      ctx.activity?.(reason)
      const result = await require('./mine-stock').reachStorage(ctx, branch, layer.id)
      return { phase: 'working', reason, result }
    }
  }
  if (!step || !['main', 'branch'].includes(step.kind) || branch.segmentTask && branch.segmentTask.stepId !== step.id) return null
  const key = [scope(ctx), plan.id, step.id, note.round].join('/')
  const prior = ctx.shared.mineNightSection
  if (prior?.key === key && prior.misses >= 5) return null
  const { stepLayer, remainingPickBlock } = require('./mine-controller')
  const cells = stepCells(plan, step)
  const guarded = ctx.runtime.hostiles?.()?.some(e => /creeper/.test(e.entityType) &&
      e.position && gap(e.position, cells.approach) < 12)
  const cave = !branch.segmentTask && !guarded && dark.phase.dayTime < 23000 && !enclosedSection(ctx, branch, cells)
  if ((gearing || refit) && cave) {
    const cut = await require('./mine-night-stock').nightCut(ctx, branch, note, layer, dark.phase.dayTime)
    if (cut) return cut
  }
  if (refit && !branch.segmentTask && (cave || branch.nightOven)) {
    const armor = await require('./mine-night-armor').nightArmor(ctx, branch, layer.id, note, dark.phase.dayTime)
    if (armor) return armor
  }
  if (!branch.segmentTask && (guarded || cave || dark.phase.dayTime >= 23000)) {
    const room = plan.storage.find(r => r.layer === layer.id)?.access?.from
    if (!room || !prior || note.returned === key || gap(feet, room) < 3) return null
    note.returned = key
    const reason = guarded ? '支線の先にクリーパーがいるため、坑道を戻り収納室へ退避します。'
      : cave ? '次の区間の床や壁が閉じていることを確認できないため、収納室へ戻ります。'
        : '夜間採掘を終え、地上へ戻る準備のため収納室へ向かいます。'
    ctx.activity?.(reason)
    const result = await require('./mine-stock').reachStorage(ctx, branch, layer.id)
    return { phase: 'working', reason, result }
  }
  if (!branch.segmentTask && (count(ctx, 'cobblestone_slab') < cells.floor.length || count(ctx, 'torch') < cells.torch.length ||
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
