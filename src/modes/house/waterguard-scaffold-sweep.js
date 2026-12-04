'use strict'

// The finished waterguard keeps none of the Bot's temporary blocks (user 2026-12-05 01:26 JST: 「拠点作るための仮ブロック
// が残ってるけど、今後は仮ブロックはすべて撤去する仕様にしてほしい」). The dig-and-stack way stacks dirt to reach the walls,
// the roof and the doors (player-scaffold-ports.js FILL), and dirt stood in the room's aisles and by the ladder after the
// base was complete; the Bot was boxed in on it for forty minutes (live 2026-12-05 00:12-00:53 JST, (15327,79,11511)).
//
// The plot is levelled to the floor before anything is built (waterguard-site.js), and the blueprint has no dirt, so any
// dirt above the floor inside the levelled plot (dx -1..18, dz -1..17) is the Bot's own scaffold. Each one is a `cut`
// step of the build's own levelling (waterguard-place.js), highest first so that no stack is left hanging.
const model = require('./waterguard-blueprint')

const SCAFFOLD = /^minecraft:(?:dirt|coarse_dirt)$/
const HEIGHT = 10
const key = p => `${p.x},${p.y},${p.z}`

function scaffoldLeftovers (origin, getBlock) {
  if (!origin || ![origin.x, origin.y, origin.z].every(Number.isFinite)) return []
  const blueprint = new Set(model.plan(origin).cells.map(cell => key(cell.position)))
  const out = []
  for (let dx = -1; dx <= 18; dx++) for (let dz = -1; dz <= 17; dz++) {
    const column = model.transform([dx, 0, dz], origin)
    for (let y = origin.y + 1; y <= origin.y + HEIGHT; y++) {
      const position = { x: column.x, y, z: column.z }
      if (blueprint.has(key(position))) continue
      const block = getBlock(position.x, y, position.z)
      if (block?.known !== true || !SCAFFOLD.test(block.name ?? '') || block.protected || block.protectionSource) continue
      out.push({ id: `sweep:${key(position)}`, kind: 'cut', position, cells: [position], component: 'site.sweep', stage: 'B4' })
    }
  }
  return out.sort((a, b) => b.position.y - a.position.y)
}

// The next leftover to take: the highest, then the nearest; three failed tries rest a cell for RETRY_MS.
const RETRY_MS = 10 * 60000
function nextLeftover (origin, getBlock, feet, failures = {}, now = Date.now()) {
  const rested = step => (failures[step.id]?.tries ?? 0) >= 3 && now - (failures[step.id]?.at ?? 0) < RETRY_MS
  const far = s => feet ? Math.hypot(s.position.x + 0.5 - feet.x, s.position.y + 0.5 - feet.y, s.position.z + 0.5 - feet.z) : 0
  return scaffoldLeftovers(origin, getBlock).filter(step => !rested(step)).sort((a, b) => b.position.y - a.position.y || far(a) - far(b))[0] ?? null
}

module.exports = { scaffoldLeftovers, nextLeftover, SCAFFOLD, RETRY_MS }
