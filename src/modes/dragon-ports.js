'use strict'

const { createMinePlacementAudit } = require('./mining/mine-placement-audit')

// A controller may have been awaiting a walk, a chest receipt or hotbar equip
// when play stopped. Check the owner again at the point of its next action.
// The walks near enemies use the same guard with their lease (control-owner.js); `refuse` is their error.
function guardDragonOperations (operations, cancelled, refuse = () => Object.assign(new Error('遠征の操作を中断しました。'), { code: 'EXPEDITION_CANCELLED' })) {
  const guarded = {}
  for (const [group, methods] of Object.entries(operations)) {
    if (!methods || typeof methods !== 'object') continue
    guarded[group] = {}
    for (const [name, fn] of Object.entries(methods)) {
      if (typeof fn === 'function') guarded[group][name] = (...args) => {
        if (cancelled()) throw refuse()
        return fn.apply(methods, args)
      }
    }
  }
  return guarded
}

function createDragonRuntimePorts (rt) {
  rt.host?.registerPacketEvents?.(['boss_event'])
  return {
    dragonHealth: actor => rt.userBehaviors?.dragonHealth?.(actor),
    onFailure: rt.initialization?.onFailure,
    onDispose: rt.initialization?.onDispose ?? rt.initialization?.onFailure,
    mineState: () => rt.quarryState(),
    deepPickRecipe: () => rt.crafting.describeRecipes?.('minecraft:stone_pickaxe')?.some(r =>
      r.id === 'minecraft:stone_pickaxe_from_cobbled_deepslate' && r.block === 'crafting_table' &&
      r.output?.length === 1 && r.output[0].name === 'minecraft:stone_pickaxe' && r.output[0].count === 1) === true,
    deepFurnaceRecipe: () => rt.crafting.describeRecipes?.('minecraft:furnace')?.some(r =>
      r.id === 'minecraft:furnace_from_cobbled_deepslate' && r.block === 'crafting_table' &&
      r.width === 3 && r.height === 3 && r.output?.length === 1 &&
      r.output[0].name === 'minecraft:furnace' && r.output[0].count === 1) === true,
    minePlacementAudit: createMinePlacementAudit(rt),
    mineConfirmPosition: (feet, options) => rt.confirmQuarryPosition(feet, options),
    // Drops a prediction the server disproved (house/crossing-origin.js).
    discardPrediction: reason => rt.discardWorkingPrediction(reason),
    mineLadderMove: (request, options) => rt.mineLadder?.move(request, options),
    mineLadderDiagnostics: () => ({ ladderOwnsInput: rt.mineLadder?.hasInput?.() === true, activeBehavior: rt.userBehaviorSnapshot?.().activeKind ?? null, position: rt.quarryPositionVerifier?.snapshot() ?? null }),
    mineObserve: (request, options) => require('./mining/mine-runtime-observe').observeMineRuntime(rt, request, options),
    dragonItems: {
      commit: delta => rt.commitBrewMainDelta({ ...delta, brewing: true }),
      id: name => rt.crafting.itemIdOf(name),
      rawItem: slot => rt.crafting.rawItem(slot),
      name: id => rt.crafting.itemNameOf(id),
      input: () => { rt.requireIdle(); return rt.dragonInput },
      openStand: position => {
        rt.requireIdle()
        rt.crafting.closeContainer()
        return rt.interactions.openBrewingStand(position)
      }
    },
    expeditionStrike: (actor, weapon, options) => {
      if (!rt.host.shared.playerWanted || !rt.userBehaviors) throw Error('プレイヤーの遠征を待ちます。')
      return rt.userBehaviors.expeditionStrike(actor, weapon, options)
    },
    enterEndPortal: (cell, { signal } = {}) => rt.startMotion('navigation', cell, { endPortalEntry: true, signal })
  }
}

module.exports = { createDragonRuntimePorts, guardDragonOperations }
