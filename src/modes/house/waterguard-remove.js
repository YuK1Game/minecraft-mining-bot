'use strict'

const model = require('./waterguard-blueprint')
const { createWaterguardApproach } = require('./waterguard-approach')
const { nearbyStands, standable, plainAir, eyeAt, read } = require('./waterguard-placement-plan')
const key = p => `${p.x},${p.y},${p.z}`
const removalStep = step => ({ ...step, id: `remove:${step.id}`, sourceId: step.id, kind: 'remove', dependencies: [] })
const removalReceived = (step, getBlock) => step.cells.every(p => plainAir(read(getBlock, p)))

// Removal is a separate, tightly scoped action. Ground clearing cannot be
// repurposed to demolish an arbitrary received block or a loaded facility.
async function removeOwnedWaterguardStep (ctx, step, options) {
  const state = ctx.memory?.early?.waterguard, origin = state?.origin, cancelled = ctx.cancelled ?? (() => false)
  const answer = (status, code, extra = {}) => ({ status, code, stepId: step.id, serverConfirmed: false, retrySafe: true, ...extra })
  const starter = require('./waterguard-starter-blueprint')
  const allowed = origin && starter.plan(origin).temporarySteps.find(s => s.id === step.sourceId)
  if (!allowed || step.id !== `remove:${allowed.id}` || !state.starter?.owned?.includes(allowed.id) || state.starter.upgrade?.started !== true ||
      JSON.stringify(step.cells) !== JSON.stringify(allowed.cells) || step.expectedCells.some(c => !['full_block', 'slab', 'door', 'wall_torch'].includes(c.shape))) return answer('blocked', 'WATERGUARD_REMOVAL_NOT_OWNED')
  if (!model.plan(origin).floor.every(s => model.standing(s, ctx.getBlock))) return answer('blocked', 'WATERGUARD_UPGRADE_FLOOR_UNCONFIRMED')
  if (removalReceived(allowed, ctx.getBlock)) return answer('completed', 'WATERGUARD_REMOVAL_RECEIVED', { serverConfirmed: true, alreadyDone: true })
  if (allowed.expectedCells[0].shape === 'wall_torch') return answer('blocked', 'WATERGUARD_TORCH_DETACH_UNCONFIRMED', { reason: '支持壁の回収後、松明の場所が空気になった受信結果を確認します。' })
  const matches = () => allowed.expectedCells.every(cell => model.matchesCell(cell, read(ctx.getBlock, cell.position), { ignoreOpen: true }))
  if (!matches()) return answer('blocked', 'WATERGUARD_REMOVAL_CHANGED')
  if (!ctx.house?.mine || !ctx.hands?.walk || !options.beforeAction) return answer('blocked', 'WATERGUARD_PORTS_REQUIRED')
  const approach = createWaterguardApproach(ctx, options.origin ?? origin), position = allowed.position
  const visible = feet => {
    const aim = require('../../actions/waterguard-owned-removal').temporaryAim({ eye: eyeAt(feet), target: position, world: { getBlock: ctx.getBlock } })
    return !!aim && aim.distance <= 4.5
  }
  const safe = feet => standable(ctx.getBlock, feet) && visible(feet) && !allowed.cells.some(p => Math.floor(feet.x) === p.x && Math.floor(feet.z) === p.z && feet.y >= p.y && feet.y <= p.y + 2) &&
    (allowed.component !== 'starter.scaffold' || feet.y <= origin.y + 1)
  const from = ctx.getFeet(), candidates = [from, ...nearbyStands(ctx.getBlock, position, from, { filter: safe })]
    .filter((feet, i, all) => feet && all.findIndex(p => p && key(p) === key(feet)) === i && safe(feet)).slice(0, 8)
  for (const feet of candidates) {
    if (cancelled()) return answer('interrupted', 'WATERGUARD_CANCELLED')
    if (!await approach.go(feet) || !safe(ctx.getFeet())) continue
    if (!matches()) return answer('blocked', 'WATERGUARD_REMOVAL_CHANGED')
    if (!ctx.hands.pick || !await ctx.hands.pick(position)) return answer('blocked', 'WATERGUARD_REMOVAL_TOOL_UNCONFIRMED')
    if (cancelled() || !matches()) return answer('blocked', 'WATERGUARD_REMOVAL_CHANGED')
    const block = read(ctx.getBlock, position)
    if (!Number.isSafeInteger(block.runtimeId)) return answer('blocked', 'WATERGUARD_REMOVAL_RUNTIME_UNKNOWN')
    const proof = { accessPreparation: 'waterguard_temporary', sourceId: allowed.id, blueprintHash: starter.HASH,
      origin: { ...model.plan(origin).origin }, expectedName: block.name, expectedRuntimeId: block.runtimeId,
      ownershipKey: require('../../actions/waterguard-owned-removal').ownershipKey(origin, allowed.id) }
    if (await options.beforeAction({ action: 'remove', stepId: step.id, position: { ...position }, item: null }) !== true) return answer('interrupted', 'WATERGUARD_INTENT_UNCONFIRMED', { notSent: true })
    if (cancelled()) return answer('interrupted', 'WATERGUARD_CANCELLED', { notSent: true })
    let mined = false
    try { mined = await ctx.house.mine(position, proof) } catch {}
    if (mined && removalReceived(allowed, ctx.getBlock)) return answer('completed', 'WATERGUARD_REMOVAL_RECEIVED', { serverConfirmed: true })
    // A timeout cannot make another stand/retry safe. The durable journal
    // reconciles received air, or a fresh connection revalidates the block.
    return answer('blocked', 'WATERGUARD_REMOVAL_UNCONFIRMED', { retrySafe: false, ambiguous: true, reason: ctx.house.why?.() })
  }
  return answer('blocked', 'WATERGUARD_REMOVAL_UNREACHED')
}

module.exports = { removalStep, removalReceived, removeOwnedWaterguardStep }
