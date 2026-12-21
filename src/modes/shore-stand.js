'use strict'

const { supportIssue } = require('../quarry/storage/storage-site-terrain')
const FIRM = /^minecraft:(?:grass_block|dirt|coarse_dirt|stone|cobblestone|deepslate|andesite|diorite|granite|sandstone|ice|packed_ice|blue_ice)$/
const RESTING = /^minecraft:(?:sand|red_sand|gravel)$/
const BODY = /^minecraft:(?:air|cave_air|void_air|leaf_litter|short_grass)$/

// Check every column touched by the body anywhere in the scoped receipt,
// including dry non-colliding ground cover and fully supported sand banks.
function shoreStand (getBlock, feet) {
  if (!feet || ![feet.x, feet.y, feet.z].every(Number.isFinite) || Math.abs(feet.y - Math.round(feet.y)) > 0.02) return false
  const y = Math.round(feet.y), reach = 0.3 + 0.12 + 0.01
  for (let x = Math.floor(feet.x - reach); x <= Math.floor(feet.x + reach); x++) {
    for (let z = Math.floor(feet.z - reach); z <= Math.floor(feet.z + reach); z++) {
      const floor = getBlock(x, y - 1, z)
      if (floor?.known !== true || floor.boundingBox !== 'block' || floor.extra?.length) return false
      if (!FIRM.test(floor.name) && (!RESTING.test(floor.name) ||
          supportIssue(at => getBlock(at.x, at.y, at.z), { x, y, z }))) return false
      for (const height of [y, y + 1]) {
        const cell = getBlock(x, height, z)
        if (cell?.known !== true || cell.boundingBox !== 'empty' || !BODY.test(cell.name) || cell.extra?.length) return false
      }
    }
  }
  return true
}

// Near a corner the player can be on dry ground even if a probe centred
// on its feet would include water. Ask about a full dry volume containing
// the same feet. Its centre is only a query point, never a movement.
function shoreProbe (getBlock, feet) {
  if (!feet || ![feet.x, feet.y, feet.z].every(Number.isFinite)) return null
  if (shoreStand(getBlock, feet)) return { ...feet }
  const towardCentre = n => Math.max(Math.floor(n) + 0.44, Math.min(Math.floor(n) + 0.56, n))
  const x = towardCentre(feet.x), z = towardCentre(feet.z)
  for (const p of [{ ...feet, x }, { ...feet, z }, { ...feet, x, z }]) {
    if (Math.hypot(feet.x - p.x, feet.z - p.z) <= 0.1 && shoreStand(getBlock, p)) return p
  }
  return null
}

// Door reconciliation does not sample positions less than a metre apart.
// Even after shifting the query by 0.1 m, the old wet position lies outside.
// This only selects a probe, never a successful landing.
function shortGap (check, at, seen) {
  if (check?.checked !== false || !at || !seen) return false
  const apart = Math.hypot(at.x - seen.x, at.y - seen.y, at.z - seen.z)
  return apart > 0.3 && apart < 1
}

module.exports = { shoreStand, shortGap, shoreProbe }
