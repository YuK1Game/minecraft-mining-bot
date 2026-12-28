'use strict'

const { at, count, live, inventory, scope, save } = require('./mine-common')
const { createMineTable } = require('./mine-table')
const { occupied } = require('./mine-carry')
const { insideMine } = require('./mine-location')
const { inHomeYard } = require('../station-yard')
const { wearCarried } = require('../dragon-wear')
const { digTool } = require('../dig-tool')

const chest = 'minecraft:iron_chestplate'
const worn = ctx => ctx.runtime.armor?.()?.worn?.find(p => /_chestplate$/.test(p?.name ?? ''))?.name
const working = reason => ({ phase: 'working', reason })

// During a refit, the next gallery may open into a cave. Spend the
// overnight stop on one piece of armour using only the ore, fuel and
// portable stations already here. Never replace the delivery order.
async function nightArmor (ctx, branch, layer, note, dayTime) {
  const before = scope(ctx), bag = inventory(ctx), house = ctx.minePorts?.house
  const state = ctx.memory?.recovery, feet = ctx.getFeet?.(), shaft = branch?.plan?.shaft?.ladder
  const oven = branch?.nightOven
  if (!ctx.shared?.expeditionStarterOnly || !state?.rearm || !state.lootChecked || require('../dragon-night').recoveryHoldsNight(ctx.memory, { feet }) ||
      !live(ctx, before) || !house?.craft || !house.smelt || !bag || !feet || !shaft || !insideMine(ctx, branch) ||
      branch.request?.resource !== 'raw_iron' || branch.request.layer !== layer || branch.vein ||
      branch.segmentTask || branch.intent || branch.pendingAction || !branch.lobbyReady?.[layer] ||
      inHomeYard(ctx) || !ctx.operations?.playerWorkstations?.recoverAt || !ctx.operations.armor?.equipBest ||
      ctx.runtime.armor?.()?.known !== true || (note.armorMisses ?? 0) >= 3 || occupied(bag) > 32 ||
      Math.hypot(feet.x - shaft.x, feet.z - shaft.z) > 12 || !(ctx.runtime.raw()?.health >= 16) ||
      ctx.runtime.combatOwns?.() || require('../work-danger').hostileWithin(ctx, 10)) return null
  const have = name => count(ctx, name)
  const left = Math.max(0, 8 - have('iron_ingot'))
  if (!oven && (worn(ctx) || !(dayTime < 20700))) return null
  const attempt = reason => {
    note.armorMisses = (note.armorMisses ?? 0) + 1
    ctx.log?.('採掘場: ' + reason)
    return working(reason)
  }
  if (have('iron_chestplate') && !oven) {
    await wearCarried(ctx)
    return live(ctx, before) && worn(ctx) === chest ? working('採掘場で鉄のチェストプレートの装着を確認しました。')
      : attempt('坑内で防具の装着を確認しています。')
  }
  const fuel = have('coal') ? 'minecraft:coal' : have('charcoal') ? 'minecraft:charcoal' : null
  const table = createMineTable(ctx, ctx.minePorts)
  if (!oven && (!table.ready(branch) || left && (have('raw_iron') < left || !fuel ||
      !digTool(bag.items, 'minecraft:stone') || !have('furnace') && have('cobblestone') < 24))) return null
  if (oven) {
    const p = oven.position
    if (oven.layer !== layer || !p || Math.hypot(feet.x - p.x - 0.5, feet.y - p.y, feet.z - p.z - 0.5) > 4) return null
    const block = at(ctx, p)
    if (!block?.known) return null
    if (!/^minecraft:(?:lit_)?furnace$/.test(block.name)) {
      delete branch.nightOven
      await save(ctx, branch, before)
      return null
    }
    if (left) {
      if (!await save(ctx, branch, before)) return attempt('精錬前にかまどの場所を保存しています。')
      const reason = '夜間は坑内のかまどで防具用の鉄を精錬しています。'
      ctx.activity?.(reason)
      await house.smelt(p, 'minecraft:raw_iron', left, fuel, 1, 'minecraft:iron_ingot', { waitBatch: 8, recoverColdIron: true })
      if (!live(ctx, before)) return null
      if (have('iron_ingot') <= 8 - left) return attempt('鉄の精錬結果を確認しています。' + (house.why?.() ?? ''))
      note.armorMisses = 0
      if (have('iron_ingot') < 8) return working(reason)
    }
    const out = await ctx.operations.playerWorkstations.recoverAt(p, { signal: ctx.signal })
    if (!live(ctx, before)) return null
    if (out?.phase !== 'completed' || !have('furnace')) return attempt('精錬後の空のかまどを回収しています。')
    delete branch.nightOven
    await save(ctx, branch, before)
    return working('鉄インゴットを8個以上確認し、空のかまどを回収しました。')
  }
  if (left && have('furnace')) {
    const out = await table.setFurnace(branch)
    if (!live(ctx, before)) return null
    if (!out?.placed) return attempt('坑道の壁でかまどを安全に置ける場所を確認します。')
    branch.nightOven = { layer, position: out.cell }
    if (!await save(ctx, branch, before)) return attempt('坑内のかまどの位置を保存します。')
    return working('坑内の壁に置いたかまどを確認しました。')
  }
  const output = left ? 'minecraft:furnace' : chest
  ctx.activity?.(left ? '坑道の作業台でかまどを作ります。' : '坑道の作業台で鉄のチェストプレートを作ります。')
  const bench = await table.set(branch)
  if (!live(ctx, before)) return null
  if (!bench?.cell) return attempt('坑内の作業台の位置を確認します。')
  const prior = have(output)
  try { await house.craft(output, 1, bench.cell) } finally {
    if (bench.placed && live(ctx, before)) await table.back()
  }
  if (!live(ctx, before)) return null
  // Automatic armour can move the new item before the bench is reclaimed.
  if (!left && worn(ctx) === chest) return working('採掘場で鉄のチェストプレートの装着を確認しました。')
  if (have(output) <= prior) return attempt('坑内での作成結果を確認しています。' + (house.why?.() ?? ''))
  note.armorMisses = 0
  if (!left) await wearCarried(ctx)
  return working(left ? '坑内でかまどを作りました。' : '坑内で鉄のチェストプレートを作りました。')
}

module.exports = { nightArmor }
