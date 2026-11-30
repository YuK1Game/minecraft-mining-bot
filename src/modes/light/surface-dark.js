'use strict'

// The dark cells of the surface round a point: where a hostile mob can spawn (Bedrock: block light 0).
//
// - A cell counts when a mob can stand in it: received air or a small plant, two cells high, on a received whole
//   block, and the computed block light (block-light.js) is 0.
// - "The surface" is what is under the open sky and what is at most `depth` open cells from it: the ground under an
//   overhang and the mouth of a cave count, a cave further in or closed off does not (the mine has its own lights,
//   mining/mine-lighting.js).
// - `skip(cell)`: cells left alone (the house's plot, the mine's entrance).
// The survey is a generator, so a long one can be run a slice at a time (sliced.js); `surveyDark` runs it at once.
const { AIR, LEAF, FULL, UNKNOWN, PLANT, createLightBox } = require('./block-light')

const MARGIN = 13
const SMALL_PLANT = /grass$|fern$|leaf_litter|bush$|flower|dandelion|poppy|orchid|allium|bluet|tulip|daisy|petals|lily_of_the_valley|snow_layer/
const NO_TORCH_FLOOR = /crafting_table|furnace|smoker|barrel|chest|_bed$|door$|shulker|farmland|stonecutter|loom|anvil|grindstone|table$|tnt|ice$|cactus/

function * darkSurvey ({ getBlock, centre, half = 20, up = 12, down = 12, depth = 12, skip = null }) {
  const cx = Math.floor(centre.x), cy = Math.floor(centre.y + 0.001), cz = Math.floor(centre.z)
  const box = createLightBox(getBlock, { minX: cx - half - MARGIN, maxX: cx + half + MARGIN, minZ: cz - half - MARGIN, maxZ: cz + half + MARGIN, minY: cy - down - 3, maxY: cy + up + 6 })
  const sx = box.maxX - box.minX + 1, sz = box.maxZ - box.minZ + 1, sy = box.maxY - box.minY + 1
  const index = (x, y, z) => ((y - box.minY) * sz + (z - box.minZ)) * sx + (x - box.minX)
  // 1. Every cell is read once; the light sources are remembered.
  const sources = []
  let unknown = 0
  for (let x = box.minX; x <= box.maxX; x++) {
    for (let z = box.minZ; z <= box.maxZ; z++) {
      for (let y = box.minY; y <= box.maxY; y++) {
        const emitted = box.read(x, y, z)
        if (emitted) sources.push(x, y, z, emitted)
        else if (box.kind(x, y, z) === UNKNOWN) unknown++
      }
    }
    yield
  }
  // 2. Their light.
  for (let i = 0; i < sources.length; i += 4) { box.spread(sources[i], sources[i + 1], sources[i + 2], sources[i + 3]); if (i % 32 === 0) yield }
  // 3. What is under the sky (0 steps), and what is at most `depth` open cells from it. Cells not received at the
  //    top of a column are taken for the sky above what was received (player-surface.js SKY_KNOWN).
  const steps = new Uint8Array(sx * sy * sz), queue = []
  for (let x = box.minX; x <= box.maxX; x++) {
    for (let z = box.minZ; z <= box.maxZ; z++) {
      let known = false
      for (let y = box.maxY; y >= box.minY; y--) {
        const kind = box.kind(x, y, z)
        if (kind === UNKNOWN) { if (known) break; continue }
        known = true
        if (kind === LEAF) continue
        if (kind !== AIR && kind !== PLANT) break
        steps[index(x, y, z)] = 1
        queue.push(x, y, z)
      }
    }
  }
  yield
  for (let at = 0; at < queue.length; at += 3) {
    const x = queue[at], y = queue[at + 1], z = queue[at + 2], here = steps[index(x, y, z)]
    if (at % 12288 === 0) yield
    if (here > depth) continue
    for (let side = 0; side < 6; side++) {
      const nx = x + (side === 0) - (side === 1), ny = y + (side === 2) - (side === 3), nz = z + (side === 4) - (side === 5)
      if (!box.inside(nx, ny, nz) || steps[index(nx, ny, nz)]) continue
      const kind = box.kind(nx, ny, nz)
      if (kind !== AIR && kind !== PLANT) continue
      steps[index(nx, ny, nz)] = here + 1
      queue.push(nx, ny, nz)
    }
  }
  // 4. The cells where a mob can stand, in the middle of the box.
  const cells = []
  for (let x = cx - half; x <= cx + half; x++) {
    for (let z = cz - half; z <= cz + half; z++) {
      for (let y = cy - down; y <= cy + up; y++) {
        const reached = steps[index(x, y, z)]
        if (!reached || box.kind(x, y - 1, z) !== FULL) continue
        const kind = box.kind(x, y, z), above = box.kind(x, y + 1, z)
        if (above !== AIR && above !== PLANT) continue
        let torch = kind === AIR
        if (kind === PLANT) { const name = getBlock(x, y, z)?.name ?? ''; if (!SMALL_PLANT.test(name)) continue }
        const cell = { x, y, z }
        if (skip?.(cell) === true) continue
        if (torch) { const floor = getBlock(x, y - 1, z); torch = !NO_TORCH_FLOOR.test(floor?.name ?? '') && !floor?.protected && !floor?.protectionSource }
        cells.push({ x, y, z, covered: reached > 1, torch })
      }
    }
    if ((x & 7) === 0) yield
  }
  const survey = { centre: { x: cx, y: cy, z: cz }, half, box, cells, sources: sources.length / 4, unknown, dark: [] }
  refresh(survey)
  return survey
}

// The cells still dark by the box's light, after the survey or after a torch was added.
function refresh (survey) {
  survey.dark = survey.cells.filter(cell => survey.box.level(cell.x, cell.y, cell.z) === 0)
  return survey.dark
}

// A received torch at `cell` since the survey: its light is added and the dark cells are counted again.
function addTorch (survey, cell, emitted = 14) {
  survey.box.read(cell.x, cell.y, cell.z)
  survey.box.spread(cell.x, cell.y, cell.z, emitted)
  return refresh(survey)
}

function surveyDark (options) {
  const run = darkSurvey(options)
  for (;;) { const step = run.next(); if (step.done) return step.value }
}

module.exports = { darkSurvey, surveyDark, addTorch, refresh, MARGIN }
