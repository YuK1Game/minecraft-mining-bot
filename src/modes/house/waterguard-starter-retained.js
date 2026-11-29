'use strict'

const model = require('./waterguard-blueprint')
const key = p => `${p.x},${p.y},${p.z}`

// An older partial build may already contain final walls where a starter
// partition is drawn. Matching geometry does not grant demolition ownership.
// Keep it only when its floor water and every outer stair layer that would
// otherwise need the wall's standing space have already been received.
function retainedTemporary (progress, dry, full, getBlock) {
  const retained = new Set(progress.retained ?? [])
  if (!model.isCompatibleHash(progress.legacyHash) || !model.LEGACY_HASHES.includes(progress.legacyHash)) return retained
  const byPosition = new Map(full.placements.map(step => [key(step.position), step]))
  for (const temporary of dry.temporarySteps) {
    if (progress.owned?.includes(temporary.id) || !['starter.wall', 'roof.defensive'].includes(temporary.component)) continue
    const permanent = byPosition.get(key(temporary.position))
    if (!permanent || !['shell.inner', 'roof.defensive'].includes(permanent.component) || permanent.cells.length !== temporary.cells.length || !model.standing(temporary, getBlock) || !model.standing(permanent, getBlock)) continue
    const floor = full.floor.find(step => step.local.x === temporary.local.x && step.local.z === temporary.local.z)
    const wet = floor && full.byId.get(`water:${floor.id}`)
    if (!floor || !model.standing(wet ?? floor, getBlock)) continue
    const height = temporary.component === 'roof.defensive' ? 3 : temporary.local.y
    const armour = full.placements.filter(step => step.component === 'shell.outer' && step.local.y <= height)
    if (!armour.length || armour.some(step => !model.standing(step, getBlock))) continue
    retained.add(temporary.id)
  }
  for (const torch of dry.temporarySteps.filter(step => step.expectedCells[0].shape === 'wall_torch')) {
    if (progress.owned?.includes(torch.id) || !torch.support) continue
    const support = dry.temporarySteps.find(step => key(step.position) === key(torch.support.position))
    const permanent = byPosition.get(key(torch.position))
    if (support && retained.has(support.id) && permanent?.component === 'lighting.interior' && model.standing(torch, getBlock) && model.standing(permanent, getBlock)) retained.add(torch.id)
  }
  progress.retained = [...retained]
  return retained
}

module.exports = { retainedTemporary }
