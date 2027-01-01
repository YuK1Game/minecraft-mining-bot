'use strict'

const { fuelYield, queuedCapacity } = require('./house-furnace-visit')

// The last plank may run out after one chop in a three-chop load. Budget
// only the additional fuel for the received input, never replace a different
// fuel or treat heat as output. A recipe takes 200 server ticks.
function fuelShortfall (view, fuel, maximum) {
  const at = index => view?.slots?.find(row => row.slot === index)
  const input = at(0), queued = at(1), ticks = view?.progress?.burnTicksRemaining
  if (!input?.count || !queued || queued.count > 0 && queued.name !== fuel) return 0
  const unit = fuelYield(fuel) * 200
  if (!unit || !Number.isSafeInteger(ticks) || ticks < 0) return queued.count || ticks > 0 ? 0 : maximum
  const cooked = view.progress.cookTicks
  const partial = Number.isInteger(cooked) && cooked > 0 && cooked < 200 ? cooked : 0
  return Math.max(0, Math.min(maximum, Math.ceil((input.count * 200 - partial - ticks) / unit) - queued.count))
}

// Reconcile the received furnace before asking for more supplies. An interrupted
// cook can leave any of its three slots occupied, or fuel already burning. The
// inventory increase is the result; putting an item in is not a finished cook.
function createHouseSmelt ({ operations, items, count, inventoryReady, until, patient, close, refused, disposed }) {
  const furnace = operations.furnace
  const snapshot = () => furnace?.snapshot?.()
  const held = index => snapshot()?.slots?.find(slot => slot.slot === index)
  const stack = name => items().find(item => item?.name === name && item.count > 0)
  const ready = () => !disposed() && inventoryReady() && snapshot()?.contentsKnown === true
  // Whole recipes the received heat and the fuel lying in the slot still cook. Infinity: a fuel of unknown yield.
  const cookable = () => {
    const queued = held(1), heat = snapshot()?.progress?.burnTicksRemaining
    const unit = queued?.count > 0 ? fuelYield(queued.name) : 0
    if (queued?.count > 0 && !unit) return Infinity
    const ticks = snapshot()?.progress?.cookTicks
    const partial = held(0)?.count > 0 && Number.isInteger(ticks) && ticks > 0 && ticks < 200 ? ticks : 0
    return Math.floor(((Number.isSafeInteger(heat) && heat > 0 ? heat : 0) + partial) / 200 + unit * (queued?.count ?? 0))
  }
  const burning = () => held(1)?.count > 0 || snapshot()?.progress?.burnTicksRemaining > 0
  let needed = null

  async function run (at, request) {
    needed = null
    // Unknown rows cannot establish the before-count. Learning already owned
    // food while opening the furnace is not the result of this cook.
    if (disposed() || !inventoryReady()) {
      if (!disposed()) refused(new Error('持ち物の受信を確認できません'))
      return { checked: false, produced: 0, needed }
    }
    const accepts = request.accepts ?? (name => name === request.output)
    const before = count(accepts)
    let checked = false, taken = 0
    const work = async () => {
      if (disposed()) return
      await patient(() => operations.interactions.openFurnace(at))
      if (!await until(ready, 4000) || !ready()) throw new Error(inventoryReady() ? 'かまどの3枠の受信を確認できません' : '持ち物の受信を確認できません')
      checked = true
      if (request.queuedOnly) {
        const view = snapshot(), pos = view?.window?.coordinates ?? view?.window?.position
        if (view.needsOpen || view.busy || view.waitingOutput || view.inventoryUncertain ||
            !pos || pos.x !== at.x || pos.y !== at.y || pos.z !== at.z ||
            ![0, 1, 2].every(i => held(i)?.known === true) ||
            held(0).count !== 0 || held(0).name || held(2).count !== 0 || held(2).name ||
            !(request.amount > 0 && queuedCapacity(held(1)) >= request.amount)) return
      }
      // A recently used field furnace may still be hot. A lit block alone is not proof:
      // re-read this exact window, never touch other contents, and reserve two seconds
      // for the transfer before budgeting 200 server ticks per item.
      if (request.heatOnly) {
        await until(() => !ready() || snapshot()?.progress?.burnTicksRemaining != null, 1000)
        const view = snapshot(), pos = view?.window?.coordinates ?? view?.window?.position
        const ticks = view?.progress?.burnTicksRemaining
        if (!ready() || view.needsOpen || view.busy || view.waitingOutput || view.inventoryUncertain || !Number.isSafeInteger(ticks) ||
            !pos || pos.x !== at.x || pos.y !== at.y || pos.z !== at.z ||
            ![0, 1, 2].every(index => view.slots?.some(slot => slot.slot === index && slot.known === true && slot.count === 0 && !slot.name))) return
        request.amount = Math.min(request.amount, Math.floor((ticks - 40) / 200))
        if (request.amount < 1) return
      }
      const previous = held(0)
      if (request.recoverColdIron && (previous?.count > 0 && previous.name !== request.input ||
          held(2)?.count > 0 && held(2).name !== request.output)) {
        needed = { input: request.amount, fuel: !burning(), occupied: true }
        return
      }
      const input = request.resume ? request.outputOf(previous?.name) && previous.name : request.input
      const output = request.resume ? request.outputOf(input) : request.output
      const amount = request.resume ? Math.min(3, previous?.count ?? 0) : request.amount
      // A resume only handles the requested kind of leftovers. It does not turn
      // a food inspection into a new ore cook or insert another stack of meat.
      if (request.resume && !input && !accepts(held(2)?.name)) return
      const take = async () => {
        if (!ready()) return
        const result = { ...held(2) }
        if (result?.count > 0) {
          await furnace.takeOutput({ count: result.count, expectedName: result.name })
          if (accepts(result.name)) taken += result.count
        }
      }
      await take()
      if (!ready()) return
      // A ready result can satisfy the entire request without input or fuel.
      const left = Math.max(0, amount - (count(accepts) - before))
      if (!input || !left) return
      const remaining = held(0)
      const other = remaining?.count > 0 && remaining.name !== input ? remaining : null
      const already = !other && remaining?.name === input ? remaining.count : 0
      if (request.wholeAmount) {
        // A home equipment batch may span more than one furnace stack. Count
        // received iron already in this furnace before requesting more ore.
        const outputNow = held(2)
        const cooked = accepts(outputNow?.name) ? outputNow.count : 0
        const supplied = count(accepts) - before + cooked + already + count(name => name === input)
        const missing = Math.max(0, request.wholeAmount - supplied)
        if (missing) { needed = { input: missing, wholeInputMissing: missing, fuel: !burning() }; return }
      }
      const wanted = Math.max(0, left - already)
      const carried = request.resume ? null : stack(input)
      // The field furnace is also needed to make charcoal. Do not leave
      // a cold load in it and ask the mine for the same ore a second time.
      if (request.recoverColdIron && input === 'minecraft:raw_iron' && already > 0 && !stack(request.fuel) &&
          typeof furnace.takeInput === 'function' && !burning()) {
        await until(() => !ready() || snapshot()?.progress?.burnTicksRemaining != null, 1000)
        const current = snapshot(), pos = current?.window?.coordinates
        if (!ready() || !pos || pos.x !== at.x || pos.y !== at.y || pos.z !== at.z || current.needsOpen ||
            current.inventoryUncertain || current.busy || current.waitingOutput ||
            ![0, 1, 2].every(i => held(i)?.known === true) || held(0).name !== input || held(0).count !== already ||
            held(1).count !== 0 || held(2).count !== 0) return
        // A reopened window can omit its burn property. Protect its
        // contents and get fuel elsewhere instead of assuming it is cold.
        if (current.progress?.burnTicksRemaining !== 0) {
          needed = { input: 0, fuel: true, reservedIron: already }
          return
        }
        const was = count(name => name === input)
        const receipt = await furnace.takeInput({ count: already, expectedName: input })
        if (receipt?.phase !== 'completed' || receipt.serverConfirmed !== true ||
            !await until(() => !ready() || count(name => name === input) >= was + already, 3000) ||
            !ready() || held(0)?.count !== 0 || count(name => name === input) < was + already) return
        needed = { input: 0, fuel: true, recovered: already }
        return
      }
      const limit = name => {
        const limits = typeof request.materialLimits === 'function' ? request.materialLimits() : request.materialLimits
        return limits ? limits[name] ?? 0 : Infinity
      }
      const insert = Math.min(wanted, carried?.count ?? 0, limit(input))
      needed = { input: request.resume ? 0 : Math.max(0, wanted - insert), fuel: !burning() }
      if (!(other || already > 0 || insert > 0)) return
      // Keep raw items in hand when nothing can burn. On the next look the
      // planner can fetch fuel without mistaking a deposited input for no meat.
      const fuel = limit(request.fuel) > 0 && stack(request.fuel)
      if (!burning() && !fuel) return
      // With none of our fuel to add, only what the furnace's own heat cooks goes in; the rest stays in the bag. Live
      // 2027-01-01 18:09:43-18:16:04 JST: 24 raw iron went in on heat for three, two waits of 180 s passed for the other
      // 21, the charcoal for them could not be burnt in the occupied furnace, and the Bot left 17 of them there.
      let load = insert, budget = Infinity
      if (!fuel && !other) {
        await until(() => !ready() || Number.isSafeInteger(snapshot()?.progress?.burnTicksRemaining), 1000)
        if (!ready()) return
        budget = cookable()
        load = Math.min(insert, Math.max(0, budget - already))
        if (load < 1 && !(already > 0)) { needed.fuel = true; return }
      }
      if (load > 0 && !other && ready()) await furnace.putInput(carried.slot, load)
      if (!ready()) return
      let refuelled = false
      if (!request.heatOnly && request.fuel) {
        // The last plank can still occupy the slot when the input transfer
        // arrives. The first heat property can arrive later, even when
        // the queued wood and the planned refill are the same material.
        // Wait for the ignition receipt before budgeting a short load.
        const queued = held(1), heat = snapshot()?.progress?.burnTicksRemaining
        const matching = queued?.name === request.fuel
        if (fuel && queued?.count > 0 && fuelYield(queued.name) > 0 && !(heat > 0) &&
            held(0)?.count > queued.count * fuelYield(queued.name) &&
            (matching ? !Number.isSafeInteger(heat) : queued.count === 1)) {
          await until(() => !ready() || (matching
            ? Number.isSafeInteger(snapshot()?.progress?.burnTicksRemaining)
            : held(1)?.count === 0), 1000)
          if (!ready()) return
        }
        const supply = stack(request.fuel)
        const fuelCount = fuelShortfall(snapshot(), request.fuel, Math.min(request.fuelCount, supply?.count ?? 0, limit(request.fuel)))
        if (supply && fuelCount > 0) {
          await furnace.putFuel(supply.slot, fuelCount)
          refuelled = true
        }
      }
      if (!ready()) return
      if (other) {
        // No longer than the heat and fuel there can cook for.
        await until(() => !ready() || Number.isSafeInteger(snapshot()?.progress?.burnTicksRemaining), 1000)
        await until(() => !ready() || !(held(0)?.count > 0), Math.min(180000, Math.min(other.count, Math.max(1, cookable())) * 11000 + 5000))
        if (ready()) refused(new Error(held(0)?.count > 0 ? `かまどに残っている ${other.name} の調理が終わりません` : `かまどに残っていた ${other.name} を先に焼きました`))
      } else {
        let expected = Math.min(left, already + load, Math.max(1, budget), request.waitBatch ?? Infinity)
        // The previous charge may finish only part of a resumed load.
        // The heat limits the wait, never the evidence for a result.
        const { burnTicksRemaining: heat, cookTicks: ticks } = snapshot()?.progress ?? {}
        if (!refuelled && held(1)?.known === true && held(1).count === 0 &&
            Number.isInteger(heat) && heat > 0) {
          const partial = Number.isInteger(ticks) && ticks >= 0 && ticks < 200 ? ticks : 0
          const available = Math.floor((heat + partial) / 200)
          expected = Math.min(expected, Math.max(1, available))
        }
        try { await furnace.waitOutput(output, expected, { timeoutMs: Math.min(180000, expected * 11000 + 5000) }) } catch (error) { if (!disposed()) refused(error) }
      }
      await take()
      if (ready()) {
        // The caller adds the missing amount to its actual inventory.
        // Clearing a different load leaves the entire requested input in
        // the bag. An interrupted transfer may also leave part of it there.
        const inBag = Math.min(count(name => name === input), limit(input))
        const inOven = held(0)?.name === input ? held(0).count : 0
        needed = { input: Math.max(0, amount - (count(accepts) - before) - inOven - inBag), fuel: held(0)?.count > 0 && !burning() }
      }
      if (ready() && request.recoverColdIron && held(0)?.name === input && held(0).count > 0) {
        if (burning()) needed.cookingIron = held(0).count
        else needed.reservedIron = held(0).count
      }
    }
    try { await work() } catch (error) { if (!disposed()) refused(error) } finally { close() }
    if (taken) await until(() => disposed() || inventoryReady() && count(accepts) > before, 3000)
    return { checked, produced: inventoryReady() ? Math.max(0, Math.min(taken, count(accepts) - before)) : 0, needed }
  }

  return {
    smelt: async (at, input, amount, fuel, fuelCount, output, { wholeAmount, waitBatch, materialLimits, heatOnly = false, queuedOnly = false, recoverColdIron = false } = {}) =>
      (await run(at, { input, amount, fuel, fuelCount, output, wholeAmount, waitBatch, materialLimits, heatOnly, queuedOnly, recoverColdIron })).produced,
    resumeSmelt: (at, { outputOf, accepts, fuel = null, fuelCount = 1 }) => run(at, { resume: true, outputOf, accepts, fuel, fuelCount }),
    smeltNeed: () => needed
  }
}

module.exports = { createHouseSmelt }
