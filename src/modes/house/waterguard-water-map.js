'use strict'
// The water the Bot has already received, from the recorded surface map. The host keeps a map-item-like record of
// every surface column it received (host/world-map-recorder.js → .local/world-map/realm-<id>/<dimension>/r.<rx>.<rz>.bin:
// per column the map colour, the surface height and the water depth). The search for the expansion's water
// (waterguard-water-search.js) goes to the water on it first, at its height.
//
// The base stood on a hill at y 117 and all the water near it was the sea and a river at y 62, 23 to 41 m from the
// plot. The survey looks for a source within 9 blocks under the feet, so from the hill none was ever found, and the
// trips went to ring points 64 and 128 m out, ten of them in 70 minutes through rough ground (live 2026-12-25
// 13:07-14:14 JST). The map held 61,338 water columns then, the nearest 23 m from the plot.
const fs = require('node:fs')
const path = require('node:path')
const { decodeRegion, REGION } = require('../../host/world-map-store')
const { WATER } = require('../../common/map-colors')

const ROOT = path.resolve(__dirname, '..', '..', '..', '.local', 'world-map')
// How far round the plot the map is read, what a block of climb costs against a block along (the climb is the slow
// and risky part of a trip), how far from a place already tried the next one lies, and how near its height and place
// a received source counts as that water.
const RADIUS = 128, CLIMB = 2, TRIED_M = 24, NEAR_M = 8, NEAR_DY = 3
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]

const regions = new Map()
// One region file, read again only when it was written since (the recorder writes every ten seconds at most).
function readRegion (dir, rx, rz) {
  const file = path.join(dir, `r.${rx}.${rz}.bin`)
  let mtimeMs = null
  try { mtimeMs = fs.statSync(file).mtimeMs } catch { return null }
  const kept = regions.get(file)
  if (kept && kept.mtimeMs === mtimeMs) return kept.region
  let region = null
  try { region = decodeRegion(fs.readFileSync(file)) } catch { region = null }
  regions.delete(file)
  regions.set(file, { mtimeMs, region })
  if (regions.size > 16) regions.delete(regions.keys().next().value)
  return region
}

const folder = realm => `realm-${String(realm).replace(/[^A-Za-z0-9_-]/g, '_')}`

// Standing water round `centre`, cheapest first: the way along plus CLIMB times the way up or down. A column counts
// when it is water with two of its four sides water at the same height (the surface of a pond, a river or the sea; a
// fall or a lone flowing cell does not). Columns within TRIED_M of a place in `tried` are left out.
function mapWater ({ realm, dimension = 'overworld', centre, radius = RADIUS, tried = [], root = ROOT, read = readRegion, limit = 8 } = {}) {
  if (realm == null || !centre || ![centre.x, centre.y, centre.z].every(Number.isFinite)) return []
  const dir = path.join(root, folder(realm), dimension)
  const cx = Math.floor(centre.x), cz = Math.floor(centre.z)
  const rx0 = Math.floor((cx - radius - 1) / REGION), rz0 = Math.floor((cz - radius - 1) / REGION)
  const spanX = Math.floor((cx + radius + 1) / REGION) - rx0 + 1, spanZ = Math.floor((cz + radius + 1) / REGION) - rz0 + 1
  const loaded = []
  for (let i = 0; i < spanX; i++) for (let j = 0; j < spanZ; j++) loaded.push(read(dir, rx0 + i, rz0 + j))
  // The colour and height of a column, or 0 / null where nothing is recorded.
  const at = (x, z) => loaded[(Math.floor(x / REGION) - rx0) * spanZ + Math.floor(z / REGION) - rz0] ?? null
  const water = (region, x, z, height) => {
    const i = ((z & 255) << 8) | (x & 255)
    return region.color[i] === WATER && (height === undefined || region.height[i] === height)
  }
  const found = []
  for (let x = cx - radius; x <= cx + radius; x++) {
    for (let z = cz - radius; z <= cz + radius; z++) {
      const along = Math.hypot(x - cx, z - cz), region = at(x, z)
      if (along > radius || !region || !water(region, x, z)) continue
      const i = ((z & 255) << 8) | (x & 255), height = region.height[i]
      if (!(region.depth[i] >= 1)) continue
      let sides = 0
      for (const [dx, dz] of SIDES) { const side = at(x + dx, z + dz); if (side && water(side, x + dx, z + dz, height)) sides++ }
      if (sides < 2 || tried.some(p => Math.hypot(p.x - x, p.z - z) < TRIED_M)) continue
      found.push({ x, y: height, z, depth: region.depth[i], along: Math.round(along), climb: height - Math.floor(centre.y), cost: along + CLIMB * Math.abs(height - centre.y) })
    }
  }
  found.sort((a, b) => a.cost - b.cost)
  // Places, not cells: the next one lies TRIED_M from those before it in the list too.
  const places = []
  for (const at of found) {
    if (places.length >= limit) break
    if (!places.some(p => Math.hypot(p.x - at.x, p.z - at.z) < TRIED_M)) places.push(at)
  }
  return places
}

// A received source within NEAR_M along and NEAR_DY of height of a place the map gave, nearest first, or null.
function sourceNear (getBlock, at, usable) {
  if (!at || typeof getBlock !== 'function') return null
  let best = null
  for (let dx = -NEAR_M; dx <= NEAR_M; dx++) {
    for (let dz = -NEAR_M; dz <= NEAR_M; dz++) {
      for (let dy = -NEAR_DY; dy <= NEAR_DY; dy++) {
        const cell = { x: at.x + dx, y: at.y + dy, z: at.z + dz }
        const cost = Math.hypot(dx, dy, dz)
        if (best && cost >= best.cost) continue
        if (getBlock(cell.x, cell.y, cell.z)?.known === true && usable(cell)) best = { cell, cost }
      }
    }
  }
  return best?.cell ?? null
}

module.exports = { mapWater, sourceNear, readRegion, RADIUS, CLIMB, TRIED_M }
