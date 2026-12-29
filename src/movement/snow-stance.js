'use strict'

const bare = name => String(name ?? '').replace(/^minecraft:/, '')

// Standing on thin snow. Two to three layers of snow_layer hold the feet 1/8 to 1/4 above the cell's floor, while
// the route graph reads snow_layer as passable with no height (navigation PASSABLE, coarse-route PASS). The feet at
// y+0.125 then matched neither a whole nor a half height: every plan was refused 「Wait for a supported landing before
// planning」 and every dig 「通常の地面に静止していることを確認できません」, and the Bot stood still on a snow field
// (live 2026-12-12 02:11:45 JST on, (16771.36, 65.125, 12742.70), snow_layer over grass_block).
// Returns the cell's floor height when the feet stand on received snow layers over a received solid block.
// Bedrock's snow_layer `height` 0..7: height 0 has no collision, height n holds the feet n/8 up (physics.js shapes;
// a 70x70 snow field by the stall had heights 1-4).
const MAX_RISE = 0.875 + 1e-3
const TOP_EPS = 0.02
const snowHeight = block => {
  const h = Number(block?.properties?.height)
  return Number.isInteger(h) && h >= 0 && h <= 7 ? h : null
}
// A walkable layer can still obstruct the ray to the block below it.
const clearableLayer = b => b?.known === true && b.name === 'minecraft:snow_layer' && b.boundingBox === 'empty' &&
  b.natural !== false && !b.protected && !b.protectionSource && !b.extra?.length &&
  [0, false].includes(b.properties?.covered_bit) && Number.isInteger(b.properties?.height) &&
  b.properties.height >= 0 && b.properties.height <= 7
// Snow thick enough to lift the feet: a route reads it as a cell to dig, not as open room.
const deepSnow = block => block?.known === true && bare(block.name) === 'snow_layer' && snowHeight(block) > 0

// The body is 0.6 wide: its edge on a snow cell beside an open one holds it up too (live 2026-12-12 02:55 JST,
// (16894.49, 71.125, 12924.97): centre over air on dirt, edge on height-1 snow), so every cell under the footprint counts.
const HALF = 0.3 - 1e-3
function snowStance (getBlock, feetY, x, z) {
  if (![feetY, x, z].every(Number.isFinite)) return null
  const floor = Math.floor(feetY + 1e-3), rise = feetY - floor
  if (!(rise >= 0 && rise <= MAX_RISE)) return null
  for (let bx = Math.floor(x - HALF); bx <= Math.floor(x + HALF); bx++) for (let bz = Math.floor(z - HALF); bz <= Math.floor(z + HALF); bz++) {
    const cell = getBlock(bx, floor, bz), under = getBlock(bx, floor - 1, bz)
    if (cell?.known !== true || bare(cell.name) !== 'snow_layer') continue
    // On the snow's top, or sunk into it (snow kept falling round a standing Bot: feet 64.0 in a height-4 cell, live
    // 2026-12-12 02:38 JST by (16771, 64, 12741)): either way the snow is dug before a plan is made from there.
    const h = snowHeight(cell)
    if (h != null ? !(h > 0 && rise <= h / 8 + TOP_EPS) : !(rise > 1e-3 && rise <= 0.25 + 1e-3)) continue
    if (under?.known === true && under.boundingBox === 'block') return floor
  }
  return null
}

// The centre is in clear air over a full block but an edge rests on adjacent snow.
// At (16875.611, 63.375, 12811.701) the overlap is only 1 mm: on ice all four
// neighbouring step-downs fail prediction, but an inward step can land on the ice.
// This only nominates a candidate. As for a chest, navigation must predict the entire step.
function snowEdgeCenter (getBlock, feet) {
  if (![feet?.x, feet?.y, feet?.z].every(Number.isFinite)) return null
  const cx = Math.floor(feet.x), y = Math.floor(feet.y), cz = Math.floor(feet.z)
  const half = 0.3 - 1e-7
  const clear = b => b?.known === true && (b.extra == null || Array.isArray(b.extra) && b.extra.length === 0)
  const air = b => clear(b) && b.boundingBox === 'empty' && /^minecraft:(?:air|cave_air)$/.test(b.name)
  let edge = false
  for (let x = Math.floor(feet.x - half); x <= Math.floor(feet.x + half); x++) for (let z = Math.floor(feet.z - half); z <= Math.floor(feet.z + half); z++) {
    const under = getBlock(x, y - 1, z), cell = getBlock(x, y, z)
    if (!clear(under) || under.boundingBox !== 'block' || !/^minecraft:(?:ice|packed_ice|blue_ice|sand|grass_block|dirt|stone)$/.test(under.name)) return null
    for (let h = y + 1; h < feet.y + 1.8; h++) if (!air(getBlock(x, h, z))) return null
    if (air(cell)) continue
    if ((x === cx && z === cz) || !clear(cell) || !deepSnow(cell) || !Number.isInteger(cell.properties.height) || Math.abs(feet.y - y - cell.properties.height / 8) > 1e-4) return null
    edge = true
  }
  return edge ? { x: cx + 0.5, y, z: cz + 0.5 } : null
}

module.exports = { snowStance, deepSnow, clearableLayer, snowEdgeCenter, MAX_RISE }
