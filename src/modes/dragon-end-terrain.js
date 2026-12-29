'use strict'

const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const air = b => b?.known === true && /^minecraft:(?:air|cave_air|void_air)$/.test(b.name) && !b.extra?.length
const ground = b => b?.known === true && /^minecraft:(?:end_stone|obsidian|bedrock|cobblestone|cobbled_deepslate|dirt)$/.test(b.name) && !b.extra?.length
const cell = p => ({ x: Math.floor(p.x), y: Math.floor(p.y + 0.001), z: Math.floor(p.z) })
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
const center = p => ({ x: p.x + 0.5, z: p.z + 0.5, y: p.y })

// The central return fountain has a bedrock rim three blocks from its pillar.
// Read both together: air on some other floor cannot attest a closed portal.
function fountain (get, feet = null) {
  for (let y = 35; y <= 110; y++) {
    const pillar = get(0, y, 0), choices = []
    if (!pillar?.known || pillar.name !== 'minecraft:bedrock') continue
    for (const [x, z] of SIDES) {
      const edge = get(3 * x, y, 3 * z)
      if (!edge?.known || edge.name !== 'minecraft:bedrock') continue
      const portal = { x: 2 * x, z: 2 * z, y }, inside = get(portal.x, y, portal.z)
      if (inside?.known !== true || !(air(inside) || inside.name === 'minecraft:end_portal')) continue
      const rim = { x: 3 * x, z: 3 * z, y: y + 1 }
      // On a sloping island the closest side can be a three-block
      // cliff. Prefer a rim with a full approach at most one step down.
      const outside = [y, y + 1].some(h => stand(get, 4 * x, h, 4 * z) && air(get(4 * x, y + 2, 4 * z)))
      const near = feet ? distance(feet, center(rim)) : 0
      const clear = stand(get, rim.x, rim.y, rim.z) && air(get(portal.x, y + 1, portal.z))
      const cost = near + (!clear || !outside && near > 0.72 ? 50 : 0)
      choices.push({ cost, bowl: { open: inside.name === 'minecraft:end_portal', portal, rim } })
    }
    if (choices.length) return choices.sort((a, b) => Number(b.bowl.open) - Number(a.bowl.open) || a.cost - b.cost)[0].bowl
  }
  return null
}

function stand (get, x, y, z) {
  return ground(get(x, y - 1, z)) && air(get(x, y, z)) && air(get(x, y + 1, z))
}

// Pick a reachable short leg across known island ground. The search can go
// around a spike. Never choose an unknown or unsupported footstep over the void.
function nextGround (get, feet, target, avoid = () => false) {
  const nodes = reachable(get, feet, avoid)
  let best = null, bestScore = distance(center(nodes[0]), target)
  for (const node of nodes) {
    const score = distance(center(node), target)
    if (score < bestScore) { best = node; bestScore = score }
  }
  return best && center(best)
}

// Try separate bearings if one escape is refused.
function escapeGround (get, feet, avoid, score) {
  const choices = [], base = score(feet)
  for (const at of reachable(get, feet, avoid).slice(1)) {
    const p = center(at), value = score(p)
    if (value > base + 0.2) choices.push({ p, value })
  }
  const out = []
  for (const { p } of choices.sort((a, b) => b.value - a.value)) {
    if (out.every(q => distance(q, p) >= 3)) out.push(p)
    if (out.length >= 4) break
  }
  return out
}

function reachable (get, feet, avoid) {
  const start = cell(feet), nodes = [start], seen = new Set([`${start.x},${start.y},${start.z}`])
  for (let n = 0; n < nodes.length && n < 450; n++) {
    const from = nodes[n]
    for (const [dx, dz] of SIDES) {
      const x = from.x + dx, z = from.z + dz
      if (Math.hypot(x - start.x, z - start.z) > 8) continue
      for (const dy of [0, 1, -1]) {
        const y = from.y + dy, key = `${x},${y},${z}`
        if (seen.has(key) || !stand(get, x, y, z) || avoid({ x, y, z }) ||
            dy > 0 && !air(get(from.x, from.y + 2, from.z)) || dy < 0 && !air(get(x, from.y + 1, z))) continue
        seen.add(key)
        const node = { x, y, z }
        nodes.push(node)
        break
      }
    }
  }
  return nodes
}

// Look for a two-block-high refuge on reachable End stone. A roof this low
// excludes Endermen; never move toward a known breath cloud to reach it.
function findShelter (get, feet, danger) {
  const here = cell(feet), stone = b => ground(b) && b.name === 'minecraft:end_stone'
  const options = reachable(get, feet, q => danger(center(q))).filter(({ x, y, z }) =>
    Math.abs(y - here.y) <= 2 && stand(get, x, y, z) && !danger(center({ x, y, z })) &&
    stone(get(x, y + 2, z)) && SIDES.some(([dx, dz]) => stone(get(x + dx, y + 1, z + dz))))
    .map(center)
  options.sort((a, b) => distance(a, feet) - distance(b, feet))
  return options[0] ?? null
}

// Walk across the incoming flight line on the inner island while food
// regenerates health. Leave a wide berth around the landing site and
// never choose a confined stair or a step closer to a nearby dragon.
function healingSteps (get, feet, arena, dragon, danger) {
  const here = cell(feet), r = distance(feet, arena), gap = distance(feet, dragon)
  if (r < 20 || r > 51 || !stand(get, here.x, here.y, here.z)) return []
  const avoid = q => {
    const p = center(q), radius = distance(p, arena)
    return radius < 20 || radius > Math.max(r, 31) || Math.abs(q.y - here.y) > 1 ||
      !air(get(q.x, q.y + 2, q.z)) || danger(p) || distance(p, dragon) < Math.min(12, gap)
  }
  const score = p => {
    const lateral = ((feet.x - arena.x) * (p.z - feet.z) - (feet.z - arena.z) * (p.x - feet.x)) / r
    return Math.abs(lateral) + 0.12 * lateral - 0.35 * Math.abs(distance(p, arena) - 28) +
      0.6 * Math.min(distance(p, dragon), 18)
  }
  return escapeGround(get, feet, avoid, score).filter(p => distance(p, feet) >= 3)
}

async function bridge (ctx, current) {
  const { runtime, operations, getBlock } = ctx
  const below = { x: current.x, y: current.y - 1, z: current.z }
  if (!ground(getBlock(below.x, below.y, below.z))) return false
  const position = { ...below, x: below.x - 1 }
  if (![0, 1, 2].every(dy => air(getBlock(position.x, position.y + dy, position.z)))) return false
  const material = () => runtime.inventory()?.items?.filter(i => i.count > 0 && ['minecraft:cobblestone','minecraft:cobbled_deepslate','minecraft:dirt'].includes(i.name)) ?? []
  let item = material().find(i => i.slot < 9)
  if (!item && material().length) {
    await operations.inventory.equip(material()[0].slot)
    if (ctx.cancelled?.()) return false
    item = material().find(i => i.slot < 9)
  }
  if (!item) return false
  const options = { position, clicked: below, face: 4, slot: item.slot }
  if (!operations.interactions.previewPlaceAgainst(options).ready) return false
  const result = await operations.interactions.placeAgainst(options)
  return result?.serverConfirmed === true && ground(getBlock(position.x, position.y, position.z))
}

module.exports = { nextGround, escapeGround, fountain, cell, center, distance, ground, air, SIDES, bridge, findShelter, healingSteps }
