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

function charge (items, sticks, pairCarried = false) {
  const logs = items.filter(i => /^minecraft:(?!stripped_).+_log$/.test(i.name) && i.count > 0)
    .sort((a, b) => b.count - a.count)
  const total = logs.reduce((s, i) => s + i.count, 0)
  const log = logs[0]
  const reserve = pairCarried ? 0 : 4
  const handles = pairCarried && sticks <= 2
  if (!log || total <= reserve || !handles && sticks <= 2) return null
  const max = Math.min(4, sticks + (handles ? 4 : 0) - 2, total - reserve, log.count)
  const planks = pairCarried ? Math.ceil(max / 1.5) + (handles ? 2 : 0) : 3
  const plank = items.find(i => /^minecraft:(?!warped_|crimson_).+_planks$/.test(i.name) && i.count >= planks)
  const amount = Math.min(max, total - reserve - (plank ? 0 : 1))
  if (amount < 1) return null
  const forFuel = logs.at(-1)
  return { input: log.name, amount, fuel: plank?.name, make: forFuel.name.replace(/_log$/, '_planks'), ...(handles && { handles }) }
}

// Only one advertised recipe can be used at a time. If either could
// be chosen, keep the normal stone reserve after the craft.
function furnaceMaterial (ctx) {
  const stone = count(ctx, 'cobblestone')
  if (stone >= 40) return 'cobblestone'
  if (stone < 8 && count(ctx, 'cobbled_deepslate') >= 40 && ctx.runtime.deepFurnaceRecipe?.() === true) return 'cobbled_deepslate'
  return null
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
  if (oven && !oven.received && oven.layer !== layer) return null
  const batches = Math.min(4, held('stick'), Math.max(held('coal'), held('charcoal')))
  const key = [before, branch.plan.id, layer, ctx.shared.mineNightHold?.round, held('torch'), held('charcoal'), held('furnace'), oven?.received].join('/')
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
  // Station recovery can be deferred while the furnace is hot or the
  // mining face is inaccessible. The charcoal already received is usable.
  // Persist that fact before consuming it so the next step never refuels.
  if (oven && held('charcoal') > 0 && !oven.received) {
    oven.received = true
    if (!await save(ctx, branch, before)) {
      delete oven.received
      return fail('木炭の受け取りを記録しています。')
    }
  }
  if (batches > 0 && held('torch') < 8 && (!oven || oven.received)) {
    const prior = held('torch')
    await house.craft('minecraft:torch', batches, null, { fitMaterials: true })
    if (!live(ctx, before)) return null
    if (held('torch') <= prior) return fail('坑道用の松明の作成結果を確認します。')
    if (held('torch') >= 8) delete branch.refillTorches
    delete ctx.shared.mineNightHold
    return done(`坑内で松明を${held('torch') - prior}本作りました。採掘の準備を続けます。`)
  }
  if (oven) {
    const p = oven.position
    // The workstation registry owns the block and any outstanding
    // recovery. Only retire the lighting job, never mark a pickup here.
    const finish = async (recovered, bookkeepingOnly = false) => {
      delete branch.torchOven
      if (!await save(ctx, branch, before)) {
        branch.torchOven = oven
        return fail('松明用の木炭作りの完了を記録します。')
      }
      const result = done(recovered ? '坑内で木炭を受け取り、かまどを回収しました。' : '木炭を受け取りました。かまどの回収は後に回します。')
      // A stale job on another level causes no inventory event to wait for.
      return bookkeepingOnly ? null : result
    }
    if (oven.layer !== layer || Math.hypot(feet.x - p.x - 0.5, feet.y - p.y, feet.z - p.z - 0.5) > 4) {
      return oven.received ? finish(false, true) : null
    }
    const b = at(ctx, p)
    if (oven.received && (!b?.known || b.name !== 'minecraft:furnace')) return finish(false, true)
    if (!b?.known) return null
    if (!/^minecraft:(?:lit_)?furnace$/.test(b.name)) {
      delete branch.torchOven
      await save(ctx, branch, before)
      return null
    }
    if (!oven.received) {
      if (!await save(ctx, branch, before)) return fail('木炭用のかまどの記録を確認します。')
      ctx.activity?.(`坑内で松明用の木炭を${oven.amount}個焼いています。`)
      await house.smelt(p, oven.input, oven.amount, oven.fuel, Math.ceil(oven.amount / 1.5), 'minecraft:charcoal', { waitBatch: oven.amount })
      if (!live(ctx, before)) return null
      if (!held('charcoal')) return fail('木炭の受け取りを確認します。')
      oven.received = true
      if (!await save(ctx, branch, before)) { delete oven.received; return fail('木炭の受け取りを記録しています。') }
    }
    const prior = held('furnace')
    const result = await ctx.operations.playerWorkstations.recoverAt(p, { signal: ctx.signal })
    if (!live(ctx, before)) return null
    return finish(result?.phase === 'completed' && held('furnace') > prior)
  }
  if (held('torch') >= 8) return null
  // The four logs normally held back are a chest pair. Once the pair
  // is actually in the bag a small batch can use those logs instead.
  const pair = held('chest') >= 2 && require('./mine-commissioning').refitDiamonds(ctx, branch.request)
  const load = charge(bag.items, held('stick')) ?? (pair && charge(bag.items, held('stick'), true))
  if (!load || dayTime >= 22000 || !digTool(bag.items, 'minecraft:stone') || held('coal') || held('charcoal')) return null
  if (!held('furnace') && !furnaceMaterial(ctx)) return null
  const table = createMineTable(ctx, actions)
  if (!table.ready(branch) || !(table.spots(branch.plan).length || table.wallStands(branch).length)) return null
  if (!load.fuel) {
    const prior = held(load.make)
    await house.craft(load.make, 1, null, { fitMaterials: true })
    if (!live(ctx, before)) return null
    return held(load.make) > prior ? done('坑内のかまどに使う板材を作りました。') : fail('燃料用の板材を確認します。')
  }
  if (load.handles) {
    const prior = held('stick')
    await house.craft('minecraft:stick', 1, null, { fitMaterials: true })
    if (!live(ctx, before)) return null
    return held('stick') > prior ? done('坑内で松明とツルハシ用の棒を作りました。') : fail('棒の受け取りを確認します。')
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

module.exports = { refill, charge, furnaceMaterial }
