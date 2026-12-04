'use strict'

// Fishing readiness and rod acquisition for player mode:
// - Prioritize fishing over hunting whenever >= 2 string and >= 3 sticks can be
//   assembled (from inventory, recorded chests, or held wood materials), or a
//   fishing rod is already in inventory or a recorded chest.
// - Craft at most 1 fishing rod, and check all known/nearby chests before crafting.
const { baseChests } = require('../base-chests')
const { pairedChest } = require('../chest-pair')
const { createContainerPorts } = require('../return/container-ports')
const { partial } = require('../return/return-result')
const { matches, bare } = require('../dragon-supply-kit')

const ROD = 'minecraft:fishing_rod'
const NEED_STRING = 2
const NEED_STICK = 3
const CHEST_REST_MS = 5 * 60000
const BESIDE_M = 5
const CHEST_REACH_M = 128

const posKey = p => `${p.x},${p.y},${p.z}`

function usableRod (item) {
  if (!item || item.name !== ROD || !(item.count > 0)) return false
  if (item.durabilityRemaining == null) return true
  return item.durabilityRemaining > 0
}

function recordedChestEntries (shared) {
  const memory = shared?.playerChestMemory
  if (!memory) return []
  try { memory.ensure?.() } catch { /* read back on next look */ }
  const out = []
  for (const [key, slots] of memory.seen ?? []) {
    const [x, y, z] = String(key).split(',').map(Number)
    if (![x, y, z].every(Number.isFinite) || !Array.isArray(slots)) continue
    out.push({ key: posKey({ x, y, z }), pos: { x, y, z }, slots })
  }
  return out
}

function sticksFromHandMaterials (items = []) {
  let planks = 0
  let logs = 0
  for (const item of items) {
    if (!item?.name || !(item.count > 0)) continue
    if (matches('planks', item)) planks += item.count
    else if (matches('log', item)) logs += item.count
  }
  return Math.floor((planks + logs * 4) / 2) * 4
}

function hasFishingMaterials (items = [], shared = null) {
  const heldRod = items.find(usableRod) ?? null
  if (heldRod) return { ready: true, hasRod: true, rod: heldRod, reason: 'rod_in_bag' }

  const entries = recordedChestEntries(shared)
  const rodEntry = entries.find(entry => entry.slots.some(usableRod)) ?? null
  if (rodEntry) return { ready: true, hasRod: false, rodChest: rodEntry.pos, reason: 'rod_in_chest' }

  let stringTotal = 0
  let stickTotal = 0
  for (const item of items) {
    if (!item?.name || !(item.count > 0)) continue
    if (item.name === 'minecraft:string') stringTotal += item.count
    else if (item.name === 'minecraft:stick') stickTotal += item.count
  }
  for (const entry of entries) {
    for (const slot of entry.slots) {
      if (!slot?.name || !(slot.count > 0)) continue
      if (slot.name === 'minecraft:string') stringTotal += slot.count
      else if (slot.name === 'minecraft:stick') stickTotal += slot.count
    }
  }
  stickTotal += sticksFromHandMaterials(items)

  if (stringTotal >= NEED_STRING && stickTotal >= NEED_STICK) {
    return { ready: true, hasRod: false, stringTotal, stickTotal, reason: 'materials_available' }
  }
  return { ready: false, hasRod: false, stringTotal, stickTotal, reason: 'insufficient_materials' }
}

function allCandidateChests (ctx, origin) {
  const getBlock = ctx.getBlock
  const feet = ctx.getFeet?.()
  const shared = ctx.shared ?? {}
  const memory = shared.playerChestMemory
  const contents = at => memory?.seen?.get(posKey(at)) ?? null
  const found = new Map()
  const add = pos => {
    if (!pos || ![pos.x, pos.y, pos.z].every(Number.isFinite)) return
    const p = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) }
    if (feet && Math.hypot(p.x + 0.5 - feet.x, p.z + 0.5 - feet.z) > CHEST_REACH_M) return
    const key = posKey(p)
    if (found.has(key)) return
    if (typeof getBlock === 'function') {
      const pair = pairedChest(getBlock, p, contents)
      if (pair && found.has(posKey(pair))) return
    }
    found.set(key, p)
  }

  if (typeof getBlock === 'function') {
    const anchors = [origin, shared.playerBase].filter(Boolean)
    for (const pos of baseChests(getBlock, anchors, { contents })) add(pos)
    if (feet) {
      const feetCell = { x: Math.floor(feet.x), y: Math.floor(feet.y), z: Math.floor(feet.z) }
      for (const pos of baseChests(getBlock, [feetCell], { reach: 16, rise: 6, contents })) add(pos)
    }
  }
  for (const entry of recordedChestEntries(shared)) add(entry.pos)
  for (const field of shared.playerFieldChests ?? []) {
    if (field?.consolidated !== true && field?.position) add(field.position)
  }

  const ref = origin ?? feet ?? { x: 0, y: 0, z: 0 }
  return [...found.values()].sort((a, b) => {
    const da = Math.hypot(a.x - ref.x, a.z - ref.z)
    const db = Math.hypot(b.x - ref.x, b.z - ref.z)
    if (da !== db) return da - db
    return feet ? Math.hypot(a.x - feet.x, a.z - feet.z) - Math.hypot(b.x - feet.x, b.z - feet.z) : 0
  })
}

async function moveNearChest (ctx, pos, origin) {
  const feet = ctx.getFeet?.()
  if (!feet || ctx.cancelled?.()) return false
  if (Math.hypot(feet.x - pos.x - 0.5, feet.y - pos.y, feet.z - pos.z - 0.5) <= BESIDE_M) return true
  const isHomeChest = !!origin && Math.hypot(pos.x - origin.x - 3, pos.z - origin.z - 3) <= 48 && Math.abs(pos.y - origin.y) <= 8
  if (isHomeChest && ctx.shared?.playerHouse?.origin) {
    try { return await require('../dragon-early-home').approachHome(ctx, pos, { open: true }) } catch { return false }
  }
  if (typeof ctx.hands?.approach === 'function') {
    try { return await ctx.hands.approach(pos, 3) === true } catch { return false }
  }
  return false
}

function makeContainer (ctx, getInventory) {
  return createContainerPorts({
    operations: ctx.operations,
    getFeet: ctx.getFeet,
    getBlock: ctx.getBlock,
    getInventory,
    disposed: ctx.cancelled,
    memory: ctx.shared.playerChestMemory ??= { seen: new Map() },
    ...(ctx.sleep ? { sleep: ctx.sleep, now: ctx.now } : {})
  })
}

async function withdrawItemFromChest (ctx, pos, itemName, wanted, { origin, getInventory }) {
  if (typeof ctx.operations?.chest?.open !== 'function' || typeof ctx.operations?.chest?.withdrawItem !== 'function' || typeof ctx.operations?.chest?.snapshot !== 'function') {
    return { done: false, reached: false }
  }
  const moved = await moveNearChest(ctx, pos, origin)
  if (ctx.cancelled?.()) return { done: false, moving: true }
  if (!moved) return { done: false, reached: false }
  const box = makeContainer(ctx, getInventory)
  const targetName = bare(itemName)
  const out = await box.withdraw(pos, slots => {
    let left = wanted
    const pick = []
    for (const slot of slots) {
      if (left <= 0) break
      if (targetName === 'fishing_rod' ? !usableRod(slot) : !matches(targetName, slot)) continue
      const take = Math.min(left, slot.count)
      pick.push({ chestSlot: slot.slot, name: slot.name, count: take })
      left -= take
    }
    return pick
  }, { aborted: ctx.cancelled })
  return { done: (out?.progress?.confirmedTransferred ?? 0) > 0, reached: true, result: out }
}

async function ensureFishingRod (ctx, { origin, items, now = ctx.now ?? Date.now } = {}) {
  const getInventory = () => {
    const inv = ctx.runtime?.inventory?.()
    return inv?.known === true && !inv.uncertain && !ctx.shared?.inventoryUncertain ? inv : null
  }
  const heldRod = items.find(usableRod) ?? null
  if (heldRod) return { ok: true, rod: heldRod }

  const state = ctx.shared.playerFishing ??= {}
  const tried = state.chestTried ??= {}
  const at = now()
  for (const key of Object.keys(tried)) if (at - tried[key] >= CHEST_REST_MS) delete tried[key]

  // 1. If any recorded chest (single or large) already has a fishing rod, take it instead of crafting.
  const entries = recordedChestEntries(ctx.shared)
  const rodEntry = entries.find(entry => !tried[entry.key] && entry.slots.some(usableRod))
  if (rodEntry) {
    ctx.log?.(`プレイヤーモード: 釣り竿がチェスト (${rodEntry.pos.x}, ${rodEntry.pos.y}, ${rodEntry.pos.z}) にあるため、作らずに取り出します`)
    const res = await withdrawItemFromChest(ctx, rodEntry.pos, 'fishing_rod', 1, { origin, getInventory })
    if (ctx.cancelled?.()) return { ok: false, pending: { done: false, reason: 'チェストから釣り竿を取り出しています。' } }
    const afterItems = getInventory()?.items ?? []
    const nowRod = afterItems.find(usableRod) ?? null
    if (nowRod) return { ok: true, rod: nowRod }
    if (!res.done) tried[rodEntry.key] = now()
    return {
      ok: false,
      pending: {
        done: false,
        reason: res.reached ? 'チェストから釣り竿の受け取りを確認します。' : '釣り竿のあるチェストへ向かっています。',
        result: partial('FISHING_ROD_CHEST')
      }
    }
  }

  // 2. Before crafting a fishing rod, inspect any unrecorded chests so we never craft a duplicate.
  const memory = ctx.shared.playerChestMemory ??= { seen: new Map() }
  const candidates = allCandidateChests(ctx, origin)
  const uninspected = candidates.find(pos => {
    const key = posKey(pos)
    if (tried[key] || memory.seen?.has(key)) return false
    if (typeof ctx.getBlock === 'function') {
      const pair = pairedChest(ctx.getBlock, pos, p => memory.seen?.get(posKey(p)) ?? null)
      if (pair && (memory.seen?.has(posKey(pair)) || tried[posKey(pair)])) return false
    }
    return true
  })
  if (uninspected && typeof ctx.operations?.chest?.open === 'function' && typeof ctx.operations?.chest?.snapshot === 'function') {
    const key = posKey(uninspected)
    const moved = await moveNearChest(ctx, uninspected, origin)
    if (ctx.cancelled?.()) return { ok: false, pending: { done: false, reason: '釣り竿を作る前にチェストを確認しています。' } }
    if (!moved) {
      tried[key] = now()
      return { ok: false, pending: { done: false, reason: `チェスト (${uninspected.x}, ${uninspected.y}, ${uninspected.z}) へ近づけないため次を確認します。`, result: partial('FISHING_CHEST_SCAN') } }
    }
    const box = makeContainer(ctx, getInventory)
    const inspected = await box.inspect(uninspected, { aborted: ctx.cancelled })
    if (ctx.cancelled?.()) return { ok: false, pending: { done: false, reason: 'チェストの中身を確認しています。' } }
    const slots = box.contents(uninspected) ?? []
    if (inspected?.status !== 'completed') {
      tried[key] = now()
      return { ok: false, pending: { done: false, reason: `チェスト (${uninspected.x}, ${uninspected.y}, ${uninspected.z}) を開けないため次を確認します。`, result: partial('FISHING_CHEST_SCAN') } }
    }
    if (slots.some(usableRod)) {
      ctx.log?.(`プレイヤーモード: チェスト (${uninspected.x}, ${uninspected.y}, ${uninspected.z}) に釣り竿が見つかったため取り出します`)
      await withdrawItemFromChest(ctx, uninspected, 'fishing_rod', 1, { origin, getInventory })
      const nowRod = (getInventory()?.items ?? []).find(usableRod) ?? null
      if (nowRod) return { ok: true, rod: nowRod }
      tried[key] = now()
    }
    return { ok: false, pending: { done: false, reason: '釣り竿を作る前に全チェストの中身を確認しています。', result: partial('FISHING_CHEST_SCAN') } }
  }

  // 3. All chests checked and no rod found: gather missing string/stick from chests or held wood, then craft 1 rod.
  const heldString = items.filter(i => i.name === 'minecraft:string').reduce((n, i) => n + i.count, 0)
  const heldStick = items.filter(i => i.name === 'minecraft:stick').reduce((n, i) => n + i.count, 0)

  if (heldString < NEED_STRING) {
    const src = entries.find(entry => !tried[entry.key + ':string'] && entry.slots.some(s => s.name === 'minecraft:string' && s.count > 0))
    if (src) {
      const res = await withdrawItemFromChest(ctx, src.pos, 'string', NEED_STRING - heldString, { origin, getInventory })
      if (!res.done && !ctx.cancelled?.()) tried[src.key + ':string'] = now()
      return { ok: false, pending: { done: false, reason: '釣り竿の糸をチェストから取り出しています。', result: partial('FISHING_MATERIAL') } }
    }
    return { ok: false, failed: true, reason: '釣り竿の糸が足りません。' }
  }

  if (heldStick < NEED_STICK) {
    const src = entries.find(entry => !tried[entry.key + ':stick'] && entry.slots.some(s => s.name === 'minecraft:stick' && s.count > 0))
    if (src) {
      const res = await withdrawItemFromChest(ctx, src.pos, 'stick', NEED_STICK - heldStick, { origin, getInventory })
      if (!res.done && !ctx.cancelled?.()) tried[src.key + ':stick'] = now()
      return { ok: false, pending: { done: false, reason: '釣り竿の棒をチェストから取り出しています。', result: partial('FISHING_MATERIAL') } }
    }
    if (sticksFromHandMaterials(items) + heldStick < NEED_STICK) {
      return { ok: false, failed: true, reason: '釣り竿の棒が足りません。' }
    }
    if (ctx.supplies?.acquire) {
      const stickRes = await ctx.supplies.acquire('stick', NEED_STICK)
      return { ok: false, pending: { done: false, reason: stickRes?.reason ?? '手持ちの木材から釣り竿の棒を作っています。', result: partial('FISHING_MATERIAL') } }
    }
    return { ok: false, failed: true, reason: '棒を作る手段がありません。' }
  }

  if (!ctx.supplies?.acquire) return { ok: false, failed: true, reason: '釣り竿を作成する手段がありません。' }
  ctx.log?.('プレイヤーモード: 全チェストに釣り竿がないため、釣り竿を1本だけ作ります')
  const crafted = await ctx.supplies.acquire('fishing_rod', 1)
  const afterRod = (getInventory()?.items ?? []).find(usableRod) ?? null
  if (afterRod) return { ok: true, rod: afterRod }
  if (crafted?.noSource) return { ok: false, failed: true, reason: crafted.reason ?? '釣り竿を作成できませんでした。' }
  return {
    ok: false,
    pending: {
      done: false,
      reason: crafted?.reason ?? '釣り竿を1本作成しています。',
      result: crafted?.result ?? partial('FISHING_ROD_CRAFT')
    }
  }
}

module.exports = {
  ROD,
  NEED_STRING,
  NEED_STICK,
  CHEST_REST_MS,
  usableRod,
  recordedChestEntries,
  sticksFromHandMaterials,
  hasFishingMaterials,
  allCandidateChests,
  ensureFishingRod
}
