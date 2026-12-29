'use strict'

const { at, live, scope, count, inventory, received } = require('./mine-common')
const { bottomSlab } = require('./mine-observed')
const { mineSteps, stepCells } = require('./mine-geometry')
const { createMineTable } = require('./mine-table')
const { occupied } = require('./mine-carry')
const { hostileWithin } = require('../work-danger')
const { arrowBatch } = require('../dragon-supply-recipes')
const { end } = require('../dragon-supply-kit')

const target = new Map(end).get('arrow')

// An arrow order can be held at the mine exit with all three ingredients
// already in the bag. Never start another fetch or send the crew outside.
function nearbyWorkshop (ctx, branch, layer, table) {
  const feet = ctx.getFeet(), state = branch.progress?.[layer.id]
  if (!state?.cursor || !feet) return null
  const steps = mineSteps(branch.plan, { layer: layer.id })
  const candidates = []
  for (let i = 0; i < state.cursor; i++) {
    if (!['main', 'branch'].includes(steps[i]?.kind) || state.blocked?.some(s => i >= s.fromCursor && i < s.toCursor)) continue
    for (const { position: p } of stepCells(branch.plan, steps[i]).floor) {
      const stand = { x: p.x + 0.5, y: layer.y - 0.5, z: p.z + 0.5 }
      const distance = Math.hypot(feet.x - stand.x, feet.z - stand.z)
      if (distance > 14 || distance < 1 || !bottomSlab(at(ctx, p))) continue
      candidates.push({ stand, distance })
    }
  }
  return candidates.sort((a, b) => a.distance - b.distance).find(c => table.spots(branch.plan, c.stand).length)?.stand
}

async function nightArrows (ctx, branch, note, layer) {
  const held = name => count(ctx, name)
  const batch = Math.min(held('stick') - 2, arrowBatch(held, target))
  if (batch < 1 || branch.pendingAction || branch.intent || branch.vein || branch.segmentTask ||
      ctx.shared.mineFetch && !ctx.shared.mineFetch.done || occupied(inventory(ctx)) > 33 ||
      !ctx.minePorts?.house?.craft || !Array.isArray(ctx.runtime.hostiles?.()) ||
      hostileWithin(ctx, 10) || ctx.runtime.combatOwns?.() || ctx.runtime.raw()?.health < 16) return null
  const before = scope(ctx), arrows = held('arrow'), table = createMineTable(ctx, ctx.minePorts)
  const stamp = [before, branch.plan.id, layer.id, batch, arrows].join('/')
  if (note.arrows?.stamp === stamp && note.arrows.tries >= 3 || !table.ready(branch) ||
      !held('crafting_table') && !table.near()) return null
  note.arrows = { stamp, tries: note.arrows?.stamp === stamp ? note.arrows.tries + 1 : 1 }
  if (!table.near() && !table.spots(branch.plan).length && !table.wallStands(branch).length) {
    const stand = nearbyWorkshop(ctx, branch, layer, table)
    if (!stand) return null
    const reason = '矢を作るため、同じ階の作業台を置ける壁へ向かいます。'
    ctx.activity?.(reason)
    const moved = await require('./mine-route').walkLayer(ctx, branch, layer.id, stand)
    if (!live(ctx, before) || hostileWithin(ctx, 10) || ctx.runtime.combatOwns?.()) return null
    if (!received(moved)) return { phase: 'working', reason, result: moved }
  }
  const bench = await table.set(branch)
  if (!live(ctx, before) || !bench?.cell) return null
  try {
    if (arrowBatch(held, target) >= batch && held('stick') >= batch + 2 && !hostileWithin(ctx, 10)) {
      await ctx.minePorts.house.craft('minecraft:arrow', batch, bench.cell, { fitMaterials: true })
    }
  } finally {
    if (bench.placed && live(ctx, before)) await table.back()
  }
  if (!live(ctx, before)) return null
  const gained = held('arrow') - arrows
  const reason = gained > 0 ? '夜間に坑道の作業台で矢を' + gained + '本作りました。' : '坑道で作った矢の所持数を確認します。'
  ctx.log?.('採掘場: ' + reason)
  return { phase: 'working', reason }
}

// If the next ordinary section breaks into a cave, look for strictly
// enclosed diamond access from an existing, already commissioned line.
// No new surface exit, shaft or work order is started by this search.
async function nightCut (ctx, branch, note, layer, dayTime) {
  if (dayTime >= 22000 || note.checkedCuts || branch.intent || branch.pendingAction ||
      branch.segmentTask || branch.vein || branch.torchOven || branch.nightOven ||
      ctx.shared.mineFetch && !ctx.shared.mineFetch.done || !count(ctx, 'torch') ||
      require('./mine-veins').veinBrake(ctx).resting()) return null
  const before = scope(ctx), request = branch.request, plan = branch.plan
  const nearRoom = Math.hypot(ctx.getFeet().x - plan.shaft.ladder.x - 0.5, ctx.getFeet().z - plan.shaft.ladder.z - 0.5) <= 8
  const iron = request.resource === 'raw_iron'
  const levels = plan.layers.filter(l => l.id === layer.id || (!iron && nearRoom && l.y < layer.y && layer.y - l.y <= 48))
    .sort((a, b) => b.y - a.y)
  note.checkedCuts = true
  for (const level of levels) {
    await new Promise(resolve => setImmediate(resolve))
    if (!live(ctx, before) || branch.plan !== plan || branch.request !== request || !ctx.shared.mineNightHold) return null
    const chosen = require('./mine-sample-cut').findCut(ctx, branch, level.id)
    if (!chosen) continue
    if (await require('./mine-sculk').veinRisk(ctx, chosen)) continue
    if (!live(ctx, before) || branch.request !== request || !ctx.shared.mineNightHold) return null
    const reason = `夜間に完成済みの支線を通り、周囲の閉じた${iron ? '鉄' : 'ダイヤ'}鉱脈を採掘します。`
    const { reachLayer, walkLayer } = require('./mine-route')
    ctx.activity?.(reason)
    if (level.id !== layer.id) {
      const down = await reachLayer(ctx, branch, level.id)
      if (!live(ctx, before) || !received(down)) return { phase: 'working', reason, result: down }
    }
    if (ctx.runtime.combatOwns?.() || hostileWithin(ctx, 10)) return null
    const reached = await walkLayer(ctx, branch, level.id, chosen.stand)
    if (!live(ctx, before) || !received(reached)) return { phase: 'working', reason, result: reached }
    if (branch.request !== request || ctx.runtime.combatOwns?.() || hostileWithin(ctx, 10)) return null
    branch.request = { ...request, layer: level.id }
    const result = await require('./mine-veins').workVein(ctx, branch, chosen.cells)
    if (live(ctx, before) && !branch.vein) branch.request = request
    return { phase: 'working', reason, result }
  }
  return null
}

module.exports = { nightArrows, nightCut }
