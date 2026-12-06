'use strict'

const { standable } = require('./house/house-steps')
const { workingPickTier } = require('./dragon-supply-kit')
const { digTool } = require('./dig-tool')
const { createBuildWalk } = require('./player-build-walk')
const { stepTowardWall } = require('./dragon-early-quarry')
const { classifyObsidian, standClearOfLava, findObsidianStands } = require('../actions/obsidian-mining-safety')

const NEAR_RADIUS = 12, NEAR_HEIGHT = 5
const MID_RADIUS = 32, MID_HEIGHT = 8
const FAR_RADIUS = 64, FAR_HEIGHT = 12
const LEG_M = 10
const MAX_CANDIDATES = 12
const MAX_STANDS = 4
const BELOW_LAVA_LOSS_MS = 5 * 60000
const BELOW_LAVA_LOSS_RADIUS = 12

const point = p => ({ x: Math.floor(p.x), y: Math.floor(p.y + 0.05), z: Math.floor(p.z) })
const same = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z
const obsidianCount = ctx => (ctx.runtime?.inventory?.()?.items ?? [])
  .filter(i => i?.name === 'minecraft:obsidian' && i.count > 0)
  .reduce((n, i) => n + i.count, 0)

function belowLavaSuppressed (ctx, cell) {
  const now = (ctx.now ?? Date.now)()
  const losses = (ctx.shared?.obsidianBelowLavaLoss ?? []).filter(entry => now - entry.at < BELOW_LAVA_LOSS_MS)
  if (ctx.shared?.obsidianBelowLavaLoss) ctx.shared.obsidianBelowLavaLoss = losses
  let hits = 0
  for (const entry of losses) {
    if (Math.hypot(entry.x - cell.x, entry.z - cell.z) <= BELOW_LAVA_LOSS_RADIUS && Math.abs(entry.y - cell.y) <= 4) hits++
  }
  return hits >= 2
}

function noteBelowLavaLoss (ctx, cell) {
  if (!ctx.shared) return
  const now = (ctx.now ?? Date.now)()
  const losses = (ctx.shared.obsidianBelowLavaLoss ?? []).filter(entry => now - entry.at < BELOW_LAVA_LOSS_MS)
  losses.push({ x: cell.x, y: cell.y, z: cell.z, at: now })
  ctx.shared.obsidianBelowLavaLoss = losses.slice(-16)
}

async function equipObsidianPick (ctx) {
  const items = ctx.runtime?.inventory?.()?.items ?? []
  const tool = digTool(items, 'minecraft:obsidian', ctx.runtime?.raw?.()?.heldItem) ??
    items.filter(i => workingPickTier(i) >= 4)
      .sort((a, b) => workingPickTier(b) - workingPickTier(a) || (b.durabilityRemaining ?? 0) - (a.durabilityRemaining ?? 0))[0]
  if (!tool) return false
  const equipFn = typeof ctx.operations?.inventory?.equipForMining === 'function'
    ? ctx.operations.inventory.equipForMining
    : ctx.operations?.inventory?.equip
  if (typeof equipFn !== 'function') return false
  let result = null
  try {
    result = await equipFn(tool.slot)
  } catch {
    return false
  }
  if (result?.phase === 'failed') return false
  const raw = ctx.runtime?.raw?.()
  const latestItems = ctx.runtime?.inventory?.()?.items ?? items
  const selectedSlot = Number.isInteger(result?.slot) ? result.slot
    : Number.isInteger(raw?.rawSelectedSlot) ? raw.rawSelectedSlot
      : Number.isInteger(raw?.selectedSlot) ? raw.selectedSlot
        : null
  const held = selectedSlot != null
    ? (latestItems.find(i => i?.slot === selectedSlot) ?? raw?.heldItem ?? null)
    : (raw?.heldItem ?? null)
  if (held && workingPickTier(held) < 4) return false
  return true
}

function makeTarget (cell, block) {
  return {
    x: cell.x,
    y: cell.y,
    z: cell.z,
    accessPreparation: 'obsidian_mine',
    expectedName: 'minecraft:obsidian',
    expectedRuntimeId: block.runtimeId,
    requiredTool: { kind: 'pickaxe', tier: 4, reserve: 1 }
  }
}

async function scanObsidianRing (ctx, { rested, skip }, radius, height, yieldEvery = false) {
  const feet = ctx.getFeet?.()
  if (!feet) return []
  const x0 = Math.floor(feet.x), y0 = Math.floor(feet.y), z0 = Math.floor(feet.z)
  const out = []
  for (let dx = -radius; dx <= radius; dx++) {
    if (ctx.cancelled?.()) return []
    for (let dz = -radius; dz <= radius; dz++) {
      for (let dy = -height; dy <= height; dy++) {
        const x = x0 + dx, y = y0 + dy, z = z0 + dz
        const block = ctx.getBlock(x, y, z)
        if (block?.known !== true || block.name !== 'minecraft:obsidian') continue
        const pos = { x, y, z }
        if (skip(block, pos) || rested.resting(pos)) continue
        const info = classifyObsidian(ctx.getBlock, pos)
        if (!info.eligible) continue
        if (info.hasBelowLava && belowLavaSuppressed(ctx, pos)) continue
        out.push({ x, y, z, block, info, distance: dx * dx + dy * dy + dz * dz })
      }
    }
    if (yieldEvery) await new Promise(resolve => setImmediate(resolve))
  }
  return out.sort((a, b) => a.info.tier - b.info.tier || a.distance - b.distance)
}

async function scanObsidian (ctx, opts) {
  const near = await scanObsidianRing(ctx, opts, NEAR_RADIUS, NEAR_HEIGHT, false)
  if (near.length) return near
  const mid = await scanObsidianRing(ctx, opts, MID_RADIUS, MID_HEIGHT, false)
  if (mid.length) return mid
  return scanObsidianRing(ctx, opts, FAR_RADIUS, FAR_HEIGHT, true)
}

async function moveToSafeStand (ctx, target, stands, beforeDist) {
  const far = () => {
    const f = ctx.getFeet?.()
    return f ? Math.hypot(target.x + 0.5 - f.x, target.y - f.y, target.z + 0.5 - f.z) : Infinity
  }
  for (const stand of stands.slice(0, MAX_STANDS)) {
    if (ctx.cancelled?.()) return 'cancelled'
    const startFeet = ctx.getFeet?.()
    if (!startFeet) return 'failed'
    let here = point(startFeet)
    if (!same(here, stand)) {
      let went = false
      const distToStand = Math.hypot(stand.x + 0.5 - startFeet.x, stand.y - startFeet.y, stand.z + 0.5 - startFeet.z)
      try {
        if (distToStand <= 16 && typeof ctx.hands?.walk === 'function') {
          went = await ctx.hands.walk({ x: stand.x + 0.5, y: stand.y, z: stand.z + 0.5 }) === true
        } else if (typeof ctx.hands?.approach === 'function') {
          went = await ctx.hands.approach(stand, 8) === true
        }
      } catch { went = false }
      if (ctx.cancelled?.()) return 'cancelled'
      if (!went && typeof ctx.hands?.block === 'function') {
        await stepTowardWall(ctx, stand)
        if (ctx.cancelled?.()) return 'cancelled'
        const afterStep = ctx.getFeet?.()
        if (!afterStep) return 'failed'
        here = point(afterStep)
        if (!same(here, stand)) {
          try {
            const walk = createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared?.playerHouse, log: ctx.log })
            const span = Math.hypot(stand.x - here.x, stand.z - here.z)
            if (span > LEG_M) {
              const k = LEG_M / span
              const leg = {
                x: Math.round(here.x + (stand.x - here.x) * k),
                y: Math.abs(here.y - stand.y) <= 3 ? stand.y : here.y,
                z: Math.round(here.z + (stand.z - here.z) * k)
              }
              const out = await walk(leg, {
                done: c => Math.hypot(c.x - leg.x, c.z - leg.z) <= 1.5 && Math.abs(c.y - leg.y) <= 2,
                aborted: ctx.cancelled
              })
              if (out?.ok === true) went = true
            } else {
              const out = await walk(stand, { done: c => same(c, stand), aborted: ctx.cancelled })
              if (out?.ok === true) went = true
            }
          } catch { went = false }
        }
      }
      if (ctx.cancelled?.()) return 'cancelled'
    }
    if (!await equipObsidianPick(ctx)) return 'no_tool'
    if (ctx.cancelled?.()) return 'cancelled'
    if (ctx.hands.canMine(target)) return 'ready'
    if (far() <= beforeDist - 2) {
      ctx.goal?.reached?.('obsidian:approach')
      return 'approached'
    }
  }
  return 'failed'
}

async function collectObsidian (ctx, { rested, skip }) {
  if (!await equipObsidianPick(ctx)) return false
  if (ctx.cancelled?.()) return true
  const sleep = ctx.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
  const rings = [
    [NEAR_RADIUS, NEAR_HEIGHT, false],
    [MID_RADIUS, MID_HEIGHT, false],
    [FAR_RADIUS, FAR_HEIGHT, true]
  ]
  const seenKeys = new Set()
  let tried = 0
  for (const [radius, height, yieldEvery] of rings) {
    if (ctx.cancelled?.()) return true
    if (tried >= MAX_CANDIDATES) break
    const candidates = await scanObsidianRing(ctx, { rested, skip }, radius, height, yieldEvery)
    for (const candidate of candidates) {
      if (ctx.cancelled?.()) return true
      const k = `${candidate.x},${candidate.y},${candidate.z}`
      if (seenKeys.has(k)) continue
      seenKeys.add(k)
      if (++tried > MAX_CANDIDATES) break
      const { x, y, z, block, info } = candidate
      const cell = { x, y, z }
      const target = makeTarget(cell, block)
      const feet = ctx.getFeet?.()
      const beforeDist = feet ? Math.hypot(x + 0.5 - feet.x, y - feet.y, z + 0.5 - feet.z) : Infinity
      const miss = () => {
        if (ctx.cancelled?.()) return
        const nowFeet = ctx.getFeet?.()
        const afterDist = nowFeet ? Math.hypot(x + 0.5 - nowFeet.x, y - nowFeet.y, z + 0.5 - nowFeet.z) : Infinity
        if (!rested.miss(cell, beforeDist, afterDist)) return
        const why = ctx.hands.reason?.(target)
        ctx.log?.(`プレイヤーモード: obsidian (${x}, ${y}, ${z}) を掘れなかったため、しばらくほかを先に試します${why ? `（${String(why).slice(0, 60)}）` : ''}`)
      }
      let ready = ctx.hands.canMine(target)
      if (!ready) {
        const stands = findObsidianStands(ctx.getBlock, cell, info, feet)
        if (!stands.length) {
          miss()
          continue
        }
        const moved = await moveToSafeStand(ctx, target, stands, beforeDist)
        if (moved === 'cancelled' || moved === 'approached') return true
        if (moved === 'no_tool') return false
        ready = moved === 'ready'
      }
      if (!ready) {
        miss()
        continue
      }
      if (!await equipObsidianPick(ctx)) return false
      if (ctx.cancelled?.()) return true
      if (!ctx.hands.canMine(target)) {
        miss()
        continue
      }
      const beforeInv = obsidianCount(ctx)
      const mined = await ctx.hands.mine(target)
      if (ctx.cancelled?.()) return true
      const afterBlock = ctx.getBlock(x, y, z)
      const broken = mined || (afterBlock?.known === true && afterBlock.name !== 'minecraft:obsidian')
      if (!broken) {
        miss()
        continue
      }
      // Never step into a broken obsidian cell that borders lava or water.
      if (!info.hasFluid && standable(ctx.getBlock, x, y, z) && standClearOfLava(ctx.getBlock, cell) && typeof ctx.walk === 'function') {
        await ctx.walk({ x: x + 0.5, y, z: z + 0.5 })
      }
      for (let waited = 0; waited < 1200 && !ctx.cancelled?.() && obsidianCount(ctx) <= beforeInv; waited += 100) {
        await sleep(100)
      }
      if (obsidianCount(ctx) <= beforeInv) {
        if (info.hasBelowLava) {
          noteBelowLavaLoss(ctx, cell)
          ctx.log?.(`プレイヤーモード: 下が溶岩の黒曜石 (${x}, ${y}, ${z}) は破壊できましたが、所持数の増加を確認できませんでした`)
        } else {
          const heldName = ctx.runtime?.raw?.()?.heldItem?.name ?? '不明'
          ctx.log?.(`プレイヤーモード: 黒曜石 (${x}, ${y}, ${z}) は破壊できましたが、所持数の増加を確認できませんでした（手持ち: ${heldName}）`)
        }
      }
      return true
    }
  }
  return false
}

module.exports = { collectObsidian, scanObsidian, belowLavaSuppressed, noteBelowLavaLoss, makeTarget }
