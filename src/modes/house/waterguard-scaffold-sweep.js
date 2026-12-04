'use strict'

// The finished waterguard keeps none of the Bot's temporary blocks (user 2026-12-05 01:26 JST: 「拠点作るための仮ブロック
// が残ってるけど、今後は仮ブロックはすべて撤去する仕様にしてほしい」). The dig-and-stack way stacks dirt to reach the walls,
// the roof and the doors (player-scaffold-ports.js FILL), and dirt stood in the room's aisles and by the ladder after the
// base was complete; the Bot was boxed in on it for forty minutes (live 2026-12-05 00:12-00:53 JST, (15327,79,11511)).
//
// Two sources, the same `cut` step of the build's own levelling (waterguard-place.js), highest first so that no stack is
// left hanging:
// - the scaffold ledger (scaffold-ledger.js): every pillar and floor block the Bot placed on its way, as long as the
//   received block there is still the one it placed, inside the base's surroundings (REACH around the plot);
// - for blocks stacked before the ledger existed: dirt above the floor inside the levelled plot (dx -1..18, dz -1..17).
//   The plot is levelled before anything is built (waterguard-site.js) and the blueprint has no dirt.
// A blueprint cell is never taken, whatever the ledger says.
const model = require('./waterguard-blueprint')

const SCAFFOLD = /^minecraft:(?:dirt|coarse_dirt)$/
const HEIGHT = 10
const key = p => `${p.x},${p.y},${p.z}`

const REACH = 16, BELOW = 8, ABOVE = 24
const step = position => ({ id: `sweep:${key(position)}`, kind: 'cut', position, cells: [position], component: 'site.sweep', stage: 'B4' })
const unprotected = block => !block.protected && !block.protectionSource
// A temporary block that holds water back stays: beside a water source or a waterlogged wall/stair, taking it lets the
// water out of the base's wall (live 2026-12-05 02:35-02:57 JST: dirt (15342,80,11521) against the waterlogged porch
// wall (15341,80,11521) was refused 「対象の隣に液体・落下ブロックなどがあります。」 every ten minutes).
const WATER = /^minecraft:(?:flowing_)?water$/
const wet = block => block?.known === true && (WATER.test(block.name ?? '') || (block.extra ?? []).some(layer => WATER.test(layer?.name ?? '')))
const SIDES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
// The cut's own exceptions (waterguard-owned-removal.js) stay cuttable: a watered floor slab below, a watered lower slab
// above, a waterlogged stair whose solid back faces the cell. Only a cell an unknown neighbour may also flood is left.
function holdsWater (position, getBlock) {
  const { wateredFloorBelow, wateredCeilingAbove, wateredStairBackBeside } = require('../../actions/waterguard-owned-removal')
  return SIDES.some(([dx, dy, dz]) => {
    const block = getBlock(position.x + dx, position.y + dy, position.z + dz), offset = { x: dx, y: dy, z: dz }
    if (!wet(block)) return false
    return !wateredFloorBelow(offset, block) && !wateredCeilingAbove(offset, block) && !wateredStairBackBeside(offset, block)
  })
}

// The plot's corners (rotated) widened by REACH: the base's surroundings where the Bot's footings are taken back.
function around (origin) {
  const corners = [[-1, -1], [18, -1], [-1, 17], [18, 17]].map(([dx, dz]) => model.transform([dx, 0, dz], origin))
  const xs = corners.map(c => c.x), zs = corners.map(c => c.z)
  return position => position.x >= Math.min(...xs) - REACH && position.x <= Math.max(...xs) + REACH &&
    position.z >= Math.min(...zs) - REACH && position.z <= Math.max(...zs) + REACH &&
    position.y >= origin.y - BELOW && position.y <= origin.y + ABOVE
}

// The ledger's cells still standing as placed; a cell that holds something else now leaves the ledger.
function ledgerLeftovers (origin, getBlock, ledger, blueprint) {
  if (!ledger?.cells) return []
  const out = []
  for (const entry of ledger.cells(around(origin))) {
    const block = getBlock(entry.position.x, entry.position.y, entry.position.z)
    if (block?.known !== true) continue
    if (block.name !== entry.name || blueprint.has(key(entry.position))) { try { ledger.drop(entry.position) } catch {} continue }
    if (unprotected(block) && !holdsWater(entry.position, getBlock)) out.push(step(entry.position))
  }
  return out
}

function scaffoldLeftovers (origin, getBlock, ledger = null) {
  if (!origin || ![origin.x, origin.y, origin.z].every(Number.isFinite)) return []
  const blueprint = new Set(model.plan(origin).cells.map(cell => key(cell.position)))
  const out = ledgerLeftovers(origin, getBlock, ledger, blueprint), seen = new Set(out.map(s => s.id))
  for (let dx = -1; dx <= 18; dx++) for (let dz = -1; dz <= 17; dz++) {
    const column = model.transform([dx, 0, dz], origin)
    for (let y = origin.y + 1; y <= origin.y + HEIGHT; y++) {
      const position = { x: column.x, y, z: column.z }
      if (blueprint.has(key(position))) continue
      const block = getBlock(position.x, y, position.z)
      if (block?.known !== true || !SCAFFOLD.test(block.name ?? '') || !unprotected(block) || seen.has(`sweep:${key(position)}`) || holdsWater(position, getBlock)) continue
      out.push(step(position))
    }
  }
  return out.sort((a, b) => b.position.y - a.position.y)
}

// The next leftover to take: the highest, then the nearest; three failed tries rest a cell for RETRY_MS.
const RETRY_MS = 10 * 60000
function nextLeftover (origin, getBlock, feet, failures = {}, now = Date.now(), ledger = null) {
  const rested = step => (failures[step.id]?.tries ?? 0) >= 3 && now - (failures[step.id]?.at ?? 0) < RETRY_MS
  const far = s => feet ? Math.hypot(s.position.x + 0.5 - feet.x, s.position.y + 0.5 - feet.y, s.position.z + 0.5 - feet.z) : 0
  return scaffoldLeftovers(origin, getBlock, ledger).filter(step => !rested(step)).sort((a, b) => b.position.y - a.position.y || far(a) - far(b))[0] ?? null
}

module.exports = { scaffoldLeftovers, nextLeftover, around, holdsWater, SCAFFOLD, RETRY_MS, REACH }
