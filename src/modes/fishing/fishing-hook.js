'use strict'

// Pure fishing hook tracking, bite detection, and server-inventory catch diff.
// Catching is NEVER credited from casts, reels, or bite events alone: only a
// confirmed positive delta in the server-received inventory counts as a catch.
const HOOK_TYPE = 'minecraft:fishing_hook'
const RAW_FISH = /^minecraft:(?:cod|salmon)$/
const ALL_FISH = /^minecraft:(?:cod|salmon|tropical_fish|pufferfish)$/
// Bedrock 1.26.60 entity_event names for the fishing hook (ids 11-14): fish_hook_bubble, fish_hook_position,
// fish_hook_hook, fish_hook_tease. Only fish_hook_hook is the bite. fish_hook_tease is a fish that comes and
// goes: on the real Realm it arrived 3.3 and 4.1 s after two casts whose bobber was in water, the tracker called
// it a bite, the Bot reeled in and nothing came (2026-12-09 14:46-14:48 JST, 「当たり=entity_event:fish_hook_tease」,
// 「引き上げ後に持ち物の変化を確認できません」; no catch in any session before either).
const BITE_EVENTS = new Set(['fish_hook_hook', 13])
const BUBBLE_EVENTS = new Set(['fish_hook_bubble', 11])

const MAX_HOOK_DISTANCE_M = 16
const SETTLE_MS = 300
const SETTLE_EPSILON = 0.08
const BUBBLE_DIP_M = 0.12
// A dip alone counts only for a hook the server has sent no event for (the bobber's own settling moved it 0.27 m
// in the first seconds of the casts above).
const BOBBER_DIP_M = 0.4

function findOwnHook (entities = [], { beforeIds = new Set(), feet = null, water = null } = {}) {
  const ref = water ? { x: water.x + 0.5, y: water.y + 0.9, z: water.z + 0.5 } : feet
  const candidates = []
  for (const entity of entities) {
    if (!entity || entity.entityType !== HOOK_TYPE || entity.alive === false) continue
    const id = String(entity.runtimeId ?? '')
    if (!id || beforeIds.has(id)) continue
    const dist = ref && entity.position
      ? Math.hypot(entity.position.x - ref.x, entity.position.y - ref.y, entity.position.z - ref.z)
      : 0
    if (ref && entity.position && dist > MAX_HOOK_DISTANCE_M) continue
    candidates.push({ entity, dist })
  }
  candidates.sort((a, b) => a.dist - b.dist)
  return candidates[0]?.entity ?? null
}

function createBiteTracker () {
  let lastEventKey = null
  let stableSince = null
  let stableY = null
  let settledY = null
  let events = 0

  function observe (hook, now = Date.now()) {
    if (!hook) return { bite: false }
    const ev = hook.lastEvent
    const evKey = ev ? `${ev.event}|${ev.data ?? ''}|${ev.time ?? ''}` : null
    const freshEvent = ev != null && evKey !== lastEventKey
    if (freshEvent) { lastEventKey = evKey; events++ }

    if (freshEvent && BITE_EVENTS.has(ev.event)) {
      return { bite: true, reason: `entity_event:${ev.event}` }
    }

    const y = hook.position?.y
    if (Number.isFinite(y)) {
      if (settledY != null) {
        if (freshEvent && BUBBLE_EVENTS.has(ev.event) && y <= settledY - BUBBLE_DIP_M) {
          return { bite: true, reason: 'bubble_dip' }
        }
        if (events === 0 && y <= settledY - BOBBER_DIP_M) {
          return { bite: true, reason: 'bobber_dip' }
        }
        if (y > settledY) settledY = y
      } else if (stableY == null || Math.abs(y - stableY) > SETTLE_EPSILON) {
        stableY = y
        stableSince = now
      } else if (now - stableSince >= SETTLE_MS) {
        settledY = (stableY + y) / 2
      }
    }
    return { bite: false }
  }

  return { observe }
}

function inventoryCounts (inventory) {
  if (inventory?.known !== true || inventory.uncertain === true) return null
  const counts = new Map()
  for (const item of inventory.items ?? []) {
    if (!item?.name || !(item.count > 0)) continue
    counts.set(item.name, (counts.get(item.name) ?? 0) + item.count)
  }
  return counts
}

function diffCatch (beforeCounts, afterCounts) {
  if (!(beforeCounts instanceof Map) || !(afterCounts instanceof Map)) {
    return { confirmed: false, caught: false, fish: 0, otherFish: 0, items: [] }
  }
  let fish = 0
  let otherFish = 0
  const items = []
  for (const [name, after] of afterCounts) {
    const before = beforeCounts.get(name) ?? 0
    const gained = after - before
    if (!(gained > 0)) continue
    items.push({ name, gained })
    if (RAW_FISH.test(name)) fish += gained
    else if (ALL_FISH.test(name)) otherFish += gained
  }
  return { confirmed: true, caught: items.length > 0, fish, otherFish, items }
}

module.exports = {
  HOOK_TYPE,
  RAW_FISH,
  ALL_FISH,
  BITE_EVENTS,
  BUBBLE_EVENTS,
  SETTLE_MS,
  BOBBER_DIP_M,
  findOwnHook,
  createBiteTracker,
  inventoryCounts,
  diffCatch
}
