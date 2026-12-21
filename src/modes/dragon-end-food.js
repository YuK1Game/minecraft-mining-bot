'use strict'

// A player stranded on the island with hunger below the regeneration
// threshold has no open exit. Use one enclosed water source and a rod,
// watching the bobber and verifying the catch in the real inventory.
const { cell, center, SIDES, distance, air, nextGround } = require('./dragon-end-terrain')
const { observedScope } = require('../movement/server-position-verifier')
const { receipt } = require('./stronghold/stand-receipt')
const { usableRod, ROD } = require('./fishing/fishing-ready')
const { findOwnHook, HOOK_TYPE, inventoryCounts, diffCatch, createBiteTracker } = require('./fishing/fishing-hook')
const { createAshoreWatch } = require('./fishing/fishing-ashore')
const water = b => b?.known && !b.extra?.length && /^minecraft:(?:flowing_)?water$/.test(b.name) &&
  (b.properties?.liquid_depth?.value ?? b.properties?.liquid_depth) === 0
const stone = b => b?.known === true && b.name === 'minecraft:end_stone' && b.boundingBox === 'block' &&
  !b.extra?.length && !b.protected && !b.protectionSource
const read = (get, p, dy = 0) => get(p.x, p.y + dy, p.z)
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const result = reason => ({ phase: 'working', reason })

function enclosed (get, q) {
  return stone(read(get, q, -1)) && SIDES.every(([dx, dz]) => stone(get(q.x + dx, q.y, q.z + dz))) &&
    [1, 2, 3].every(dy => air(read(get, q, dy)))
}

async function islandMeal (ctx, record, dig, danger = () => false) {
  const { runtime, getBlock, hands, operations } = ctx
  const scope = observedScope(runtime.mineState?.()), at = ctx.getFeet()
  if (!scope || !at || !runtime.mineConfirmPosition || !ctx.supplies?.waterAt || !operations?.interactions?.useDragonItem ||
      !operations.inventory?.equip || !ctx.shared || !ctx.cancelled || !hands?.walk || distance(at, { x: 0, z: 0 }) < 17 ||
      distance(at, { x: 0, z: 0 }) > 52) return null
  const rows = () => runtime.inventory()?.items ?? []
  const inventory = () => {
    const bag = runtime.inventory()
    return bag?.known === true && !bag.uncertain && !ctx.shared.inventoryUncertain ? bag : null
  }
  const actors = () => runtime.host().entities.snapshot({ kind: 'all' })
  const live = () => !ctx.cancelled() && !ctx.signal?.aborted && !runtime.combatOwns?.() && !!inventory() &&
    runtime.raw()?.dimension === 'end' && scope === observedScope(runtime.mineState())
  const safe = () => {
    const feet = ctx.getFeet()
    if (!live() || !feet || distance(feet, at) > 0.4 || Math.abs(feet.y - at.y) > 0.1) return false
    return !actors().some(a => {
      if (a.dimension !== 'end' || a.alive === false || !(a.kind === 'player' || a.hostile ||
          /:(?:ender_dragon|area_effect_cloud|dragon_fireball)$/.test(a.entityType))) return false
      return !a.position || a.positionKnown === false || Math.hypot(a.position.x - feet.x, a.position.y - feet.y, a.position.z - feet.z) < 15
    })
  }
  if (!live()) return null
  if (!rows().some(usableRod) || rows().filter(i => i.count > 0).length >= 36) return result('釣り竿と釣果の空き枠を確認します。')
  const here = cell(at)
  if (!stone(read(getBlock, here, -1)) || !air(read(getBlock, here)) || !air(read(getBlock, here, 1))) return result('釣り用の水場のまわりにエンドストーンの足場を探します。')
  let q = record.fishingWater
  if (!q) {
    if (!safe()) return result('水場での作業前に、接近した敵とブレスを警戒しています。')
    if (!rows().some(i => i.name === 'minecraft:water_bucket' && i.count === 1) ||
        !rows().some(i => /_pickaxe$/.test(i.name) && i.count && i.durabilityRemaining > 2)) return null
    q = SIDES.map(([dx, dz]) => ({ x: here.x + dx, y: here.y - 1, z: here.z + dz }))
      .find(p => stone(read(getBlock, p)) && enclosed(getBlock, p))
    if (!q) return result('水源の四方と底がエンドストーンになる場所を確認しています。')
    record.fishingWater = q
  }
  if (!enclosed(getBlock, q)) return null
  if (q.y !== here.y - 1 || Math.abs(here.x - q.x) + Math.abs(here.z - q.z) !== 1) {
    if (!water(read(getBlock, q))) return null
    const island = { x: 0, z: 0 }
    const avoid = p => distance(p, island) < 20 || danger(p)
    const banks = SIDES.map(([dx, dz]) => ({ x: q.x + dx, z: q.z + dz, y: q.y + 1 }))
      .filter(b => air(read(getBlock, b)) && air(read(getBlock, b, 1)) && !avoid(b))
      .sort((a, b) => distance(center(a), at) - distance(center(b), at))
    for (const b of banks) {
      const to = nextGround(getBlock, at, center(b), avoid)
      if (to && live() && await hands.walk(to)) return result('中央とブレスを避け、確認済みの釣り場へ戻ります。')
    }
    const theta = Math.atan2(at.z, at.x), angle = Math.atan2(q.z, q.x)
    for (const sign of [1, -1]) {
      const arc = theta + sign * Math.sign(Math.sin(angle - theta)) * 0.33
      const to = nextGround(getBlock, at, { x: 28 * Math.cos(arc), z: 28 * Math.sin(arc) }, avoid)
      if (to && live() && await hands.walk(to)) return result('島の水場へ向け、柱を迂回します。')
    }
    return null
  }
  if (!safe()) return result('水場での作業前に、接近した敵とブレスを警戒しています。')
  if (distance(at, center(here)) > 0.16) {
    await hands.walk(center(here))
    return result('島の水場の隣で足元を確認します。')
  }
  const proof = await receipt(ctx, scope, { radius: 0.14, operationId: 'end_food' })
  if (!proof?.valid() || !safe() || !enclosed(getBlock, q)) return result('水場の足元をサーバーに照会しています。')
  if (stone(read(getBlock, q))) {
    if (await dig(ctx, q, 'minecraft:end_stone')) return result('水を囲める場所に1マスだけ穴を掘ります。')
    return result('釣り用の穴を掘るツルハシと地面を確認します。')
  }
  if (air(read(getBlock, q))) {
    const used = await ctx.supplies.waterAt({ ...q, y: q.y - 1 }, { stay: true })
    return result(used?.done && water(read(getBlock, q)) && rows().some(i => i.name === 'minecraft:bucket' && i.count > 0)
      ? '島に釣り用の水源を作り、空のバケツを確認しました。' : '釣り用の水源とバケツの状態を確認しています。')
  }
  if (!water(read(getBlock, q))) return null
  const rod = rows().find(usableRod)
  if (!rod) return null
  const eq = await operations.inventory.equip(rod.slot)
  const slot = eq?.slot ?? rod.slot
  const ready = () => safe() && slot <= 8 && rows().some(i => i.slot === slot && usableRod(i)) &&
    enclosed(getBlock, q) && water(read(getBlock, q))
  if (!ready()) return null
  const before = inventoryCounts(inventory()), beforeIds = new Set(actors().filter(a => a.entityType === HOOK_TYPE).map(a => String(a.runtimeId)))
  if (!before || beforeIds.size) return null
  const use = operations.interactions.useDragonItem
  await use({ item: ROD, position: q, slot, beforeUse: ready })
  const tracker = createBiteTracker(), watch = createAshoreWatch(getBlock, Date.now)
  let hook = null, bite = false, ashore = false
  const start = Date.now()
  while (ready() && Date.now() - start < 45000) {
    const all = actors()
    if (!hook) hook = findOwnHook(all, { beforeIds, feet: at, water: q })
    if (!hook && Date.now() - start > 1800) break
    if (hook) {
      const current = all.find(a => a.runtimeId === hook.runtimeId && a.uniqueId === hook.uniqueId && a.alive !== false)
      if (!current) break
      if (tracker.observe(current).bite) { bite = true; break }
      if (watch(current)) { ashore = true; break }
    }
    await pause(80)
  }
  if (!live()) return null
  if (hook && actors().some(a => a.runtimeId === hook.runtimeId && a.uniqueId === hook.uniqueId && a.alive !== false) &&
      rows().some(i => i.slot === slot && usableRod(i))) await use({ item: ROD, position: null, slot })
  for (let i = 0; i < 20 && live() && bite; i++) {
    const gain = diffCatch(before, inventoryCounts(inventory()))
    if (gain.fish > 0) return result('エンドの水場で魚を釣り、持ち物の増加を確認しました。')
    await pause(100)
  }
  return result(ashore ? '浮きが岸に落ちたため、釣りの向きを調整します。' : '島の釣りで浮きと持ち物を再確認します。')
}

module.exports = { islandMeal, enclosed }
