'use strict'

const { standable } = require('./house/house-steps')
const { selectVisibleBlockFace } = require('../combat/aim')
const { sightPassable } = require('../actions/interaction-sight')
const { cellKey } = require('../movement/plan-cache')
const { pickUpSupply } = require('./supply-drops')

const SOIL = /^minecraft:(?:grass_block|dirt|coarse_dirt|rooted_dirt)$/
const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const CARDINAL = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const OFFSETS = [-2, -1, 0, 1, 2].flatMap(dx => [-2, -1, 0, 1, 2].filter(dz => dx !== 0 || dz !== 0).map(dz => [dx, dz]))
const usable = block => block?.known === true && !block.extra?.length && block.natural !== false && !block.protected && !block.protectionSource
const soil = block => usable(block) && SOIL.test(block.name)
const dryFloor = block => block?.known === true && block.boundingBox === 'block' && !block.extra?.length &&
  !/water|lava|fire|magma|cactus|campfire|powder_snow|slab|stairs|wall|fence/.test(block.name) &&
  !/^minecraft:(?:sand|red_sand|gravel)$/.test(block.name)
const distance = (p, feet) => feet ? Math.hypot(feet.x - p.x - 0.5, feet.y - p.y, feet.z - p.z - 0.5) : Infinity

const pickUpStone = ctx => pickUpSupply(ctx, 'cobblestone', 8)

function pickupFloor (getBlock, target, gravel) {
  const below = getBlock(target.x, target.y - 1, target.z)
  if (dryFloor(below)) return true
  if (!gravel || below?.name !== 'minecraft:gravel') return false
  return !require('../quarry/storage/storage-site-terrain').supportIssue(p => getBlock(p.x, p.y, p.z), target)
}

function canCollectBrokenStone (getBlock, target, feet, gravel = false) {
  if (!feet || !pickupFloor(getBlock, target, gravel)) return false
  const dx = Math.abs(feet.x - target.x - 0.5), dz = Math.abs(feet.z - target.z - 0.5), dy = target.y - feet.y
  if (dx <= 1.05 && dz <= 1.05 && dy >= -0.05 && dy <= 2) return true
  // From a neighbouring ledge, one ordinary step down into the broken cell
  // is enough. A one-block-high opening or a deeper drop cannot be a route.
  const adjacent = Math.abs(Math.floor(feet.x) - target.x) + Math.abs(Math.floor(feet.z) - target.z) === 1
  return adjacent && Math.abs(dy + 1) <= 0.05 &&
    [1, 2].every(up => sightPassable(getBlock(target.x, target.y + up, target.z)))
}

// The places a stone can be taken from, best first: a received cell to stand in, the face in sight from it, and
// (forPickup) the broken stone within a step. Lazy: the caller stops at the first ones it needs.
//
// A stone in a cliff face has an open side and no such place. The gathering took its six nearest stones, found no
// place for any of them in 100 ms (「stone … を掘れなかったため、しばらくほかを先に試します」 six at a time, 32 in half an
// hour), and went on a trip of 56 m for four cobblestone with stone all round (live 2026-11-30 13:49 JST). The
// gathering now asks `hasStoneStand` before a stone is one of its six.
// `reach` (the cells walked to from the feet, player-drops.js `walkableCells`) keeps only the places a walk leads to:
// from a ledge or a pit the six stones had places, no walk led to any (six refusals in 90 ms, live 14:33 JST), and
// the trip began as before. With no walk to any, the gathering takes the dig-and-build way to the nearest place.
function * stoneStands (ctx, target, heights, { forPickup = false, reach = null, gravel = false } = {}) {
  const start = ctx.getFeet(), world = { getBlock: ctx.getBlock }
  const faceCenter = { x: target.x + 0.5, y: target.y, z: target.z + 0.5 }
  const stands = OFFSETS.flatMap(([dx, dz]) => heights.map(dy => ({ x: target.x + dx, y: target.y + dy, z: target.z + dz })))
    .sort((a, b) => distance(a, faceCenter) - distance(b, faceCenter) || distance(a, start) - distance(b, start))
  for (const stand of stands) {
    if (reach && !reach.has(cellKey(stand.x, stand.y, stand.z))) continue
    if (!standable(ctx.getBlock, stand.x, stand.y, stand.z)) continue
    const feet = { x: stand.x + 0.5, y: stand.y, z: stand.z + 0.5 }
    if (forPickup && !canCollectBrokenStone(ctx.getBlock, target, feet, gravel)) continue
    const eye = { ...feet, y: feet.y + 1.62 }
    if (!selectVisibleBlockFace({ eye, target, world, maxReach: 4.5 })) continue
    yield feet
  }
}
const hasStoneStand = (ctx, target, heights, options) => !stoneStands(ctx, target, heights, options).next().done

async function walkStoneStand (ctx, target, usableHere, heights, options = {}) {
  let attempts = 0
  for (const feet of stoneStands(ctx, target, heights, options)) {
    if (ctx.cancelled() || attempts >= 3) return false
    attempts++
    if (await ctx.hands.walk(feet) && usableHere()) return true
  }
  return false
}

function surfaceCover (ctx, { rested, skip, floor = -Infinity, gravel = false }) {
  const { getBlock } = ctx
  const shaft = ctx.memory?.early?.mine?.branch?.plan?.shaft
  const reserved = new Set([...(shaft?.columns ?? []), shaft?.ladder?.support, shaft?.approach, shaft?.topLanding]
    .filter(Boolean).map(column => `${Math.floor(column.x)},${Math.floor(column.z)}`))
  const mayCut = (b, p) => p.y >= floor && usable(b) && !skip(b, p) && !reserved.has(`${p.x},${p.z}`)
  function adjacentStone (p) {
    return CARDINAL.map(([dx, dz]) => ({ x: p.x + dx, y: p.y - 1, z: p.z + dz })).filter(face => {
      const stone = getBlock(face.x, face.y, face.z)
      return stone?.name === (gravel ? 'minecraft:gravel' : 'minecraft:stone') && mayCut(stone, face) &&
        pickupFloor(getBlock, face, gravel) &&
        [1, 2].every(up => sightPassable(getBlock(face.x, face.y + up, face.z)))
    })
  }
  function cover (block, p) {
    if (!soil(block) || !mayCut(block, p) || rested.resting(p)) return false
    const above = getBlock(p.x, p.y + 1, p.z)
    if (!surfaceAir(above)) return false
    if (dryFloor(getBlock(p.x, p.y - 1, p.z)) && adjacentStone(p).length > 0) return true
    for (let depth = 1; depth <= 2; depth++) {
      const below = { ...p, y: p.y - depth }, found = getBlock(below.x, below.y, below.z)
      if (!mayCut(found, below)) return false
      if (gravel && found.name === 'minecraft:gravel') {
        return pickupFloor(getBlock, below, true) && CARDINAL.every(([dx, dz]) => {
          const side = getBlock(below.x + dx, below.y, below.z + dz)
          return side?.known === true && !side.extra?.length && !/water|lava/.test(side.name)
        })
      }
      if (!gravel && found.name === 'minecraft:stone') return true
      if (!soil(found)) return false
    }
    return false
  }
  return { cover, adjacentStone, mayCut }
}

const surfaceAir = b => b?.known === true && !b.extra?.length && (AIR.test(b.name) ||
  b.boundingBox === 'empty' && /^minecraft:(?:leaf_litter|short_grass|fern)$/.test(b.name))

// A horizontal surface trip cannot reach a face in a buried cave.
// Require an actual pickup stand or the same dry soil cap that the
// local collector can remove. Recheck on arrival before every dig.
function gravelAccess (ctx, { skip, rested }) {
  const { getBlock } = ctx
  const { cover, mayCut } = surfaceCover(ctx, { skip, rested, gravel: true })
  return p => {
    const rock = getBlock(p.x, p.y, p.z)
    if (rock?.name !== 'minecraft:gravel' || !mayCut(rock, p) || rested.resting(p) || !pickupFloor(getBlock, p, true)) return false
    if (CARDINAL.some(([dx, dz]) => {
      const b = getBlock(p.x + dx, p.y, p.z + dz)
      return !b?.known || b.extra?.length || /water|lava/.test(b.name)
    })) return false
    for (let dy = 0; dy <= 2; dy++) {
      const top = { ...p, y: p.y + dy }
      if (dy && !soil(getBlock(top.x, top.y, top.z))) return false
      if (![1, 2, 3].every(n => surfaceAir(getBlock(top.x, top.y + n, top.z)))) continue
      if (!dy) return hasStoneStand(ctx, p, [0, 1, 2, -1], { forPickup: true, gravel: true })
      return cover(getBlock(top.x, top.y, top.z), top) && hasStoneStand(ctx, top, [1, 0, 2])
    }
    return false
  }
}

// After removing two soil blocks the gravel may be visible from above
// without a place within one step to collect its drop. Cut the lip of
// the two shallow steps first. Keep every floor and a way back up.
function gravelSteps (ctx, p, dx, dz, mayCut, rested) {
  const pos = (n, h) => ({ x: p.x + dx * n, y: p.y + h, z: p.z + dz * n })
  const read = at => ctx.getBlock(at.x, at.y, at.z)
  const clear = (n, h) => surfaceAir(read(pos(n, h)))
  const safe = (n, h) => {
    const at = pos(n, h), block = read(at)
    return dryFloor(block) && usable(block) && mayCut(block, at)
  }
  const drySides = at => CARDINAL.every(([x, z]) => {
    const b = ctx.getBlock(at.x + x, at.y, at.z + z)
    return b?.known === true && !b.extra?.length && !/water|lava|powder_snow|fire/.test(b.name)
  })
  if (read(p)?.name !== 'minecraft:gravel' || !mayCut(read(p), p) || rested.resting(p) ||
      !pickupFloor(ctx.getBlock, p, true) || !drySides(p) ||
      ![1, 2, 3].every(h => clear(0, h)) || !safe(1, 0) || !safe(2, 1) || !safe(3, 2) ||
      !clear(1, 3) || !clear(2, 3) || !clear(2, 4) || !clear(3, 3) || !clear(3, 4)) return null
  const cuts = []
  for (const [n, h] of [[2, 2], [1, 2], [1, 1]]) {
    const at = pos(n, h), block = read(at)
    if (surfaceAir(block)) continue
    if (!soil(block) || !mayCut(block, at) || !drySides(at) || rested.resting(at)) return null
    cuts.push(at)
  }
  return cuts[0] ?? null
}

async function uncoverStone (ctx, { findCells, rested, skip, floor = -Infinity, gravel = false }) {
  const { getBlock, getFeet, hands, cancelled } = ctx
  const start = getFeet()
  if (!start || cancelled() || typeof hands.canMine !== 'function' || typeof hands.mine !== 'function') return false
  const { cover, adjacentStone, mayCut } = surfaceCover(ctx, { rested, skip, floor, gravel })
  const underBody = (p, feet) => !feet || (feet.y > p.y &&
    Math.abs(feet.x - p.x - 0.5) < 0.8 && Math.abs(feet.z - p.z - 0.5) < 0.8)
  const targets = findCells(ctx, cover, 8, 3).slice(0, 3).map(target => ({
    target, eligible: () => cover(getBlock(target.x, target.y, target.z), target)
  }))
  if (gravel && !targets.length) {
    const exposed = findCells(ctx, b => b.name === 'minecraft:gravel', 8, 3)
    for (const p of exposed.slice(0, 16)) for (const [dx, dz] of CARDINAL) {
      const next = () => gravelSteps(ctx, p, dx, dz, mayCut, rested)
      const target = next()
      if (target) targets.push({ target, face: p, eligible: () => {
        const live = next()
        return live && live.x === target.x && live.y === target.y && live.z === target.z
      } })
    }
    targets.sort((a, b) => distance(a.target, start) - distance(b.target, start))
  }
  for (const { target, eligible, face } of targets.slice(0, 3)) {
    if (cancelled()) return false
    const before = distance(target, getFeet())
    const canMineCover = () => !underBody(target, getFeet()) && eligible() && hands.canMine(target)
    if (!canMineCover()) await walkStoneStand(ctx, target, canMineCover, [1, 0, 2])
    if (cancelled()) return false
    if (canMineCover() && await hands.mine(target)) {
      const after = getBlock(target.x, target.y, target.z)
      if (after?.known === true && !after.extra?.length && AIR.test(after.name)) {
        if (face) rested.reconsider(face)
        for (const adjacent of adjacentStone(target)) rested.reconsider(adjacent)
        rested.reconsider({ ...target, y: target.y - 1 })
        ctx.log?.(`プレイヤーモード: ${gravel ? '砂利' : '石'}を採るため、地表の土を除きました（${target.x}, ${target.y}, ${target.z}）`)
        return true
      }
    }
    rested.miss(target, before, distance(target, getFeet()))
  }
  return false
}

module.exports = { uncoverStone, gravelAccess, walkStoneStand, stoneStands, hasStoneStand, canCollectBrokenStone, pickUpStone }
