'use strict'

// On forest soil a stone face may first appear below the third layer of
// dirt. Approach it by reversible single steps, then work sideways at the
// same shallow level. No shaft, surface structures or ore are taken.
const { DEPTH } = require('./stone-depth')
const { cellKey } = require('../movement/plan-cache')
const { workingPickTier } = require('./dragon-supply-kit')
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const ROCK = 'minecraft:stone'
const LITTER = 'minecraft:leaf_litter'
const GROUND = /^minecraft:(?:grass_block|dirt|coarse_dirt|rooted_dirt|stone)$/
const dry = b => b?.known === true && !b.extra?.length && !/water|lava|fire|sand|gravel|magma|powder_snow/.test(b.name ?? '')
const air = b => dry(b) && /^minecraft:(?:air|cave_air)$/.test(b.name)
const ground = b => dry(b) && b.boundingBox === 'block' && GROUND.test(b.name)
const center = p => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 })
const plus = (p, dx, dy, dz) => ({ x: p.x + dx, y: p.y + dy, z: p.z + dz })
const distance = (p, feet) => Math.hypot(p.x + 0.5 - feet.x, p.y - feet.y, p.z + 0.5 - feet.z)
const ahead = (plan, p) => {
  const end = plan.steps.at(-1)
  return (p.x - end.x) * plan.dx + (p.z - end.z) * plan.dz >= 0 && Math.hypot(p.x - end.x, p.z - end.z) <= 9
}

// Re-read the whole cross section before each cut. An open step needs
// three clear cells so the player can jump back up. On the level, two.
function section (get, skip, p, height) {
  if (!ground(get(p.x, p.y - 1, p.z))) return null
  const roof = get(p.x, p.y + height, p.z)
  if (!ground(roof) && !air(roof)) return null
  const dig = []
  for (let dy = height - 1; dy >= 0; dy--) {
    const at = plus(p, 0, dy, 0), b = get(at.x, at.y, at.z)
    if (!dry(b) || b.protected || b.protectionSource || skip(b, at)) return null
    if (air(b)) continue
    if (b.natural === false || (!ground(b) && b.name !== LITTER)) return null
    if (!SIDES.every(([dx, dz]) => dry(get(at.x + dx, at.y, at.z + dz)))) return null
    dig.push({ ...at, name: b.name })
  }
  return dig
}

// Do not invest a staircase in an isolated patch at the edge of a hill.
// Count a small connected face, stopping as soon as it is large enough.
function enoughStone (plan, get, skip) {
  const queue = [plan.steps.at(-1)], seen = new Set()
  let count = 0
  for (const p of queue) {
    const key = cellKey(p.x, p.y, p.z)
    if (seen.has(key)) continue
    seen.add(key)
    if (!ahead(plan, p) || get(p.x, p.y, p.z)?.name !== ROCK) continue
    const dig = section(get, skip, p, 2)
    if (!dig) continue
    count += dig.filter(b => b.name === ROCK).length
    if (count >= 16) return true
    for (const [dx, dz] of SIDES) queue.push(plus(p, dx, 0, dz))
  }
  return false
}

function findSteps (get, skip, reach, floor, feet) {
  for (const entry of reach.values()) {
    const depth = Math.min(DEPTH, entry.y - floor)
    if (depth < 3 || distance(entry, feet) > 16) continue
    const surface = plus(entry, 0, -1, 0), b = get(surface.x, surface.y, surface.z)
    if (!ground(b) || skip(b, surface)) continue
    for (const [dx, dz] of SIDES) {
      const steps = Array.from({ length: depth }, (_, i) => plus(entry, dx * (i + 1), -i - 1, dz * (i + 1)))
      const end = steps.at(-1)
      if (get(end.x, end.y, end.z)?.name !== ROCK) continue
      const plan = { entry, steps, dx, dz }
      if (steps.every(p => section(get, skip, p, 3)?.length) && enoughStone(plan, get, skip)) return plan
    }
  }
  return null
}

function nextCut (plan, get, skip, reach, feet) {
  let stand = plan.entry
  const reachable = p => reach.has(cellKey(p.x, p.y, p.z))
  for (const p of plan.steps) {
    const dig = section(get, skip, p, 3)
    if (!dig) return null
    if (dig.length) return reachable(stand) ? { stand, target: dig[0], at: p, height: 3 } : null
    stand = p
  }
  // Only the half of the working area ahead of the last step. The ground
  // under the stairs remains untouched even when it is the nearest stone.
  const end = stand
  const near = [...reach.values()].filter(p => p.y === end.y && distance(p, center(end)) <= 9)
    .sort((a, b) => distance(a, feet) - distance(b, feet))
  for (const from of near) {
    for (const [x, z] of SIDES) {
      const p = plus(from, x, 0, z)
      if (!ahead(plan, p)) continue
      if (get(p.x, p.y, p.z)?.name !== ROCK) continue
      const dig = section(get, skip, p, 2)
      if (dig?.length) return { stand: from, target: dig[0], at: p, height: 2 }
    }
  }
  return null
}

async function stoneSteps (ctx, { skip, reach, floor }) {
  const { shared, hands, cancelled, getBlock: get } = ctx
  const base = ctx.memory?.early?.waterguard
  const feet = ctx.getFeet()
  const branch = ctx.memory?.early?.mine?.branch
  const preparing = shared.expeditionStarterOnly && ctx.mineSupplyWork && branch?.plan?.shaft &&
    !branch.shaft?.entry && !branch.shaft?.landings?.upper && !branch.pendingAction && !branch.segmentTask && !branch.vein
  if (!feet || !reach || !base?.origin || (base.starter?.ready && !preparing) || !Number.isFinite(floor) ||
    cancelled() || !ctx.runtime.inventory()?.items?.some(i => workingPickTier(i) >= 1)) return false
  let plan = shared.stoneSteps
  if (!plan && Math.abs(feet.y - base.origin.y) <= 3) {
    plan = findSteps(get, skip, reach, floor, feet)
    if (plan) {
      shared.stoneSteps = plan
      ctx.log?.(`プレイヤーモード: ${preparing ? '縦坑用' : '初期拠点用'}の丸石を近くで採るため、地表から高さ ${plan.steps.at(-1).y} まで階段を掘ります`)
    }
  }
  if (!plan) return false
  const abandon = () => { delete shared.stoneSteps; return false }
  if (plan.steps.at(-1).y < floor || distance(plan.entry, feet) > 20) return abandon()
  const cut = nextCut(plan, get, skip, reach, feet)
  if (!cut) return abandon()
  const { stand, target } = cut
  if (distance(stand, feet) > 0.35 && !await hands.walk(center(stand))) return abandon()
  if (cancelled()) return true
  const here = ctx.getFeet()
  if (!here || distance(stand, here) > 0.45) return abandon()
  const { x, y, z, name } = target
  const cell = name === LITTER ? { x, y, z, accessPreparation: 'tree_access', expectedName: name } : { x, y, z }
  if (name === ROCK && !await hands.pick(cell)) return abandon()
  if (cancelled()) return true
  const live = section(get, skip, cut.at, cut.height)?.[0]
  if (live?.name !== name || live.y !== y || !hands.canMine(cell) || !await hands.mine(cell) || !air(get(x, y, z))) return abandon()
  // Only the regular inventory observation advances the material order.
  return true
}

module.exports = { stoneSteps, findSteps, nextCut }
