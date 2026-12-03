'use strict'

// Order of the defensive roof's watering: the dry roof cell farthest from the hatch collars first.
//
// The roof is a field of lower slabs at one height, watered one cell at a time from a dry cell beside it, and a watered
// lower slab is no standing or walking cell for the Bot (its water fills the slab's cell). Watered in plan order, the dry
// cells left behind became islands: live 2026-12-03 23:28 JST the Bot stood on the dry strip (15328..15330, 82, 11511)
// with every slab north and south of it watered, 「No safe route found」 to every stand and NO_BUILD_ROUTE for leave-roof,
// the count frozen at 940/545.
// Counted over the dry roof cells from the collars (the way down the shaft), the cell with the greatest distance lies on
// no shortest way of any other dry cell: watering it leaves every other dry cell joined to the collars, and its stand
// (a dry neighbour one step nearer) stays reachable. Dry cells with no dry way to the collars come last.
const KEY = p => `${p.x},${p.y},${p.z}`
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]

function roofDistances (prepared, sight) {
  const roof = prepared.waterlogging.filter(step => step.group === 'defensive_roof')
  if (!roof.length) return new Map()
  const dry = new Map(roof.filter(step => !sight.current.has(step.id) && sight.current.has(step.dependencies[0])).map(step => [KEY(step.position), step]))
  const collars = prepared.placements.filter(step => step.component === 'access.dry_shaft_collar' && step.position.y === roof[0].position.y)
  const distance = new Map(), queue = []
  for (const collar of collars) for (const [dx, dz] of SIDES) {
    const at = { x: collar.position.x + dx, y: collar.position.y, z: collar.position.z + dz }, step = dry.get(KEY(at))
    if (step && !distance.has(step.id)) { distance.set(step.id, 1); queue.push(step) }
  }
  for (let i = 0; i < queue.length; i++) {
    const from = queue[i], d = distance.get(from.id)
    for (const [dx, dz] of SIDES) {
      const step = dry.get(KEY({ x: from.position.x + dx, y: from.position.y, z: from.position.z + dz }))
      if (step && !distance.has(step.id)) { distance.set(step.id, d + 1); queue.push(step) }
    }
  }
  return distance
}

// A sort key: smaller first. Roof watering by distance, farthest first; unreachable roof cells after them; every other
// step keeps its place (0).
function roofRank (distances) {
  return step => step.kind !== 'waterlog' || step.group !== 'defensive_roof' ? 0 : distances.has(step.id) ? -distances.get(step.id) : 1
}

module.exports = { roofDistances, roofRank }
