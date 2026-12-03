'use strict'

// The player's starter house (modes/house/) is not dug through by the
// planners: its built blocks (all but the door, which the house build takes
// down itself) read as natural: false in the planning view, which the
// tunneling and excavation searches never mine (real Realm 2026-11-17 15:06
// JST: right after the last floor block was placed, a tunnel to an ore was
// planned from inside the house and mined three floor blocks and the ground
// under them). Walking, standing and the ordinary mining action are unchanged.
const { placements } = require('../modes/house/house-blueprint')
const { ringColumns, DEPTH } = require('../modes/house/house-yard')
const waterguard = require('../modes/house/waterguard-blueprint')
const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const AIR_ONLY = () => ({ known: true, name: 'minecraft:air', extra: [] })

function createHouseProtection (getHouse, { includeYardRing = false } = {}) {
  let identity = null, cells = new Set()
  function current () {
    const house = getHouse(), origins = [house?.origin, ...(house?.protectedOrigins ?? [])].filter(at => at && [at.x, at.y, at.z].every(Number.isSafeInteger))
    const next = JSON.stringify(origins.map(at => [at.x, at.y, at.z, at.blueprint ?? null, at.rotation ?? 0, at.constructionStage ?? null]))
    if (next === identity) return cells
    identity = next
    cells = new Set()
    for (const at of origins) {
      const dense = waterguard.isWaterguardOrigin(at), steps = dense ? [...waterguard.placements(at), ...(at.constructionStage === 'starter' ? placements(at) : [])] : placements(at)
      for (const cell of steps.filter(step => dense || step.item !== 'oak_door').flatMap(step => step.cells)) cells.add(`${cell.x},${cell.y},${cell.z}`)
      // Waterguard curbs (cobblestone beside corner waterlogged walls) and its prepared retaining rim / under-floor
      // (y..y-3): digging any of them immediately triggers B0 `site.ground` refills (live 2026-12-03 21:54 JST:
      // build-walk dug curb/rim near (15342, 79-81, 11520-11521), looping cut/ground every 8 s).
      if (dense) {
        const plan = waterguard.plan(at)
        for (const step of plan.waterlogging) for (const spill of waterguard.spillCells(step, AIR_ONLY, plan)) cells.add(`${spill.position.x},${spill.position.y},${spill.position.z}`)
        for (const col of newColumns(at)) for (let y = at.y; y >= at.y - 3; y--) cells.add(`${col.x},${y},${col.z}`)
      }
      if (includeYardRing) {
        const columns = dense ? newColumns(at) : ringColumns(at)
        for (const col of columns) for (let y = at.y - 1; y > at.y - 1 - DEPTH; y--) cells.add(`${col.x},${y},${col.z}`)
        // The retaining rim is above the under-floor preparation, outside
        // the JSON's occupied cells; builders must not mine it for a shortcut.
        if (dense) for (const col of columns) cells.add(`${col.x},${at.y},${col.z}`)
      }
    }
    return cells
  }
  return function overlay (block, x, y, z) {
    if (block?.known !== true || block.natural === false || AIR.test(block.name ?? '') || !current().has(`${x},${y},${z}`)) return block
    return { ...block, natural: false, houseBlock: true }
  }
}

function newColumns (origin) {
  const columns = []
  for (let x = -1; x <= 18; x++) for (let z = -1; z <= 17; z++) columns.push(waterguard.transform([x, 0, z], origin))
  return columns
}

// The yard: the ground the house stands in. The gathering takes the nearest stone with an open side, and its own
// protection was the blueprint's box: the stone under the floor and beside the walls was outside it. Real Realm
// 2026-11-23 (house origin 9877,64,10138): the cobblestone for the mine's supplies (11:50-12:03 JST 0 -> 63,
// 16:15-16:18 JST 26 -> 87) came out of the ground north, east and south of the walls, down to y 57; at 16:20 the
// house stood on an island and the return to its chest found no way in.
// A cell is in the yard within YARD.around cells of the 7x7 footprint, from YARD.down below the floor to YARD.up
// above it. Logs are not ground: a tree beside the house is cut whole, as before. Deeper rock is the mine's.
// Who gathers material from the world asks this (dragon-supply-gather.js `unavailable`); the way into and out
// of the house (the dig-and-stack walk) and the house build do not.
const YARD = { around: 8, down: 12, up: 3, size: 7 }
const LOG = /_(?:log|stem)$/
function inYard (origin, p, block = null) {
  if (!origin || ![origin.x, origin.y, origin.z].every(Number.isFinite) || LOG.test(block?.name ?? '')) return false
  if (waterguard.isWaterguardOrigin(origin)) {
    const corners = [[0, 0, 0], [17, 0, 0], [0, 0, 16], [17, 0, 16]].map(at => waterguard.transform(at, origin))
    return p.x >= Math.min(...corners.map(c => c.x)) - YARD.around && p.x <= Math.max(...corners.map(c => c.x)) + YARD.around &&
      p.z >= Math.min(...corners.map(c => c.z)) - YARD.around && p.z <= Math.max(...corners.map(c => c.z)) + YARD.around &&
      p.y >= origin.y - YARD.down && p.y <= origin.y + YARD.up
  }
  return p.x >= origin.x - YARD.around && p.x <= origin.x + YARD.size - 1 + YARD.around &&
    p.z >= origin.z - YARD.around && p.z <= origin.z + YARD.size - 1 + YARD.around &&
    p.y >= origin.y - YARD.down && p.y <= origin.y + YARD.up
}

module.exports = { createHouseProtection, inYard, YARD }
