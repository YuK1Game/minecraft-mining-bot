'use strict'

const { walkableCells } = require('./player-drops')
const { cell, center, distance, floor, air, live, pending } = require('./dragon-nether-portal')
const { wrap } = require('../common/work-spans')

const sectors = p => [Math.floor(p.x / 8), Math.floor(p.y / 5), Math.floor(p.z / 8)].join(',')
const cellKey = p => `${p.x},${p.y},${p.z}`
const same = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z
const nearby = (ctx, radius) => ctx.runtime.host().entities.nearby(ctx.where(), { kind: 'all', radius })
  .filter(a => a.dimension === 'nether' && a.alive !== false && a.positionKnown === true && a.position)
const blockAt = (ctx, p) => ctx.getBlock(p.x, p.y, p.z)
const directions = [[1, 0], [0, 1], [-1, 0], [0, -1]]
const HEADINGS = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]]
const isBrick = b => b?.known === true && /^minecraft:nether_bricks?$/.test(b.name)
const isLava = b => b?.known === true && (/lava/.test(b.name ?? '') || Boolean(b.extra?.some(e => /lava/.test(e?.name ?? ''))))
const danger = b => !b?.known || /lava|fire|magma|gravel/.test(b.name ?? '') || Boolean(b.extra?.length)
const lavaNear = (ctx, p) => {
  for (let dy = -1; dy <= 2; dy++) {
    for (const [dx, dz] of [[0, 0], ...directions]) {
      if (isLava(ctx.getBlock(p.x + dx, p.y + dy, p.z + dz))) return true
    }
  }
  return false
}
const failCount = (bucket, p) => bucket?.[cellKey(p)] ?? 0
function markFail (bucket, p) {
  const key = cellKey(p)
  bucket[key] = (bucket[key] ?? 0) + 1
  const keys = Object.keys(bucket)
  if (keys.length > 64) {
    for (const old of keys.slice(0, keys.length - 64)) delete bucket[old]
  }
}
function ensureHeading (nether, at) {
  if (!Number.isInteger(nether.headingIndex)) nether.headingIndex = 0
  if (!nether.heading) {
    const [dx, dz] = HEADINGS[nether.headingIndex % HEADINGS.length]
    nether.heading = { x: at.x + dx * 2000, y: at.y, z: at.z + dz * 2000 }
  }
  return nether.heading
}
function rotateHeading (nether, at) {
  const next = ((Number.isInteger(nether.headingIndex) ? nether.headingIndex : 0) + 1) % HEADINGS.length
  nether.headingIndex = next
  const [dx, dz] = HEADINGS[next]
  nether.heading = { x: at.x + dx * 2000, y: at.y, z: at.z + dz * 2000 }
  return nether.heading
}

// Inspect only received block samples. A connected mass of bricks guides
// exploration; it is never counted as a kill or an item acquisition.
const findBricks = wrap('dragon-nether.fortress', (getBlock, from) => {
  let best = null
  for (let x = from.x - 20; x <= from.x + 20; x += 2) for (let z = from.z - 20; z <= from.z + 20; z += 2) for (let y = from.y - 8; y <= from.y + 8; y++) {
    if (!isBrick(getBlock(x, y, z)) || !isBrick(getBlock(x + 1, y, z)) || !isBrick(getBlock(x, y, z + 1))) continue
    const p = { x, y, z }
    if (!best || distance(from, p) < distance(from, best)) best = p
  }
  return best
})

function reachable (ctx) {
  return [...walkableCells(ctx.where(), ctx.getBlock, ctx.runtime.host().world.revision?.()).values()]
}

function recordStep (nether, pos) {
  const route = nether.route ??= []
  const old = route.findIndex(p => same(p, pos))
  if (old >= 0) route.splice(old + 1)
  else if (!route.length || distance(pos, route.at(-1)) >= 3) route.push(pos)
}

async function walkTo (ctx, p) {
  return live(ctx) && await ctx.hands.walk(center(p))
}

async function retrieve (ctx, nether, drops) {
  const candidates = reachable(ctx)
  for (const drop of drops) {
    const stand = candidates.find(p => Math.abs(p.x + 0.5 - drop.position.x) < 1.2 && Math.abs(p.z + 0.5 - drop.position.z) < 1.2 && Math.abs(p.y - drop.position.y) <= 0.8)
    if (!stand) continue
    if (await walkTo(ctx, stand)) recordStep(nether, cell(ctx.getFeet()))
    return pending('足場のあるドロップに近づき、持ち物の受信で回収を確認します')
  }
  return null
}

async function returnAlongRoute (ctx, nether) {
  const at = cell(ctx.getFeet()), route = nether.route ??= []
  while (route.length && distance(route.at(-1), at) < 1.8) route.pop()
  if (distance(at, nether.gate) <= 6) return null
  const choices = reachable(ctx)
  // A crumb is removed only after reaching it. On reconnect or a knockback,
  // reconnect to a received reachable segment nearer the gate.
  for (let i = 0; i < route.length; i++) {
    if (distance(route[i], at) > 13) continue
    if (!choices.some(p => same(p, route[i]))) continue
    const target = route[i]
    if (await walkTo(ctx, target)) route.splice(i)
    return pending('記録済みの退路をゲートまで戻ります')
  }
  if (route.length && distance(route.at(-1), at) <= 15) await walkTo(ctx, route.at(-1))
  return pending('足元と、確認済みの帰路への合流点を照合しています')
}

function tunnelClearCells (from, to) {
  const dy = to.y - from.y
  if (dy === -1) return [{ x: to.x, y: to.y + 2, z: to.z }, { x: to.x, y: to.y + 1, z: to.z }, { x: to.x, y: to.y, z: to.z }]
  return [{ x: to.x, y: to.y + 1, z: to.z }, { x: to.x, y: to.y, z: to.z }]
}

function tunnelCandidate (ctx, nether, from, to) {
  const dx = to.x - from.x, dz = to.z - from.z, dy = to.y - from.y
  if (Math.abs(dx) + Math.abs(dz) !== 1 || dy < -1 || dy > 1) return null
  if (!floor(ctx.getBlock(to.x, to.y - 1, to.z))) return null
  if (lavaNear(ctx, to)) return null
  if (dy === 1 && !air(ctx.getBlock(from.x, from.y + 2, from.z))) return null
  const cells = tunnelClearCells(from, to)
  if (!cells.every(c => { const b = blockAt(ctx, c); return !danger(b) && (air(b) || b.name === 'minecraft:netherrack') })) return null
  const wall = cells.find(c => blockAt(ctx, c)?.name === 'minecraft:netherrack')
  if (!wall) return null
  if (failCount(nether.digFails, wall) >= 2) return null
  const topY = cells[0].y
  if (danger(ctx.getBlock(to.x, topY + 1, to.z))) return null
  for (const c of cells) {
    if (directions.some(([sx, sz]) => danger(ctx.getBlock(c.x + sx, c.y, c.z + sz)))) return null
  }
  return { from, to, wall }
}

async function mineWall (ctx, nether, wall) {
  if (!live(ctx) || typeof ctx.hands?.pick !== 'function' || typeof ctx.hands?.mine !== 'function') return false
  if (!await ctx.hands.pick(wall)) {
    markFail(nether.digFails ??= {}, wall)
    return false
  }
  if (typeof ctx.hands.canMine === 'function' && !ctx.hands.canMine(wall)) {
    markFail(nether.digFails ??= {}, wall)
    return false
  }
  if (await ctx.hands.mine(wall)) return true
  markFail(nether.digFails ??= {}, wall)
  return false
}

async function tunnel (ctx, nether, at, safeCells = []) {
  const goal = (!nether.detourSteps && nether.fortress) ? nether.fortress : ensureHeading(nether, at)
  const dirScore = ([x, z]) => -((x * (goal.x - at.x)) + (z * (goal.z - at.z)))
  const dirs = directions.slice().sort((a, b) => dirScore(a) - dirScore(b))
  const walkFails = nether.walkFails ??= {}

  // 1) Dig safe netherrack directly adjacent to current position (level first, then +/-1 step).
  for (const dy of [0, 1, -1]) {
    for (const [dx, dz] of dirs) {
      const to = { x: at.x + dx, y: at.y + dy, z: at.z + dz }
      const plan = tunnelCandidate(ctx, nether, at, to)
      if (!plan) continue
      if (await mineWall(ctx, nether, plan.wall)) {
        nether.tunnelStep = { ...plan.to }
        return pending('足元と溶岩を確認し、ネザーラックに高さ2の退路を掘ります')
      }
    }
  }

  // 2) Walk to a safe nearby wall face (away from lava) and prepare to tunnel through it.
  const nearbyStands = safeCells
    .filter(p => !same(p, at) && distance(at, p) <= 8 && failCount(walkFails, p) < 2)
    .sort((a, b) => (distance(a, goal) + distance(a, at) * 0.5) - (distance(b, goal) + distance(b, at) * 0.5))
  for (const stand of nearbyStands.slice(0, 24)) {
    let standFailed = false
    for (const dy of [0, 1, -1]) {
      for (const [dx, dz] of dirs) {
        const to = { x: stand.x + dx, y: stand.y + dy, z: stand.z + dz }
        const plan = tunnelCandidate(ctx, nether, stand, to)
        if (!plan) continue
        if (!live(ctx)) return pending('ネザーの探索を中断しました')
        if (await walkTo(ctx, stand)) {
          recordStep(nether, cell(ctx.getFeet()))
          nether.tunnelStep = { ...plan.to }
          return pending('安全なネザーラックの壁へ移動して通路を掘ります')
        }
        markFail(walkFails, stand)
        standFailed = true
        break
      }
      if (standFailed) break
    }
  }

  return null
}

async function stepBacktrack (ctx, nether, at, cells) {
  const route = nether.route ??= []
  const walkFails = nether.walkFails ??= {}
  while (route.length && distance(route.at(-1), at) < 2) route.pop()
  if (!route.length) {
    delete nether.backtrack
    return null
  }
  const start = Math.max(0, route.length - 4)
  const indices = []
  for (let i = start; i < route.length; i++) indices.push(i)
  for (let i = start - 1; i >= 0; i--) indices.push(i)
  for (const i of indices) {
    const target = route[i]
    if (distance(target, at) > 13) continue
    if (failCount(walkFails, target) >= 2) continue
    if (!cells.some(p => same(p, target))) continue
    if (!live(ctx)) return pending('ネザーの探索を中断しました')
    if (await walkTo(ctx, target)) {
      route.splice(i + 1)
      nether.stagnant = 0
      if (nether.backtrack) {
        nether.backtrack.remaining = (nether.backtrack.remaining ?? 1) - 1
        if (nether.backtrack.remaining <= 0 || route.length <= 1) delete nether.backtrack
      }
      return pending('行き止まりのため来た道を戻り、別の方向を探します')
    }
    markFail(walkFails, target)
  }
  delete nether.backtrack
  return null
}

async function survey (ctx, nether, objective = 'blaze') {
  const at = cell(ctx.getFeet())
  if (!nether.backtrack) recordStep(nether, at)
  const walkFails = nether.walkFails ??= {}
  if (nether.tunnelStep) {
    const p = nether.tunnelStep
    const adj = Math.abs(p.x - at.x) + Math.abs(p.z - at.z) === 1 && Math.abs(p.y - at.y) <= 1
    if (adj && !same(p, at)) {
      const clearCells = tunnelClearCells(at, p)
      const wall = clearCells.find(q => blockAt(ctx, q)?.name === 'minecraft:netherrack')
      if (wall) {
        const safe = floor(ctx.getBlock(p.x, p.y - 1, p.z)) && !lavaNear(ctx, p) &&
          (p.y - at.y !== 1 || air(ctx.getBlock(at.x, at.y + 2, at.z))) &&
          !danger(ctx.getBlock(p.x, clearCells[0].y + 1, p.z)) &&
          !clearCells.some(c => directions.some(([sx, sz]) => danger(ctx.getBlock(c.x + sx, c.y, c.z + sz))))
        if (safe && await mineWall(ctx, nether, wall)) {
          return pending('足元に床を残し、横穴の残り1マスを掘ります')
        }
        delete nether.tunnelStep
      } else if (clearCells.every(q => air(blockAt(ctx, q))) && floor(ctx.getBlock(p.x, p.y - 1, p.z)) && !lavaNear(ctx, p)) {
        if (await walkTo(ctx, p)) {
          recordStep(nether, cell(ctx.getFeet()))
          delete nether.tunnelStep
          nether.stagnant = 0
          return pending('掘り終えた横穴を1歩進みます')
        }
        markFail(walkFails, p)
        delete nether.tunnelStep
      } else {
        delete nether.tunnelStep
      }
    } else {
      delete nether.tunnelStep
    }
  }
  const sector = sectors(at), visits = nether.visits ??= {}
  if (!nether.fortress && nether.scanned !== sector) {
    nether.fortress = findBricks(ctx.getBlock, at)
    nether.scanned = sector
  }
  const cells = reachable(ctx)
  const safeCells = cells.filter(p => !lavaNear(ctx, p))

  if (nether.backtrack) {
    const backed = await stepBacktrack(ctx, nether, at, cells)
    if (backed) return backed
  }

  const goal = objective === 'magma' ? null : objective === 'piglin' ? nether.piglinSite ?? null : objective === 'wart' ? nether.fortress : nether.blazeSite ?? nether.fortress
  const target = !nether.detourSteps && goal && distance(at, goal) > 7 ? goal : null
  const heading = ensureHeading(nether, at)

  const pickWalkCandidates = (targetRef, minDist, maxDist, maxVisits) => {
    const pool = safeCells.filter(p => {
      const d = distance(at, p)
      return d >= minDist && d <= maxDist && sectors(p) !== sector && failCount(walkFails, p) < 2 && (visits[sectors(p)] ?? 0) < maxVisits
    })
    const score = p => (visits[sectors(p)] ?? 0) * 16 + distance(p, targetRef) - distance(p, at) * 0.25
    pool.sort((a, b) => score(a) - score(b))
    return pool
  }

  const tryWalk = async (candidates, message) => {
    for (const p of candidates.slice(0, 4)) {
      if (!live(ctx)) return pending('ネザーの探索を中断しました')
      const key = sectors(p)
      visits[key] = (visits[key] ?? 0) + 1
      if (await walkTo(ctx, p)) {
        recordStep(nether, cell(ctx.getFeet()))
        nether.stagnant = 0
        if (nether.detourSteps > 0) nether.detourSteps -= 1
        return pending(message)
      }
      markFail(walkFails, p)
    }
    return null
  }

  const walkMessage = objective === 'piglin'
    ? '退路を記録しながら交易できるピグリンを探します'
    : target
      ? '退路を記録しながら要塞へ近づきます'
      : '往復できる地形をたどってブレイズを探します'

  const targetRef = target ?? heading
  const walkedFar = await tryWalk(pickWalkCandidates(targetRef, 4, 12, 3), walkMessage)
  if (walkedFar) return walkedFar

  const walkedNear = await tryWalk(pickWalkCandidates(targetRef, 2, 3.99, 3), walkMessage)
  if (walkedNear) return walkedNear

  const dug = await tunnel(ctx, nether, at, safeCells)
  if (dug) {
    nether.stagnant = 0
    return dug
  }

  // Dead end or cliff/lava barrier: penalize this sector, rotate search heading, and try another branch.
  visits[sector] = (visits[sector] ?? 0) + 6
  const newHeading = rotateHeading(nether, at)
  if (goal) nether.detourSteps = 6
  const walkedTurned = await tryWalk(pickWalkCandidates(newHeading, 2, 12, 6), '崖と溶岩を避けて探す向きを変え、別の通路へ進みます')
  if (walkedTurned) return walkedTurned

  const dugTurned = await tunnel(ctx, nether, at, safeCells)
  if (dugTurned) {
    nether.stagnant = 0
    return dugTurned
  }

  // Backtrack along the recorded route to reach an earlier branch before trying the new heading.
  if ((nether.route ?? []).some(p => distance(p, at) >= 2)) {
    nether.backtrack = { remaining: 3 }
    const backed = await stepBacktrack(ctx, nether, at, cells)
    if (backed) return backed
  }

  // Last resort without approaching lava: step to another safe reachable cell to change vantage.
  const fallback = safeCells
    .filter(p => distance(at, p) >= 2 && distance(at, p) <= 12 && failCount(walkFails, p) < 2)
    .sort((a, b) => ((visits[sectors(a)] ?? 0) * 16 + distance(a, newHeading)) - ((visits[sectors(b)] ?? 0) * 16 + distance(b, newHeading)))
  const walkedFallback = await tryWalk(fallback, '崖と溶岩を避けて探す向きを変え、別の通路へ進みます')
  if (walkedFallback) return walkedFallback

  nether.stagnant = (nether.stagnant ?? 0) + 1
  if (nether.stagnant >= 2) {
    nether.walkFails = {}
    nether.digFails = {}
    nether.stagnant = 0
  }
  return pending('崖と溶岩を避けて別の通路を探します')
}

function findWart (ctx, at) {
  for (let r = 1; r <= 9; r++) for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) {
    if (Math.max(Math.abs(x), Math.abs(z)) !== r) continue
    for (let y = at.y - 2; y <= at.y + 2; y++) {
      const p = { x: at.x + x, y, z: at.z + z }
      if (blockAt(ctx, p)?.name === 'minecraft:nether_wart' && ctx.getBlock(p.x, y - 1, p.z)?.name === 'minecraft:soul_sand') return p
    }
  }
  return null
}

module.exports = { nearby, recordStep, retrieve, returnAlongRoute, survey, findWart, reachable, sectors }
