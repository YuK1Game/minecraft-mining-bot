'use strict'

const { placements } = require('./house-blueprint')
const { mineWorldScope, mineLiveScope, sameWorld } = require('../mining/mine-state')
const { fuelYield } = require('./house-furnace-visit')
const { approachHome } = require('../dragon-early-home')
const copy = value => structuredClone(value)
const key = at => [at.x, at.y, at.z].join(',')
const stopped = ctx => ctx.cancelled?.() || ctx.aborted?.() || ctx.signal?.aborted
const raw = ctx => {
  const state = ctx.runtime.mineState?.() ?? ctx.runtime.raw()
  const life = ctx.runtime.host?.()?.getLife?.()
  return life ? { ...state, lifecycle: life.connectionId === state.connectionId ? life : { deathId: null } } : state
}
const inventory = ctx => {
  const inv = ctx.getInventory?.() ?? ctx.runtime.inventory?.()
  return !ctx.shared?.inventoryUncertain && inv?.known === true && !inv.uncertain && Array.isArray(inv.items) ? inv : null
}
const outputOf = input => input === 'minecraft:raw_iron' ? 'minecraft:iron_ingot' : input === 'minecraft:cobblestone' ? 'minecraft:stone'
  : /^minecraft:(?!stripped_).+_log$/.test(input ?? '') ? 'minecraft:charcoal' : null
const outputTotal = (slots, output) => (outputOf(slots[0]?.name) === output ? slots[0].count : 0) + (slots[2]?.name === output ? slots[2].count : 0)
const connectionOf = live => { try { const parts = JSON.parse(live); return Array.isArray(parts) && parts.length === 8 ? JSON.stringify(parts.slice(0, 6)) : null } catch { return null } }
const bagCount = (ctx, name) => inventory(ctx)?.items.filter(row => row.name === name && row.count > 0).reduce((n, row) => n + row.count, 0) ?? 0
const save = async ctx => typeof ctx.saveMine === 'function' && await ctx.saveMine() === true
const reserve = (record, output) => {
  const slots = record.observed?.slots ?? [], input = slots[0], result = slots[2], intent = record.intent
  // Receipt-only input is a reservation until its exact slots are read again.
  return Math.max((outputOf(input?.name) === output ? input.count : 0) + (result?.name === output ? result.count : 0), record.minimum?.output === output ? record.minimum.count : 0) +
    (intent?.operation === 'input' && outputOf(intent.item) === output ? intent.count : 0)
}

function furnaceWorkPending (ctx, output) {
  const work = ctx.memory?.early?.furnaceWork
  if (!work || !Array.isArray(work.ovens) || !sameWorld(work.scope, mineWorldScope(raw(ctx)))) return false
  return work.ovens.some(record => reserve(record, output) > 0 || record.intent?.output === output)
}

// A procurement reservation, never equipment or completed ingots. Match
// both the world and the current kitchen before using the saved quantities.
function reservedOutput (ctx, output) {
  const work = ctx.memory?.early?.furnaceWork
  if (work?.version !== 1 || !Array.isArray(work.ovens) || !sameWorld(work.scope, mineWorldScope(raw(ctx)))) return 0
  const stations = homeFurnaces(ctx)
  if (!stations.length || stations.map(key).sort().join(';') !== work.stationKey ||
      work.ovens.length !== stations.length || !work.ovens.every(oven => oven.at) ||
      work.ovens.map(oven => key(oven.at)).sort().join(';') !== work.stationKey) return 0
  const amount = work.ovens.reduce((sum, oven) => sum + reserve(oven, output), 0)
  return Number.isSafeInteger(amount) && amount > 0 ? amount : 0
}

function homeFurnaces (ctx, origin = ctx.shared?.playerHouse?.origin ?? ctx.memory?.early?.waterguard?.origin) {
  if (!origin) return []
  return placements(origin).filter(step => step.item === 'furnace').slice(0, 3).map(step => copy(step.position))
}

// The durable ledger records production in the world, never inventory. One
// sweep checks every base furnace before deciding how much more raw material
// to procure. A bounded input batch (8 per oven) leaves the action free for
// construction, storage and crafting nearby while the world does the cooking.
async function serviceHomeFurnaces (ctx, request, { house = ctx.house, stations = homeFurnaces(ctx), approach = at => approachHome(ctx, at, { open: true }) } = {}) {
  const waiting = (reason, extra = {}) => ({ checked: false, done: false, cooking: false, produced: 0, ...extra, reason })
  const current = raw(ctx), scope = mineWorldScope(current), live = mineLiveScope(current)
  if (!scope || !live || stopped(ctx) || !inventory(ctx)) return waiting('かまど作業の接続・生存・所持品の受信を確認します。')
  if (typeof house?.visitFurnace !== 'function' || !stations.length || stations.length > 3 || !Number.isSafeInteger(request.targetHeld) || request.targetHeld < 1 || request.targetHeld > 2304 || outputOf(request.input) !== request.output) return waiting('本拠点のかまどと加工する材料を確認します。')
  const early = ctx.memory.early ??= {}, stationKey = stations.map(key).sort().join(';')
  let work = early.furnaceWork
  if (work && (!sameWorld(work.scope, scope) || work.stationKey !== stationKey)) return waiting('前の拠点のかまどに残した材料を照合してから、設備を切り替えます。')
  if (!work) work = early.furnaceWork = { version: 1, scope, stationKey, live, round: 1, cursor: 0, filling: false, ovens: stations.map(at => ({ at: copy(at) })) }
  if (work.version !== 1 || !Array.isArray(work.ovens) || work.ovens.length !== stations.length) return waiting('保存済みのかまど作業を確認します。')
  if (work.live !== live) {
    work.live = live; work.round++; work.cursor = 0; work.filling = false
    for (const record of work.ovens) { delete record.seenRound; delete record.live }
  }
  const active = () => !stopped(ctx) && inventory(ctx) && mineLiveScope(raw(ctx)) === live
  const limit = name => {
    const limits = typeof request.materialLimits === 'function' ? request.materialLimits() : request.materialLimits
    return limits ? Math.max(0, limits[name] ?? 0) : Infinity
  }
  const pending = () => work.ovens.reduce((n, record) => n + reserve(record, request.output), 0)
  const inputHeld = () => (inventory(ctx)?.items ?? []).filter(row => outputOf(row.name) === request.output).reduce((n, row) => n + Math.min(row.count, limit(row.name)), 0)
  const recoveryOven = () => {
    const present = work.ovens.filter(record => !record.absent && record.observed)
    if (present.some(record => record.observed.slots[0].count === 0 || outputOf(record.observed.slots[0].name) === request.output && (request.output === 'minecraft:charcoal' || record.observed.slots[0].count < 8))) return null
    return present.find(record => outputOf(record.observed.slots[0].name) && outputOf(record.observed.slots[0].name) !== request.output && record.observed.slots[1].count === 0 && record.observed.progress.burnTicksRemaining === 0) ?? null
  }
  const canFill = () => {
    const left = Math.max(0, request.targetHeld - bagCount(ctx, request.output) - pending())
    const fuel = typeof request.fuel === 'function' ? request.fuel() : request.fuel
    const carriedFuel = Math.min(bagCount(ctx, fuel), limit(fuel)) > 0
    if (left > 0 && inputHeld() > 0 && carriedFuel && recoveryOven()) return true
    return work.ovens.some(record => {
      const seen = record.observed, input = seen?.slots[0]
      if (!seen || input.count > 0 && outputOf(input.name) !== request.output) return false
      const burning = seen.slots[1].count > 0 || seen.progress.burnTicksRemaining > 0
      return input.count > 0 && !burning && carriedFuel || input.count < 8 && left > 0 && inputHeld() > 0 && (!request.requireWholeInput || left <= inputHeld()) && (burning || carriedFuel)
    })
  }
  let produced = 0, inserted = 0, changed = false, visited = 0, finished = false
  for (; visited < stations.length * 2 && !finished && active(); visited++) {
    const record = work.ovens[work.cursor]
    const advance = () => {
      work.cursor = (work.cursor + 1) % work.ovens.length
      if (work.cursor === 0) {
        if (work.filling) finished = true
        else { work.filling = canFill(); finished = !work.filling }
      }
    }
    const block = ctx.getBlock?.(record.at.x, record.at.y, record.at.z)
    if (block?.known !== true) return waiting('かまどの位置のブロック受信を確認します。', { produced, changed })
    if (!/^minecraft:(?:lit_)?furnace$/.test(block.name ?? '')) {
      if (record.intent) return waiting('操作途中のかまどが見つからないため、移動結果を再確認します。', { produced, changed })
      // A received absent facility is different from an unread furnace. Its
      // old contents are no longer reserved, but no item is credited to us.
      delete record.observed; delete record.minimum; record.absent = true; record.seenRound = work.round; record.live = live; advance()
      if (!await save(ctx)) return waiting('かまどの設備記録を保存します。', { produced, changed })
      continue
    }
    if (!await approach(record.at) || !active()) return waiting('本拠点の次のかまどへ移動しています。', { produced, changed })
    const observed = async seen => {
      if (!active()) return false
      const intent = record.intent
      // A death does not replace the transport. An unresolved packet from the
      // previous life on the same connection still requires matching evidence.
      if (intent && !connectionOf(intent.live)) return false
      const sameConnection = intent && connectionOf(intent.live) === connectionOf(live)
      if (intent && !intent.receipt && sameConnection) {
        const delta = bagCount(ctx, intent.item) - intent.held
        const old = intent.observed.slots, slots = seen.slots
        const quantity = state => (state[0]?.name === intent.item ? state[0].count : 0) + (state[2]?.name === outputOf(intent.item) ? state[2].count : 0)
        const reconciled = intent.operation === 'input' ? delta === -intent.count && quantity(slots) === quantity(old) + intent.count
          : intent.operation === 'fuel' ? delta === -intent.count && (slots[1]?.name === intent.item && slots[1].count > 0 || seen.progress.burnTicksRemaining > 0)
            : intent.operation === 'take_input' ? delta === intent.count && slots[0].count === old[0].count - intent.count
              : delta === intent.count && outputTotal(slots, intent.item) === outputTotal(old, intent.item) - intent.count
        if (!reconciled) return false
        record.lastReceipt = { operation: intent.operation, item: intent.item, count: intent.count, reconciled: true }
      }
      // A new connection cannot deliver an old queued request. Re-opened
      // exact slots and authoritative inventory replace that old intention;
      // this is revalidation, never a fabricated production receipt.
      if (intent?.receipt) record.lastReceipt = copy(intent.receipt)
      // An ingredient response may already report one item consumed while its
      // output-slot update is still in flight. Keep the confirmed conversion
      // reserved until the next complete fresh window snapshot, not as loot.
      if (seen.freshOpen) delete record.minimum
      else if (intent?.receipt) {
        const output = intent.operation === 'take' ? intent.item : outputOf(intent.item)
        if (output && intent.operation !== 'fuel') {
          const before = Math.max(outputTotal(intent.observed.slots, output), record.minimum?.output === output ? record.minimum.count : 0)
          record.minimum = { output, count: Math.max(0, before + (intent.operation === 'input' ? intent.count : -intent.count)) }
        }
      }
      delete record.intent; delete record.absent
      record.observed = copy(seen); record.live = live; record.seenRound = work.round
      return save(ctx)
    }
    const out = await house.visitFurnace(record.at, {
      output: request.output, materialLimits: request.materialLimits, observe: observed,
      beforeTransfer: async info => {
        if (!active() || record.intent) return false
        record.intent = { ...copy(info), output: request.output, live }
        if (await save(ctx) && active()) return true
        // Nothing was sent when the durable intent could not be saved.
        delete record.intent
        return false
      },
      afterTransfer: async receipt => {
        if (receipt?.serverConfirmed === true) {
          if (!record.intent) return false
          record.intent.receipt = copy(receipt)
        } else if (receipt?.retrySafe === true) delete record.intent
        else return false
        return save(ctx)
      },
      plan: seen => {
        if (!active()) return null
        const input = seen.slots[0]
        // Read all ovens once before adding inputs; this also discovers old
        // cooks made before the ledger existed and prevents duplicate mining.
        if (!work.filling || !work.ovens.every(record => record.live === live && record.seenRound === work.round)) return null
        const left = Math.max(0, request.targetHeld - bagCount(ctx, request.output) - pending())
        if (request.requireWholeInput && left > inputHeld()) return null
        const fuel = typeof request.fuel === 'function' ? request.fuel() : request.fuel
        const recoverInput = left > 0 && inputHeld() > 0 && Math.min(bagCount(ctx, fuel), limit(fuel)) > 0 && recoveryOven() === record
        if (input.count > 0 && outputOf(input.name) !== request.output && !recoverInput) return null
        const already = recoverInput ? 0 : input.count
        return { input: already ? input.name : request.input, amount: Math.min(8 - already, left), fuel, recoverInput,
          fuelCount: Math.ceil(Math.max(already, Math.min(8, left)) / (fuelYield(fuel) || 8)) }
      }
    })
    produced += out.produced; inserted += out.inserted; changed ||= out.changed
    if (!out.checked || !active()) return waiting(out.reason ?? 'かまどの移動結果と所持品を再受信します。', { produced, inserted, changed })
    advance()
    if (!await save(ctx)) return waiting('かまどの作業位置を保存します。', { produced, inserted, changed })
  }
  if (!active()) return waiting('かまど作業を中断しました。', { produced, inserted, changed })
  const checked = finished && work.ovens.every(record => record.live === live && record.seenRound === work.round)
  const held = bagCount(ctx, request.output), reserved = pending()
  const missingInput = checked ? Math.max(0, request.targetHeld - held - reserved - inputHeld()) : null
  const needsFuel = checked && work.ovens.some(record => outputOf(record.observed?.slots[0]?.name) === request.output && record.observed.slots[0].count > 0 && record.observed.slots[1].count === 0 && !(record.observed.progress.burnTicksRemaining > 0))
  // A complete sweep starts a new one next dispatch. No time interval changes
  // these counts; only subsequent exact-slot receipts do.
  if (checked) { work.round++; work.cursor = 0; work.filling = false }
  if (!await save(ctx)) return waiting('かまどの資材予約を保存します。', { produced, inserted, changed })
  return { checked, done: held >= request.targetHeld, produced, inserted, changed, reserved, missingInput, needsFuel,
    cooking: reserved > 0, reason: reserved > 0 ? '本拠点のかまどで精錬を続けながら、手持ちでできる拠点作業を進めます。' : 'かまどの受信済み材料・燃料・出力を確認しました。' }
}

const furnaceLife = ctx => mineLiveScope(raw(ctx))
module.exports = { serviceHomeFurnaces, furnaceWorkPending, reservedOutput, homeFurnaces, outputOf, furnaceLife }
