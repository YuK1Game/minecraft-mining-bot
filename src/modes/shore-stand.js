'use strict'

const { supportIssue } = require('../quarry/storage/storage-site-terrain')
const FIRM = /^minecraft:(?:grass_block|dirt|coarse_dirt|stone|cobblestone|deepslate|andesite|diorite|granite|sandstone|ice|packed_ice|blue_ice)$/
const { terrainHazard } = require('../common/terrain-hazards')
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
      if (terrainHazard(floor, { cobweb: true, dripstone: true }) ||
          !FIRM.test(floor.name) && supportIssue(at => getBlock(at.x, at.y, at.z), { x, y, z })) return false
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

// At an ice wall the measured player can be flush against the solid
// face. The position bound overlaps the wall and cannot attest arrival.
// Only a dry adjacent step is offered, never an exit based on that bound.
function bankStep (get, feet) {
  if (!feet || ![feet.x, feet.y, feet.z].every(Number.isFinite) || Math.abs(feet.y - Math.round(feet.y)) > 0.015) return null
  const y = Math.round(feet.y), cx = Math.floor(feet.x), cz = Math.floor(feet.z)
  if (!shoreStand(get, { x: cx + 0.5, y, z: cz + 0.5 })) return null
  let wall = false, edge = false
  for (let x = Math.floor(feet.x - 0.43); x <= Math.floor(feet.x + 0.43); x++) {
    for (let z = Math.floor(feet.z - 0.43); z <= Math.floor(feet.z + 0.43); z++) {
      if (shoreStand(get, { x: x + 0.5, y, z: z + 0.5 })) continue
      const column = [-1, 0, 1].map(dy => get(x, y + dy, z))
      // A wet edge is never a dry receipt. A player whose centre is
      // entirely over a full block may still walk inland on dry frames.
      if (column[0]?.known === true && column[0].name === 'minecraft:water' && !column[0].extra?.length &&
          column.slice(1).every(b => b?.known && !b.extra?.length && b.boundingBox === 'empty' && BODY.test(b.name))) {
        edge = true
        continue
      }
      if (!column.every((b, i) => b?.known === true && !b.extra?.length &&
          (b.boundingBox === 'block' && FIRM.test(b.name) || i === 2 && b.boundingBox === 'empty' && BODY.test(b.name)))) return null
      wall = true
    }
  }
  if (!wall && !edge || edge && (Math.abs(feet.x - cx - 0.5) > 0.36 || Math.abs(feet.z - cz - 0.5) > 0.36)) return null
  const distance = p => Math.hypot(feet.x - p.x, feet.z - p.z)
  return [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => ({ x: cx + dx + 0.5, y, z: cz + dz + 0.5 }))
    .filter(p => distance(p) <= 1.2 && shoreStand(get, p)).sort((a, b) => distance(a) - distance(b))[0] ?? null
}

async function alongBank ({ getBlock, at, getPosition, prove, start, current, sameLife, moving, blocked, now, sleep }) {
  const target = bankStep(getBlock, at)
  if (!target || blocked() || !current()) return false
  const begin = now()
  const proof = await prove(at, { radius: 0.12, current })
  const here = getPosition()
  if (!current() || blocked() || !here || !proof?.feet || proof.serverConfirmed !== true ||
      proof.kind !== 'server_position_volume' || proof.radius !== 0.12 || !Number.isFinite(proof.receivedAt) ||
      proof.receivedAt < begin || proof.receivedAt > now() || now() - proof.receivedAt > 1500 ||
      !(Math.hypot(at.x - proof.feet.x, at.y - proof.feet.y, at.z - proof.feet.z) <= 0.01) ||
      !(Math.hypot(at.x - here.x, at.y - here.y, at.z - here.z) <= 0.015) ||
      !bankStep(getBlock, here) || !shoreStand(getBlock, target)) return false
  const partial = require('./ledge-footing').overWater(getBlock, here)
  await start(target, { allowWater: partial, ...(partial ? { partialRecenter: true, shoreRecenter: true } : {}),
    exactGoal: true, sprint: false, maxDistance: 2, maxTicks: 40,
    beforeInput: frame => sameLife() && !blocked() && frame.predictedState?.onGround === true &&
      !frame.predictedState.isInWater && !frame.predictedState.isInLava && shoreStand(getBlock, target) })
  for (let n = 0; n < 30 && sameLife() && moving(); n++) await sleep(100)
  return sameLife() && !moving()
}

module.exports = { shoreStand, shortGap, shoreProbe, alongBank }
