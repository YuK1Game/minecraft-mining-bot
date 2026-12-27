'use strict'

const { home, count, homeCarryNeed } = require('./dragon-supply-kit')
const { ingredient } = require('./dragon-supply-recipes')
const { approachHome } = require('./dragon-early-home')
const { homeTarget, homeUse, same } = require('./dragon-home-use')
const { requestMine, beforeSurfaceSupply } = require('./mining/mine-controller')
const { serviceHomeFurnaces, furnaceWorkPending, reservedOutput } = require('./house/house-furnace-work')

const usesIron = name => (ingredient[name]?.iron_ingot ?? 0) > 0
const enabled = ctx => !!ctx.minePorts && ctx.runtime.raw()?.dimension === 'overworld'
const maxIron = home.reduce((total, [name, amount]) => total + 2 * amount * (ingredient[name]?.iron_ingot ?? 0), 0)
const waiting = reason => ({ done: false, reason })

function homeIronTarget (slots, inventory, worn) {
  return home.reduce((total, [name, amount]) => {
    if (!usesIron(name)) return total
    const reserveMissing = Math.max(0, amount - count(name, slots))
    const carryNeed = homeCarryNeed(name, amount, inventory, worn)
    const toCraft = Math.max(0, reserveMissing + carryNeed - count(name, inventory))
    return total + toCraft * ingredient[name].iron_ingot
  }, 0)
}

async function homeStation (ctx, name, options = {}) {
  const at = homeTarget(ctx, name, options).at
  if (!await approachHome(ctx, at, { open: true }) || ctx.cancelled()) {
    return waiting(`本拠点の${name === 'furnace' ? 'かまど' : '作業台'}へ戻っています。`)
  }
  const use = homeUse(ctx, name, options)
  if (!use.ok) return { ...waiting(use.reason), result: use.result }
  return same(at, use.at) ? { at } : waiting('本拠点の使える設備へ移ります。')
}

// The iron is smelted with charcoal, made of logs in the house's other furnace (the owner's rule, 2026-11-26 17:07
// JST: 「燃料は原木を木炭にしてから使ってください」). A charcoal smelts 8 items where a plank smelts 1.5; the planks
// only burn the logs into charcoal. null when the coal and charcoal held already cover `left` ingots.
async function charcoalFuel (ctx, left, ironOven, { held, house, acquire }) {
  const need = Math.ceil(left / 8), burning = held('coal') + held('charcoal')
  if (left <= 0 || burning >= need) return null
  const short = need - burning, plankFuel = Math.ceil(short * 2 / 3)
  if (held('planks') < plankFuel) return { ...await acquire('planks', plankFuel), done: false }
  if (held('log') < short) return { ...await acquire('log', short), done: false }
  const other = homeTarget(ctx, 'furnace', { spent: at => !!ironOven && same(at, ironOven) })
  const kiln = other.state === 'standing' ? other.at : ironOven
  if (!kiln) return waiting('木炭を焼く本拠点のかまどを確認します。')
  if (!await approachHome(ctx, kiln, { open: true }) || ctx.cancelled()) return waiting('木炭を焼く本拠点のかまどへ向かいます。')
  const items = ctx.runtime.inventory()?.items ?? []
  const log = items.find(item => /_log$/.test(item.name) && !/stripped_/.test(item.name) && item.count > 0)?.name
  const plank = items.find(item => /_planks$/.test(item.name) && item.count > 0)?.name
  if (!log || !plank) return waiting('木炭にする原木と板材を確認します。')
  house.reset()
  await house.smelt(kiln, log, short, plank, plankFuel, 'minecraft:charcoal', { wholeAmount: short, waitBatch: 8 })
  return waiting(`精錬の燃料に、原木を木炭にしています（木炭 ${held('charcoal')} / ${need}個）。` + (house.why() ? ' ' + house.why() : ''))
}

async function prepareIronWork (ctx, batch, { held, house, acquire }) {
  if (homeTarget(ctx, 'furnace').state !== 'standing') {
    const station = await homeStation(ctx, 'furnace')
    return station.at ? waiting('本拠点のかまどを確認しました。精錬を再開します。') : station
  }
  const fuel = () => ['coal', 'charcoal'].find(name => held(name) > 0)
  const out = await serviceHomeFurnaces(ctx, { input: 'minecraft:raw_iron', output: 'minecraft:iron_ingot',
    targetHeld: batch.target, requireWholeInput: true, fuel: () => fuel() ? `minecraft:${fuel()}` : null }, { house })
  if (!out.checked) return waiting(out.reason)
  // Queued inputs only suppress duplicate procurement. Only received bag
  // ingots can complete this stage and release the equipment/diamond gate.
  if (held('iron_ingot') >= batch.target) { delete batch.fuelTarget; return { done: true, reason: '携行用と予備用の鉄インゴットを持ち物で確認しました。' } }
  if (out.missingInput > 0) {
    batch.rawTarget = held('raw_iron') + out.missingInput
    return waiting(`かまどに残る原料を除き、鉄の原石を計${batch.rawTarget}個まで集めます。`)
  }
  if (out.cooking && !out.needsFuel || out.inserted > 0 || fuel()) return { ...waiting(out.reason), cooking: out.cooking }
  const need = Math.max(1, Math.ceil((batch.target - held('iron_ingot')) / 8) - held('coal'))
  const items = () => ctx.runtime.inventory()?.items ?? []
  const log = () => items().find(item => /_log$/.test(item.name) && !/stripped_/.test(item.name) && item.count > 0)?.name ?? 'minecraft:oak_log'
  const plank = () => items().find(item => /_planks$/.test(item.name) && item.count > 0)?.name ?? null
  const charcoal = await serviceHomeFurnaces(ctx, { input: log(), output: 'minecraft:charcoal', targetHeld: need, fuel: plank }, { house })
  if (!charcoal.checked) return waiting(charcoal.reason)
  if (charcoal.done) { delete batch.fuelTarget; return waiting('受信した木炭を使って鉄の精錬を続けます。') }
  if (charcoal.cooking && !charcoal.needsFuel || charcoal.inserted > 0) return { ...waiting(charcoal.reason), cooking: true }
  if (charcoal.missingInput > 0) return { ...await acquire('log', held('log') + charcoal.missingInput), done: false }
  const plankFuel = Math.max(1, Math.ceil(Math.min(8, need - held('charcoal')) * 2 / 3))
  if (held('planks') < plankFuel) return { ...await acquire('planks', plankFuel), done: false }
  return waiting('木炭を焼ける空きかまどと、残っている精錬材料を確認します。')
}

// An equipment trip can be back at the house for another supply before
// the entire kit's iron is mined. Use that load and the fuel on hand now.
// Keep the smaller batch across furnace visits. Its completion only lets the
// parent re-read the ingots and craft, it never certifies a piece of gear.
async function prepareTripIron (ctx, target, ports) {
  const state = ctx.memory?.early, mine = state?.mine?.branch
  const bag = ctx.runtime.inventory?.(), { held, house } = ports
  if (!state || mine?.segmentTask || mine?.vein || mine?.pendingAction || ctx.cancelled() ||
      !bag?.known || bag.uncertain || ctx.shared.inventoryUncertain || !ctx.saveMine ||
      typeof house?.visitFurnace !== 'function' || ctx.runtime.raw()?.dimension !== 'overworld' ||
      !require('./house/house-exit').inside(ctx.shared.playerHouse?.origin, ctx.getFeet?.())) return null
  // Reserving an oven for a new iron load changes the ore stock key.
  // Finish the ongoing fuel visit here first, without starting a new one.
  if (ctx.shared.mineCharcoal) {
    const fuel = await require('./mining/mine-charcoal').mineCharcoal(ctx, { house, inventory: () => ctx.runtime.inventory() }, 0)
    if (fuel || ctx.cancelled()) return { ...waiting(fuel?.detail ?? '松明用の木炭の受信を確認します。'), result: fuel }
  }
  if (mine?.refillTorches && furnaceWorkPending(ctx, 'minecraft:charcoal')) {
    // A reconnect can leave the order in the ovens but remove the
    // short-lived batch. Inspect and take output only, never add input.
    ctx.activity?.('坑道の補給に使う木炭を各かまどで確認します。')
    const sweep = await serviceHomeFurnaces(ctx, { input: 'minecraft:oak_log', output: 'minecraft:charcoal',
      targetHeld: 1, fuel: null, materialLimits: {} }, { house })
    if (!sweep.checked || ctx.cancelled()) return waiting(sweep.reason)
  }
  const carried = held('iron_ingot')
  // A plain smelt or an interrupted visit may have left output in a
  // different oven, not yet in the reserve ledger. Inspect the actual
  // windows once per visit before dispatching another iron order.
  if (require('./dragon-nether-armor').resupplying(ctx) && target > carried && !state.tripIron &&
      !reservedOutput(ctx, 'minecraft:iron_ingot') && !ctx.shared.mineFetch) {
    const now = (ctx.now ?? Date.now)(), prior = ctx.shared.netherIronInspection
    const life = require('./mining/mine-state').mineLiveScope(ctx.runtime.raw())
    if (life && !(prior?.life === life && now >= prior.at && now - prior.at < 60000)) {
      ctx.activity?.('本拠点の各かまどに残っている鉄を確認しています。')
      const swept = await serviceHomeFurnaces(ctx, { input: 'minecraft:raw_iron', output: 'minecraft:iron_ingot',
        targetHeld: target, fuel: null, materialLimits: {} }, { house })
      if (ctx.cancelled() || !swept.checked) return waiting(swept.reason)
      ctx.shared.netherIronInspection = { at: (ctx.now ?? Date.now)(), life }
      if (held('iron_ingot') > carried) return waiting(`かまどから鉄インゴットを${held('iron_ingot') - carried}個取り出しました。`)
    }
  }
  const reserved = reservedOutput(ctx, 'minecraft:iron_ingot')
  // An armor piece can be crafted between two furnace rounds. Stop
  // asking for the iron it consumed, but finish collecting the remainder.
  if (state.tripIron) state.tripIron.target = Math.min(state.tripIron.target, target, carried + reserved + held('raw_iron'))
  if (state.tripIron?.target <= carried || state.tripIron?.rawTarget) delete state.tripIron
  if (!state.tripIron) {
    const amount = Math.min(target - carried, reserved + Math.min(held('raw_iron'), (held('coal') + held('charcoal')) * 8))
    if (amount < 1) return null
    state.tripIron = { target: carried + amount }
  }
  const batch = state.tripIron
  ctx.activity?.(`拠点のかまどで盾と防具用の鉄を精錬しています（${carried}/${batch.target}）。`)
  const out = await prepareIronWork(ctx, batch, ports)
  if (ctx.cancelled()) return waiting('かまどの材料と鉄の所持数を確認します。')
  if (batch.rawTarget) { delete state.tripIron; return null }
  if (out.done) {
    delete state.tripIron
    return waiting(`盾と防具に使う鉄インゴットを${held('iron_ingot')}個確認しました。`)
  }
  if (!out.cooking) return out
  // Keep the retry contract through the outer craft. Otherwise every
  // continuation would reopen all three ovens before one recipe ticks.
  const reason = `拠点のかまどで盾と防具用の鉄を精錬しています（${held('iron_ingot')}/${batch.target}）。`
  return cookingWait(reason)
}

function cookingWait (reason) {
  return { ...waiting(reason), cooking: true, result: require('./return/return-result').blocked('KIT_IRON_COOKING', { kind: 'time', ms: 3000 }, { detail: reason }) }
}

async function prepareHomeIron (ctx, batch, { held, house, acquire }) {
  if (!Number.isSafeInteger(batch.target) || batch.target < 1 || batch.target > maxIron) {
    return { done: true, reason: '今の所持品と備蓄から鉄の必要数を計算し直します。' }
  }
  if (batch.rawTarget > 0) {
    const result = await requestMine(ctx, { resource: 'raw_iron', targetHeld: batch.rawTarget, requester: 'home_reserve' })
    if (!result.done || ctx.cancelled()) return result
    delete batch.rawTarget
    return waiting('携行用と予備用の鉄の原石を確保しました。本拠点で精錬します。')
  }
  const returning = await beforeSurfaceSupply(ctx)
  if (returning) return returning
  if (held('iron_ingot') >= batch.target) return { done: true, reason: '携行用と予備用に必要な鉄インゴットを確認しました。' }
  if (typeof house.visitFurnace === 'function') {
    const out = await prepareIronWork(ctx, batch, { held, house, acquire })
    if (!out.cooking || out.done || out.result || ctx.cancelled()) return out
    return cookingWait(`拠点のかまどで木炭と予備装備用の鉄を準備しています（鉄インゴット ${held('iron_ingot')}/${batch.target}）。`)
  }
  const leftNow = batch.target - held('iron_ingot')
  // Once the furnace reported no burning fuel and none was held, keep gathering
  // wood outside instead of walking back inside to the same empty furnace after
  // every search step (live 2026-11-26 00:36-00:55 JST: 18 min door/tree loop).
  if (batch.fuelTarget > 0) {
    const step = await charcoalFuel(ctx, leftNow, homeTarget(ctx, 'furnace').at, { held, house, acquire })
    if (step) return step
    delete batch.fuelTarget
  }

  const failure = at => ({ stage: 'reserve', target: [at.x, at.y, at.z].join(','), code: 'IRON_FURNACE_UNREAD' })
  // Both house furnaces spent hold the batch with its raw iron inside them; after a two-minute wait (dragon-home-use.js)
  // their failures are forgotten and they are tried again (live 2026-11-26 17:10-17:24 JST: 16/63 ingots, both furnaces
  // spent after unanswered open clicks, the batch waited for a change of supplies that the furnaces alone could bring).
  const spentAll = at => ctx.goal?.spent?.(failure(at)) === true
  const seen = homeTarget(ctx, 'furnace', { spent: spentAll })
  const now = (ctx.now ?? Date.now)()
  if (seen.state === 'spent' && now - (batch.spentAt ?? now) >= 120000) {
    const { placements } = require('./house/house-blueprint')
    for (const step of placements(ctx.shared.playerHouse.origin).filter(step => step.item === 'furnace')) ctx.goal?.forget?.(failure(step.position))
    delete batch.spentAt
  } else if (seen.state === 'spent') batch.spentAt ??= now
  else delete batch.spentAt
  const oven = await homeStation(ctx, 'furnace', { spent: spentAll })
  if (!oven.at) return oven
  const left = batch.target - held('iron_ingot')
  if (left <= 0) return { done: true, reason: '携行用と予備用に必要な鉄インゴットを確認しました。' }
  const fuel = ['coal', 'charcoal'].find(name => held(name) > 0)
  const fuelName = fuel && 'minecraft:' + fuel
  house.reset()
  await house.smelt(oven.at, 'minecraft:raw_iron', Math.min(64, left), fuelName,
    Math.ceil(left / 8), 'minecraft:iron_ingot', { wholeAmount: left, waitBatch: 8 })
  if (ctx.cancelled() || ctx.shared.inventoryUncertain || ctx.runtime.inventory()?.known !== true || ctx.runtime.inventory()?.uncertain) {
    return waiting('精錬後の持ち物を再受信します。')
  }
  const need = house.smeltNeed()
  if (need?.wholeInputMissing > 0) {
    batch.rawTarget = held('raw_iron') + need.wholeInputMissing
    return waiting(`携行用と予備用の鉄の原石を、採掘場で計${batch.rawTarget}個まで集めます。`)
  }
  if (held('iron_ingot') >= batch.target) return { done: true, reason: '携行用と予備用の鉄を本拠点で精錬しました。' }
  if (need?.fuel && !fuelName) {
    batch.fuelTarget = Math.ceil((batch.target - held('iron_ingot')) / 8)
    const step = await charcoalFuel(ctx, batch.target - held('iron_ingot'), oven.at, { held, house, acquire })
    if (step) return step
    delete batch.fuelTarget
    return waiting('木炭がそろったので、本拠点で鉄の精錬を続けます。')
  }
  if (!need && house.why()) ctx.goal?.fail?.(failure(oven.at), { paceMs: 20000 })
  return waiting(`本拠点で鉄を精錬しています（${held('iron_ingot')} / ${batch.target}個）。` + (house.why() ? ' ' + house.why() : ''))
}

module.exports = { enabled, usesIron, homeIronTarget, prepareHomeIron, prepareTripIron, homeStation }
