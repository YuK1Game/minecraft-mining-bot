'use strict'

// Builds the runtime's working state snapshot and reuses it within the same
// synchronous turn while all underlying host observations and predictions
// remain identical. A microtask clears the entry at the end of every turn so
// packet handlers and timers always observe fresh state.
const COOKED_OR_SAFE_FOOD = /^minecraft:(?:cooked_[a-z_]+|bread|apple|carrot|potato|baked_potato|beetroot|melon_slice|sweet_berries|glow_berries|dried_kelp|cookie|pumpkin_pie|golden_carrot|golden_apple)$/
const TOOL_RE = /_(?:pickaxe|sword|shovel|axe|hoe)$/
const USEFUL_SWORD_RE = /^minecraft:(?:wooden|golden|stone|iron|diamond|netherite)_sword$/
const USEFUL_PICKAXE_RE = /^minecraft:(?:wooden|golden|stone|iron|diamond|netherite)_pickaxe$/
const FINGERPRINT_FIELDS = ['connectionId', 'dimension', 'phase', 'dead', 'spawnPending', 'health', 'positionUpdatedAt', 'selectedSlot']

function cloneWorkingState (base) {
  return {
    ...base,
    position: base.position ? { ...base.position } : null,
    rawServerPosition: base.rawServerPosition ? { ...base.rawServerPosition } : null,
    inventory: base.inventory
      ? { ...base.inventory, items: Array.isArray(base.inventory.items) ? base.inventory.items.slice() : [] }
      : base.inventory
  }
}

function readFingerprint (host, depotMission) {
  if (typeof host?.getServerFields !== 'function' || !host.shared?.inventoryStore) return null
  const fields = host.getServerFields(FINGERPRINT_FIELDS)
  const hv = host.shared.vitals?.hunger
  const hunger = Number.isFinite(hv) ? hv : Number.isFinite(hv?.value) ? hv.value : null
  // The real entity store already publishes a monotonic receipt revision.
  // stats() walks the entire store and has no "total" field. A count alone
  // would also miss a move or a replacement between synchronous reads.
  const entities = host.entities
  let entityRevision = typeof entities?.version === 'function' ? entities.version() : null
  if (entityRevision == null && typeof entities?.stats === 'function') {
    const counts = entities.stats()
    entityRevision = counts.total ?? counts.size ?? null
  }
  return [
    fields.connectionId ?? null,
    fields.dimension ?? null,
    host.world,
    entities,
    fields.phase ?? null,
    fields.dead === true,
    fields.spawnPending === true,
    fields.health ?? null,
    fields.positionUpdatedAt ?? null,
    fields.selectedSlot ?? null,
    host.shared.prediction ?? null,
    host.shared.equipment ?? null,
    host.shared.inventoryUncertain === true,
    host.shared.inventoryStore.revision ?? null,
    host.shared.totemConsumedAt ?? null,
    hunger,
    entityRevision,
    depotMission?.isEnabled?.() === true
  ]
}

function sameFingerprint (a, b) {
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false
  return true
}

function createWorkingStateReader ({ host, offhandTotem, emptyHandedPrep, getReadDurability, craftInventory, rawItem, threatFields, depotMission }) {
  let cached = null
  let cachedKey = null
  let clearScheduled = false

  function scheduleClear () {
    if (clearScheduled) return
    clearScheduled = true
    queueMicrotask(() => {
      cached = null
      cachedKey = null
      clearScheduled = false
    })
  }

  function build () {
    const state = host.getState()
    state.totemGuard = typeof offhandTotem === 'function' ? offhandTotem() : false
    state.emptyHandedPrep = typeof emptyHandedPrep === 'function' ? emptyHandedPrep() : false
    try {
      const hv = host.shared?.vitals?.hunger
      const hu = Number.isFinite(hv) ? hv : Number.isFinite(hv?.value) ? hv.value : null
      state.rawChickenAllowed = hu !== null && hu < 18 && !(state.inventory?.items ?? []).some(i => i.count > 0 && COOKED_OR_SAFE_FOOD.test(i.name ?? ''))
    } catch {
      state.rawChickenAllowed = false
    }
    const readDurability = typeof getReadDurability === 'function' ? getReadDurability() : getReadDurability
    if (readDurability && Array.isArray(state.inventory?.items)) {
      if (state.inventory.items.some(item => !Object.hasOwn(item, 'stackId'))) {
        const received = typeof craftInventory === 'function' ? craftInventory() : { inventoryKnown: false }
        const bySlot = received.inventoryKnown ? new Map((received.inventory ?? []).map(item => [item.slot, item])) : new Map()
        state.inventory.items = state.inventory.items.map(item => {
          if (Object.hasOwn(item, 'stackId')) return item
          const observed = bySlot.get(item.slot)
          return { ...item, stackId: observed?.name === item.name && observed.count === item.count ? observed.stackId : null }
        })
      }
      state.inventory.items = state.inventory.items.map(item => TOOL_RE.test(item?.name ?? '') ? readDurability(item, typeof rawItem === 'function' ? rawItem(item.slot) : null) : item)
      if (state.heldItem) state.heldItem = state.inventory.items.find(item => item.slot === state.heldItem.slot) ?? null
    }
    if (host.shared?.inventoryUncertain) state.inventory = { ...state.inventory, known: false, uncertain: true }
    if (typeof threatFields === 'function') Object.assign(state, threatFields(host.shared))
    const held = state.inventory?.items ?? []
    const useful = re => held.some(i => re.test(i.name ?? '') && i.count > 0 && !(i.durabilityKnown === true && i.durabilityRemaining <= 0))
    const missionEnabled = depotMission?.isEnabled?.() === true
    state.spawnRangedClearance = missionEnabled && state.phase === 'spawned' && Number.isFinite(state.health) && state.health > 0 && !state.dead && !state.isDead && !state.spawnPending && !state.lifecycle?.dead
    state.survivalWorkClearance = missionEnabled && (held.some(i => i.name === 'minecraft:diamond' && i.count > 0) || useful(USEFUL_SWORD_RE) || useful(USEFUL_PICKAXE_RE))
    return state
  }

  return function readWorkingState () {
    const key = readFingerprint(host, depotMission)
    if (!key) return build()
    if (cached && sameFingerprint(cachedKey, key)) return cloneWorkingState(cached)
    const built = build()
    cached = cloneWorkingState(built)
    cachedKey = key
    scheduleClear()
    return built
  }
}

module.exports = { createWorkingStateReader }
