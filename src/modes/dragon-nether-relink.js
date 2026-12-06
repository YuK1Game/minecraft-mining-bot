'use strict'

const { framePlan, nearestGate, cell, center, distance, held, floor, air, pending, live, place } = require('./dragon-nether-portal')
const { recordStep, reachable, sectors } = require('./dragon-nether-route')
const { clearLine } = require('./house/house-steps')

// Bedrock Nether portal search radius is 16 blocks in the Nether (128 in the Overworld).
// Keep a safety margin so both Nether->Overworld and Overworld->Nether reliably link to homeGate.
const LINK_TOLERANCE = 12
const RELINK_OBSIDIAN = 10
const RELINK_COBBLE = 10
const MIN_SAFE_NETHER_Y = 34
const MAX_RELINK_STEPS = 40
const LAVA_BUFFER_H = 3
const DIRECTIONS = [[1, 0], [0, 1], [-1, 0], [0, -1]]

const isLavaOrFire = block => block?.known === true && /lava|fire|magma/.test(block.name ?? '')
const danger = block => !block?.known || /lava|fire|magma|gravel/.test(block.name ?? '') || Boolean(block.extra?.length)

function idealNetherCoords (homeGate) {
  if (!homeGate || !Number.isFinite(homeGate.x) || !Number.isFinite(homeGate.z)) return null
  return { x: Math.floor(homeGate.x / 8), z: Math.floor(homeGate.z / 8) }
}

function gateDrift (homeGate, netherGate) {
  const ideal = idealNetherCoords(homeGate)
  if (!ideal || !netherGate || !Number.isFinite(netherGate.x) || !Number.isFinite(netherGate.z)) return 0
  return Math.max(Math.abs(netherGate.x - ideal.x), Math.abs(netherGate.z - ideal.z))
}

function isGateLinked (homeGate, netherGate, tolerance = LINK_TOLERANCE) {
  if (!homeGate || !netherGate) return true
  return gateDrift(homeGate, netherGate) <= tolerance
}

// Never move toward or build near lava/fire/magma, and never descend near the Nether lava sea (Y <= 31).
function nearLava (getBlock, pos, radiusH = LAVA_BUFFER_H, radiusDown = 2, radiusUp = 2) {
  if (!pos || !Number.isFinite(pos.y) || pos.y < MIN_SAFE_NETHER_Y) return true
  for (let dx = -radiusH; dx <= radiusH; dx++) {
    for (let dz = -radiusH; dz <= radiusH; dz++) {
      for (let dy = -radiusDown; dy <= radiusUp; dy++) {
        if (isLavaOrFire(getBlock(pos.x + dx, pos.y + dy, pos.z + dz))) return true
      }
    }
  }
  return false
}

function siteHasLava (getBlock, origin) {
  if (!origin || origin.y < MIN_SAFE_NETHER_Y) return true
  for (let x = -3 - LAVA_BUFFER_H; x <= 4 + LAVA_BUFFER_H; x++) {
    for (let z = -2 - LAVA_BUFFER_H; z <= 1 + LAVA_BUFFER_H; z++) {
      for (let y = -2; y <= 5; y++) {
        if (isLavaOrFire(getBlock(origin.x + x, origin.y + y, origin.z + z))) return true
      }
    }
  }
  return false
}

function findSafeNetherPortalSite (ctx, ideal, { maxRadius = 10 } = {}) {
  const base = cell(ctx.getFeet())
  const cache = new Map()
  const get = (x, y, z) => {
    const key = `${x},${y},${z}`
    if (!cache.has(key)) cache.set(key, ctx.getBlock(x, y, z))
    return cache.get(key)
  }
  let best = null
  let bestScore = Infinity
  for (const dy of [0, -1, 1, -2, 2]) {
    const y = base.y + dy
    if (y < MIN_SAFE_NETHER_Y) continue
    for (let r = 0; r <= maxRadius; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue
          const o = { x: base.x + dx, y, z: base.z + dz }
          const portalCenter = { x: o.x + 1, z: o.z }
          const drift = Math.max(Math.abs(portalCenter.x - ideal.x), Math.abs(portalCenter.z - ideal.z))
          if (drift > LINK_TOLERANCE) continue
          let clear = true
          for (let x = -3; x <= 4 && clear; x++) {
            for (let z = -2; z <= 1 && clear; z++) {
              clear = floor(get(o.x + x, o.y - 1, o.z + z))
              for (let h = 0; h < (z === 0 || z === -1 ? 5 : 2) && clear; h++) {
                clear = air(get(o.x + x, o.y + h, o.z + z))
              }
            }
          }
          if (!clear || siteHasLava(get, o)) continue
          const score = drift * 4 + Math.hypot(dx, dz)
          if (score < bestScore) {
            bestScore = score
            best = o
          }
        }
      }
    }
  }
  return best
}

function relinkMaterialsMissing (ctx, n) {
  let needObsidian = RELINK_OBSIDIAN
  let needCobble = RELINK_COBBLE
  if (n.relinkSite) {
    const missing = framePlan(n.relinkSite).filter(step => ctx.getBlock(step.position.x, step.position.y, step.position.z)?.name !== step.item)
    needObsidian = missing.filter(step => step.item === 'minecraft:obsidian').length
    needCobble = missing.filter(step => step.item === 'minecraft:cobblestone').length
  }
  const haveObsidian = held(ctx, 'minecraft:obsidian')
  if (haveObsidian < needObsidian) return { name: 'obsidian', need: needObsidian, have: haveObsidian }
  const haveFlint = held(ctx, 'minecraft:flint_and_steel')
  if (haveFlint < 1) return { name: 'flint_and_steel', need: 1, have: haveFlint }
  const haveCobble = held(ctx, 'minecraft:cobblestone')
  if (haveCobble < needCobble) return { name: 'cobblestone', need: needCobble, have: haveCobble }
  return null
}

function recordOverworldArrivalGate (ctx, n) {
  if (!n.homeGate) return null
  const at = cell(ctx.getFeet())
  const arrivedGate = nearestGate(ctx.getBlock, at, 10)
  if (!arrivedGate) return null
  if (distance(arrivedGate, n.homeGate) < 8) return arrivedGate
  const list = n.extraOverworldGates ??= []
  if (!list.some(g => distance(g, arrivedGate) < 6)) {
    list.push({
      x: arrivedGate.x,
      y: arrivedGate.y,
      z: arrivedGate.z,
      at: Date.now(),
      fromNetherGate: n.gate ? { x: n.gate.x, y: n.gate.y, z: n.gate.z } : null
    })
    ctx.log?.(`ネザー遠征: 本拠点ゲートとは別の地上ゲート (${arrivedGate.x}, ${arrivedGate.y}, ${arrivedGate.z}) を記録しました（本拠点ゲートから約 ${Math.round(distance(arrivedGate, n.homeGate))}m）`)
  }
  if (!n.relinkAborted) n.relinkNeeded = true
  return arrivedGate
}

async function hotbar (ctx, name) {
  const stacks = () => (ctx.runtime.inventory()?.items ?? []).filter(i => i.name === name && i.count > 0)
  let item = stacks().find(i => i.slot >= 0 && i.slot < 9)
  if (!item && stacks().length && live(ctx)) {
    await ctx.operations.inventory.equip(stacks()[0].slot)
    item = stacks().find(i => i.slot >= 0 && i.slot < 9)
  }
  return item?.slot ?? null
}

async function safeTunnelToward (ctx, n, at, ideal) {
  if (at.y < MIN_SAFE_NETHER_Y) return null
  const dirs = DIRECTIONS.slice().sort(([x, z], [u, v]) => (u - x) * (ideal.x - at.x) + (v - z) * (ideal.z - at.z))
  for (const [dx, dz] of dirs) {
    const x = at.x + dx
    const z = at.z + dz
    // Only dig in directions that do not move away from ideal.
    if (Math.hypot(x - ideal.x, z - ideal.z) > Math.hypot(at.x - ideal.x, at.z - ideal.z) + 0.5) continue
    const low = ctx.getBlock(x, at.y, z)
    const high = ctx.getBlock(x, at.y + 1, z)
    if (danger(low) || danger(high) || !floor(ctx.getBlock(x, at.y - 1, z))) continue
    if (![low, high].every(b => air(b) || b.name === 'minecraft:netherrack')) continue
    if (nearLava(ctx.getBlock, { x, y: at.y, z })) continue
    const y = high.name === 'minecraft:netherrack' ? at.y + 1 : low.name === 'minecraft:netherrack' ? at.y : null
    if (y === null) continue
    if (DIRECTIONS.some(([sx, sz]) => danger(ctx.getBlock(x + sx, y, z + sz))) || danger(ctx.getBlock(x, y + 1, z))) continue
    if (!live(ctx) || !await ctx.hands.pick({ x, y, z })) break
    if (await ctx.hands.mine({ x, y, z })) {
      n.relinkTunnel = { x, y: at.y, z }
      return pending('溶岩を避けて本拠点ゲートの 1/8 方向へ安全な通路を掘ります')
    }
  }
  return null
}

function adoptLinkedGate (ctx, n, gate) {
  if (n.gate && distance(n.gate, gate) >= 4) {
    const old = n.oldGates ??= []
    if (!old.some(g => distance(g, n.gate) < 4)) old.push({ x: n.gate.x, y: n.gate.y, z: n.gate.z })
  }
  n.gate = { x: gate.x, y: gate.y, z: gate.z }
  n.relinkNeeded = false
  delete n.relinkSite
  delete n.relinkSteps
  delete n.relinkVisits
  delete n.relinkTunnel
  n.route = []
  n.sheltered = false
  delete n.shelter
  ctx.log?.(`ネザー遠征: 本拠点ゲートの 1/8 付近のネザー側ゲート (${gate.x}, ${gate.y}, ${gate.z}) を帰還ゲートに設定しました`)
  return pending('本拠点ゲートへつながるネザー側ゲートを記録しました')
}

async function relinkNetherGate (ctx, n) {
  if (!n.homeGate || !n.gate || n.relinkAborted) return null
  if (isGateLinked(n.homeGate, n.gate)) {
    if (n.relinkNeeded) n.relinkNeeded = false
    return null
  }
  const ideal = idealNetherCoords(n.homeGate)
  if (!ideal) return null
  const at = cell(ctx.getFeet())

  // If a linked portal already exists nearby in the Nether, adopt it immediately.
  const existing = nearestGate(ctx.getBlock, at, 10)
  if (existing && isGateLinked(n.homeGate, existing)) {
    return adoptLinkedGate(ctx, n, existing)
  }

  // Require full portal materials before moving away from the arrival gate to build.
  const missingMat = relinkMaterialsMissing(ctx, n)
  if (missingMat) {
    n.relinkNeeded = true
    if (!n.returning) {
      n.returning = 'relink'
      ctx.log?.(`ネザー遠征: ネザー側ゲート (${n.gate.x}, ${n.gate.y}, ${n.gate.z}) が本拠点ゲートの 1/8 (${ideal.x}, ${ideal.z}) から離れているため、${missingMat.name} (${missingMat.have}/${missingMat.need}) を地上で補充して作り直します`)
    }
    return null
  }

  // Continue an in-progress safe 2-high step into netherrack.
  if (n.relinkTunnel) {
    const p = n.relinkTunnel
    if (distance(p, at) <= 2 && !(p.x === at.x && p.y === at.y && p.z === at.z) && !nearLava(ctx.getBlock, p)) {
      const head = { x: p.x, y: p.y + 1, z: p.z }
      const wall = [head, p].find(q => ctx.getBlock(q.x, q.y, q.z)?.name === 'minecraft:netherrack')
      if (wall && ctx.hands.canMine?.(wall)) {
        if (live(ctx) && await ctx.hands.pick(wall)) await ctx.hands.mine(wall)
        return pending('溶岩を避けて 1/8 方向への安全な通路を広げています')
      }
      if (air(ctx.getBlock(head.x, head.y, head.z)) && air(ctx.getBlock(p.x, p.y, p.z)) && floor(ctx.getBlock(p.x, p.y - 1, p.z))) {
        if (live(ctx) && await ctx.hands.walk(center(p))) recordStep(n, cell(ctx.getFeet()))
        delete n.relinkTunnel
        return pending('本拠点ゲートの 1/8 付近へ進んでいます')
      }
    }
    delete n.relinkTunnel
  }

  // Check if a portal was already lit at relinkSite.
  if (n.relinkSite) {
    const created = nearestGate(ctx.getBlock, { x: n.relinkSite.x + 1, y: n.relinkSite.y + 1, z: n.relinkSite.z }, 4)
    if (created && isGateLinked(n.homeGate, created)) {
      return adoptLinkedGate(ctx, n, created)
    }
    if (siteHasLava(ctx.getBlock, n.relinkSite)) {
      delete n.relinkSite
    }
  }

  if (!n.relinkSite) {
    const site = findSafeNetherPortalSite(ctx, ideal)
    if (site) {
      n.relinkSite = site
      return pending(`本拠点ゲートの 1/8 付近 (${site.x}, ${site.y}, ${site.z}) に安全なゲート建設地点を記録しました`)
    }
    n.relinkSteps = (n.relinkSteps ?? 0) + 1
    if (n.relinkSteps > MAX_RELINK_STEPS) {
      n.relinkAborted = true
      n.relinkNeeded = false
      delete n.relinkVisits
      ctx.log?.(`ネザー遠征: 溶岩を避けて本拠点ゲートの 1/8 (${ideal.x}, ${ideal.z}) 付近へ安全にゲートを置ける場所が見つからなかったため、無理に寄らず既存ゲートを維持します`)
      return null
    }
    const visits = n.relinkVisits ??= {}
    const currentDist = Math.hypot(at.x - ideal.x, at.z - ideal.z)
    const safeChoices = reachable(ctx)
      .filter(p => distance(at, p) >= 2 && distance(at, p) <= 10 && !nearLava(ctx.getBlock, p))
      .sort((a, b) => {
        const sa = (visits[sectors(a)] ?? 0) * 12 + Math.hypot(a.x - ideal.x, a.z - ideal.z)
        const sb = (visits[sectors(b)] ?? 0) * 12 + Math.hypot(b.x - ideal.x, b.z - ideal.z)
        return sa - sb
      })
    const closer = safeChoices.find(p => Math.hypot(p.x - ideal.x, p.z - ideal.z) < currentDist - 0.5)
    const next = closer ?? safeChoices[0]
    if (next && live(ctx)) {
      const key = sectors(next)
      visits[key] = (visits[key] ?? 0) + 1
      if (await ctx.hands.walk(center(next))) {
        recordStep(n, cell(ctx.getFeet()))
        return pending(`溶岩を避けて本拠点ゲートの 1/8 (${ideal.x}, ${ideal.z}) 付近へ移動しています`)
      }
    }
    const dug = await safeTunnelToward(ctx, n, at, ideal)
    if (dug) return dug
    n.relinkAborted = true
    n.relinkNeeded = false
    delete n.relinkVisits
    ctx.log?.(`ネザー遠征: 溶岩を避けて 1/8 (${ideal.x}, ${ideal.z}) 付近へ進む安全な経路がないため、既存ゲートを維持します`)
    return null
  }

  const origin = n.relinkSite
  if (distance(ctx.getFeet(), origin) > 12) {
    const safeChoices = reachable(ctx)
      .filter(p => !nearLava(ctx.getBlock, p))
      .sort((a, b) => distance(a, origin) - distance(b, origin))
    if (safeChoices.length && live(ctx)) {
      await ctx.hands.walk(center(safeChoices[0]))
    }
    return pending('記録済みの 1/8 ゲート建設地点へ安全に戻っています')
  }

  const plan = framePlan(origin)
  const missing = plan.filter(step => ctx.getBlock(step.position.x, step.position.y, step.position.z)?.name !== step.item)
  if (missing.length) {
    const step = missing[0]
    const target = ctx.getBlock(step.position.x, step.position.y, step.position.z)
    if (!air(target)) {
      delete n.relinkSite
      return pending('建設地点の空きが変わったため、安全な場所を探し直します')
    }
    return place(ctx, step)
  }

  const foot = { x: origin.x + 1, y: origin.y, z: origin.z }
  const top = { x: foot.x + 0.5, y: foot.y + 1, z: foot.z + 0.5 }
  const here = ctx.getFeet()
  const eye = { x: here.x, y: here.y + 1.62, z: here.z }
  if (distance(eye, top) > 4.2 || eye.y <= top.y || !clearLine(ctx.getBlock, eye, top, foot)) {
    const stand = { x: top.x, y: foot.y, z: foot.z + 1.5 }
    if (!nearLava(ctx.getBlock, cell(stand)) && live(ctx)) await ctx.hands.walk(stand)
    return pending('新しいネザー側ゲートへ点火できる位置へ移動します')
  }
  const slot = await hotbar(ctx, 'minecraft:flint_and_steel')
  if (slot != null && live(ctx)) {
    await ctx.operations.interactions.useDragonItem({ item: 'minecraft:flint_and_steel', position: foot, slot })
  }
  return pending('本拠点ゲートへつながる新しいネザー側ゲートの点火を確認しています')
}

module.exports = {
  LINK_TOLERANCE,
  RELINK_OBSIDIAN,
  RELINK_COBBLE,
  MIN_SAFE_NETHER_Y,
  idealNetherCoords,
  gateDrift,
  isGateLinked,
  isLavaOrFire,
  nearLava,
  findSafeNetherPortalSite,
  relinkMaterialsMissing,
  recordOverworldArrivalGate,
  relinkNetherGate
}
