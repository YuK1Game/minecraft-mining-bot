'use strict'

// A deep gallery can have a bench, timber and stone but no coal. Keep
// the existing mineral request and make its torch refill on this level.
const { at, count, inventory, live, scope, save } = require('./mine-common')
const { createMineTable, levelOf } = require('./mine-table')
const { occupied } = require('./mine-carry')
const { insideMine } = require('./mine-location')
const { inHomeYard } = require('../station-yard')
const { hostileWithin } = require('../work-danger')
const { digTool } = require('../dig-tool')

const working = reason => ({ phase: 'working', reason })

function charge (items, sticks) {
  const logs = items.filter(i => /^minecraft:(?!stripped_).+_log$/.test(i.name) && i.count > 0)
    .sort((a, b) => b.count - a.count)
  const total = logs.reduce((s, i) => s + i.count, 0)
  const log = logs[0]
  if (!log || total < 5 || sticks <= 2) return null
  const plank = items.find(i => /^minecraft:(?!warped_|crimson_).+_planks$/.test(i.name) && i.count >= 3)
  const amount = Math.min(4, sticks - 2, total - 4 - (plank ? 0 : 1), log.count)
  if (amount < 1) return null
  const forFuel = logs.at(-1)
  return { input: log.name, amount, fuel: plank?.name, make: forFuel.name.replace(/_log$/, '_planks') }
}

async function refill (ctx, branch, dayTime) {
  const before = scope(ctx), bag = inventory(ctx), actions = ctx.minePorts, house = actions?.house
  const held = name => count(ctx, name), oven = branch.torchOven
  if (!ctx.shared?.expeditionStarterOnly || !branch.plan?.id || (!branch.refillTorches && !oven) ||
      branch.vein || branch.segmentTask || branch.intent || branch.retiring || branch.pendingAction || branch.nightOven ||
      !bag || !live(ctx, before) || !ctx.saveMine || !house?.craft || !house.smelt ||
      !ctx.operations?.playerWorkstations?.recoverAt || !insideMine(ctx, branch) || inHomeYard(ctx) ||
      !Array.isArray(ctx.runtime.hostiles?.()) || hostileWithin(ctx, 10) || ctx.runtime.combatOwns?.() ||
      !(ctx.runtime.raw()?.health >= 16) || occupied(bag) > 33) return null
  const feet = ctx.getFeet?.(), shaft = branch.plan.shaft?.ladder
  if (!feet || !shaft || Math.floor(feet.x) === shaft.x && Math.floor(feet.z) === shaft.z) return null
  const layer = branch.plan.layers.find(l => l.y === levelOf(feet))?.id
  if (!layer || !branch.lobbyReady?.[layer] || !branch.shaft?.landings?.[layer]) return null
  const key = [before, branch.plan.id, layer, ctx.shared.mineNightHold?.round, held('torch'), held('charcoal'), held('furnace')].join('/')
  const trial = ctx.shared.mineLightMisses
  if (trial?.key === key && trial.count >= 3) return null
  const fail = reason => {
    ctx.shared.mineLightMisses = { key, count: (trial?.key === key ? trial.count : 0) + 1 }
    ctx.log?.(`採掘場: ${reason}（${house.why?.() ?? '再確認'}）`)
    return working(reason)
  }
  const done = reason => {
    delete ctx.shared.mineLightMisses
    ctx.log?.('採掘場: ' + reason)
    return working(reason)
  }
  if (oven) {
    const p = oven.position
    if (layer !== oven.layer || Math.hypot(feet.x - p.x - 0.5, feet.y - p.y, feet.z - p.z - 0.5) > 4) return null
    const b = at(ctx, p)
    if (!b?.known) return null
    if (!/^minecraft:(?:lit_)?furnace$/.test(b.name)) {
      delete branch.torchOven
      await save(ctx, branch, before)
      return null
    }
    if (!held('charcoal')) {
      if (!await save(ctx, branch, before)) return fail('木炭用のかまどの記録を確認します。')
      ctx.activity?.(`坑内で松明用の木炭を${oven.amount}個焼いています。`)
      await house.smelt(p, oven.input, oven.amount, oven.fuel, Math.ceil(oven.amount / 1.5), 'minecraft:charcoal', { waitBatch: oven.amount })
      if (!live(ctx, before)) return null
      if (!held('charcoal')) return fail('木炭の受け取りを確認します。')
    }
    const prior = held('furnace')
    const result = await ctx.operations.playerWorkstations.recoverAt(p, { signal: ctx.signal })
    if (!live(ctx, before)) return null
    if (result?.phase !== 'completed' || held('furnace') <= prior) return fail('木炭を焼いたかまどを回収しています。')
    delete branch.torchOven
    await save(ctx, branch, before)
    return done('坑内で木炭を受け取り、かまどを回収しました。')
  }
  if (held('torch') >= 8) return null
  const batches = Math.min(4, held('stick'), Math.max(held('coal'), held('charcoal')))
  if (batches > 0) {
    const prior = held('torch')
    await house.craft('minecraft:torch', batches, null, { fitMaterials: true })
    if (!live(ctx, before)) return null
    if (held('torch') <= prior) return fail('坑道用の松明の作成結果を確認します。')
    if (held('torch') >= 8) delete branch.refillTorches
    delete ctx.shared.mineNightHold
    return done(`坑内で松明を${held('torch') - prior}本作りました。採掘の準備を続けます。`)
  }
  const load = charge(bag.items, held('stick'))
  if (!load || dayTime >= 22000 || !digTool(bag.items, 'minecraft:stone') ||
      !held('furnace') && held('cobblestone') < 40 || held('coal') || held('charcoal')) return null
  const table = createMineTable(ctx, actions)
  if (!table.ready(branch) || !(table.spots(branch.plan).length || table.wallStands(branch).length)) return null
  if (!load.fuel) {
    const prior = held(load.make)
    await house.craft(load.make, 1, null, { fitMaterials: true })
    if (!live(ctx, before)) return null
    return held(load.make) > prior ? done('坑内のかまどに使う板材を作りました。') : fail('燃料用の板材を確認します。')
  }
  if (!held('furnace')) {
    if (!held('crafting_table') && !table.near()) return null
    const bench = await table.set(branch)
    if (!live(ctx, before)) return null
    if (!bench?.cell) return fail('かまど用の作業台の位置を確認します。')
    try { await house.craft('minecraft:furnace', 1, bench.cell) } finally {
      if (bench.placed && live(ctx, before)) await table.back()
    }
    if (!live(ctx, before)) return null
    return held('furnace') ? done('坑道の作業台で木炭用のかまどを作りました。') : fail('かまどの作成結果を確認します。')
  }
  const placed = await table.setFurnace(branch)
  if (!live(ctx, before)) return null
  if (!placed?.placed) return fail('かまどを置く坑道の壁を確認します。')
  branch.torchOven = { layer, position: placed.cell, input: load.input, amount: load.amount, fuel: load.fuel }
  if (!await save(ctx, branch, before)) return fail('坑内のかまどの位置を記録しています。')
  return done('坑道の壁に木炭用のかまどを置きました。')
}

module.exports = { refill, charge }
