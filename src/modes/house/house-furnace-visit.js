'use strict'

const same = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.z === b.z
const copy = value => structuredClone(value)
const fuelYield = name => /^minecraft:(?:coal|charcoal)$/.test(name ?? '') ? 8 : /_(?:planks|log)$/.test(name ?? '') ? 1.5 : 0
// Count whole recipes only. In particular, a lone plank cannot cook two
// pieces and neither kind of Nether planks is fuel.
function queuedCapacity (slot) {
  if (!Number.isSafeInteger(slot?.count) || slot.count <= 0 || slot.known === false ||
      !/^minecraft:(?:coal|charcoal|(?:oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|bamboo)_planks)$/.test(slot.name)) return 0
  return Math.floor(fuelYield(slot.name) * slot.count)
}

// One short, exclusively owned visit. Cooking continues in the world after
// the window closes; this port never waits for a timer or predicted output.
// Every transfer is journaled before sending and acknowledged before the next.
function createFurnaceVisit ({ operations, items, count, inventoryReady, until, patient, disposed, refused }) {
  const furnace = operations.furnace
  return async function visitFurnace (at, request = {}) {
    let own = null, observed = null, produced = 0, inserted = 0, changed = false, freshOpen = true
    const snapshot = () => furnace?.snapshot?.()
    const owned = () => {
      const current = snapshot()
      return !!own && current?.window?.id === own.id && current.windowGeneration === own.generation && same(current.window.coordinates, at)
    }
    const ready = () => !disposed() && inventoryReady() && owned() && snapshot()?.contentsKnown === true && snapshot()?.needsOpen === false && snapshot()?.inventoryUncertain !== true && snapshot()?.slots?.length === 3 && snapshot().slots.every(slot => slot.known === true && (slot.count === 0 || typeof slot.name === 'string'))
    const observe = async () => {
      if (!ready()) throw new Error('かまどと持ち物の受信状態が変わりました')
      const seen = snapshot()
      observed = { slots: copy(seen.slots), progress: copy(seen.progress), windowId: own.id, generation: own.generation, freshOpen }
      if (request.observe && await request.observe(observed) !== true) throw new Error('かまどの受信記録を保存できません')
      freshOpen = false
      return observed
    }
    const stack = name => items().find(item => item.name === name && item.count > 0)
    const limit = name => {
      const limits = typeof request.materialLimits === 'function' ? request.materialLimits() : request.materialLimits
      return limits ? Math.max(0, limits[name] ?? 0) : Infinity
    }
    async function transfer (operation, name, amount, sourceSlot, send) {
      if (!ready()) throw new Error('かまど操作前の受信を確認します')
      const info = { operation, item: name, count: amount, ...(sourceSlot == null ? {} : { sourceSlot }), observed: copy(observed), held: count(item => item === name) }
      if (typeof request.beforeTransfer !== 'function' || await request.beforeTransfer(info) !== true) throw new Error('かまど操作の保存を確認できません')
      if (!ready()) {
        await request.afterTransfer?.({ retrySafe: true, operation, notSent: true })
        throw new Error('かまど操作前に接続・持ち物が変わりました')
      }
      let result, sent = false
      try {
        const promise = send(); sent = true
        result = await promise
      } catch (error) {
        const failure = error?.details?.furnaceTransferFailure
        await request.afterTransfer?.({ operation, retrySafe: !sent || failure?.serverRejected === true || failure?.notSent === true, failure })
        throw error
      }
      if (result?.phase !== 'completed' || result.serverConfirmed !== true) throw new Error('かまどの移動結果を確認できません')
      changed = true
      // Save the native receipt even if cancellation arrived with that receipt.
      if (await request.afterTransfer?.(result) !== true) throw new Error('かまどの移動結果を保存できません')
      await observe()
      return result
    }
    try {
      if (disposed() || !inventoryReady()) throw new Error('持ち物の受信を確認できません')
      await patient(() => operations.interactions.openFurnace(at))
      const opened = snapshot()
      if (!same(opened?.window?.coordinates, at) || !Number.isInteger(opened?.windowGeneration)) throw new Error('開いたかまどの座標を確認できません')
      own = { id: opened.window.id, generation: opened.windowGeneration }
      if (!await until(ready, 4000) || !ready()) throw new Error('かまどの3枠の受信を確認できません')
      await observe()
      const output = observed.slots[2]
      // Other jobs' outputs may be collected too, but only their actual bag
      // increase is reported and none becomes this request's predicted yield.
      if (output.count > 0) {
        const before = count(name => name === output.name)
        await transfer('take', output.name, output.count, null, () => furnace.takeOutput({ count: output.count, expectedName: output.name }))
        if (output.name === request.output) produced += Math.max(0, Math.min(output.count, count(name => name === output.name) - before))
      }
      // `plan` is evaluated after the fresh observation/collection, so a saved
      // reservation cannot make us put a second batch over the same input.
      const plan = request.plan ? await request.plan(observed) : null
      if (plan && ready()) {
        if (plan.recoverInput && observed.slots[0].count > 0) {
          const original = observed.slots[0]
          await transfer('take_input', original.name, original.count, null, () => furnace.takeInput({ count: original.count, expectedName: original.name }))
        }
        const input = observed.slots[0], compatible = input.count === 0 || input.name === plan.input
        if (compatible) {
          const carried = stack(plan.input), fuel = stack(plan.fuel)
          const burning = observed.progress.burnTicksRemaining > 0 || observed.slots[1].count > 0
          let amount = Math.min(8, Math.max(0, plan.amount ?? 0), carried?.count ?? 0, limit(plan.input), 64 - input.count)
          // A fuel stack which is also the input must retain its actual fuel.
          const fuelCount = Math.min(plan.fuelCount ?? 1, fuel?.count ?? 0, limit(plan.fuel))
          if (plan.fuel === plan.input) amount = Math.min(amount, Math.max(0, Math.min(carried?.count ?? 0, limit(plan.input)) - fuelCount))
          if (!burning && fuelCount <= 0) amount = 0
          if (amount > 0) {
            await transfer('input', plan.input, amount, carried.slot, () => furnace.putInput(carried.slot, amount))
            inserted += amount
          }
          if (ready() && observed.slots[0].count > 0 && (observed.slots[0].name === plan.input) && observed.slots[1].count === 0 && !(observed.progress.burnTicksRemaining > 0)) {
            const currentFuel = stack(plan.fuel)
            const fuelAmount = Math.min(fuelCount, currentFuel?.count ?? 0, limit(plan.fuel))
            if (fuelAmount > 0) await transfer('fuel', plan.fuel, fuelAmount, currentFuel.slot, () => furnace.putFuel(currentFuel.slot, fuelAmount))
          }
        }
      }
      return { checked: true, observed, produced, inserted, changed }
    } catch (error) {
      if (!disposed()) refused(error)
      return { checked: false, observed, produced, inserted, changed, reason: String(error?.message ?? error).slice(0, 160) }
    } finally {
      // Combat or a reload can open another window while our promise settles.
      // Never close that owner's container, even if the server reused its id.
      if (owned()) { try { operations.crafting.closeContainer() } catch {} }
    }
  }
}

module.exports = { createFurnaceVisit, fuelYield, queuedCapacity }
