'use strict'

const { dayPhase } = require('../../travel/night-stop')
const { standByBed } = require('./house-spawn')
const { liveScope } = require('./waterguard-journal')
const { answerSince, blockers } = require('./bed-answer')
const model = require('./waterguard-blueprint')
const starter = require('./waterguard-starter-blueprint')

function bedStock (ctx, wg) {
  if (!wg.origin || wg.stage !== 'B1' || wg.starter?.ready || wg.pending || wg.pendingUnit || ctx.shared.inventoryUncertain) return false
  const inv = ctx.getInventory?.() ?? ctx.runtime.inventory()
  if (!inv?.known || inv.uncertain || !Array.isArray(inv.items)) return false
  const { count } = require('../dragon-supply-kit')
  const kit = count('bed', inv.items) || (require('./house-needs').bestWool(inv.items) >= 3 &&
    count('planks', inv.items) + 4 * count('log', inv.items) >= 3)
  if (!kit) return false
  const plan = starter.plan(wg.origin), bed = plan.steps.find(s => s.item === 'bed')
  if (model.standing(bed, ctx.getBlock) || wg.failures?.[bed.id]?.tries >= 2) return false
  const missing = bed.dependencies.filter(id => !model.standing(plan.byId.get(id), ctx.getBlock))
  return missing.every(id => !(wg.failures?.[id]?.tries >= 2)) && count('cobblestone', inv.items) >= missing.length
}

// When the bed can be made, put its two plinths and the bed first.
// Keep the builder's supply checks and rotate away from a failed attempt.
function bedtimeWork (ctx, prepared, sight, failures) {
  const bed = prepared.steps.find(s => s.item === 'bed')
  if (!bed || sight.current.has(bed.id)) return null
  const inv = typeof ctx.getInventory === 'function' ? ctx.getInventory() : ctx.runtime.inventory()
  if (ctx.shared.inventoryUncertain || !inv?.known || inv.uncertain || !Array.isArray(inv.items)) return null
  if (!inv.items.some(i => /(?:_|:)bed$/.test(i.name) && i.count > 0) && require('./house-needs').bestWool(inv.items) < 3) return null
  return [...bed.dependencies.map(id => prepared.byId.get(id)), bed].find(s => s && !sight.current.has(s.id) &&
    (failures[s.id]?.tries ?? 0) < 2 && model.ready(s, ctx.getBlock, { prepared }))
}

// The two halves must already be present. Sleeping is useful while the
// roof is being built, but it does not prove a house or storage is ready.
function bedStep (ctx) {
  const wg = ctx.memory?.early?.waterguard
  if (!ctx.shared.expeditionStarterOnly || !wg?.starter || wg.starter.ready || wg.starter.upgrade?.started ||
    wg.origin?.constructionStage !== 'starter' || wg.pending || !ctx.getBlock) return null
  const bed = starter.plan(wg.origin).steps.find(s => s.item === 'bed')
  if (!bed || !model.standing(bed, ctx.getBlock)) {
    delete ctx.shared.starterSpawn
    return null
  }
  return bed
}

function validNotice (r, bed) {
  return [0, 'player'].includes(r?.type) && [0, 'overworld'].includes(r.dimension) && r.position &&
    Math.hypot(r.position.x - bed.x, r.position.y - bed.y, r.position.z - bed.z) <= 3
}

function starterSpawn (ctx, state) {
  const saved = ctx.shared.starterSpawn
  if (!saved || saved.notice !== ctx.shared.lastSpawnSet || saved.scope !== liveScope(ctx) || state !== ctx.memory?.early?.waterguard) return null
  const bed = bedStep(ctx)?.position
  if (!bed || !validNotice(saved.notice, bed) || !['x', 'y', 'z'].every(k => bed[k] === saved.bed[k])) return null
  return { ...saved.notice, position: { ...saved.notice.position }, scope: saved.scope }
}

// Try once while the bed is nearby and the evening is young. A failed
// attempt in the open immediately falls back to the ordinary covered pit.
async function starterSleep (ctx, { clock, sleepAt, now, sleep }) {
  const step = bedStep(ctx), feet = ctx.getFeet?.(), use = ctx.operations?.interactions
  if (!step || !feet || !use?.previewUseBed || ctx.cancelled()) return null
  const bed = step.position, scope = liveScope(ctx)
  const unsafe = () => {
    const actors = ctx.runtime.hostiles?.()
    return ctx.cancelled() || liveScope(ctx) !== scope || !Array.isArray(actors) ||
      actors.some(a => a?.alive !== false && (!a.position || a.positionKnown === false)) ||
      blockers(actors, bed).length > 0 || !model.standing(step, ctx.getBlock)
  }
  const phase = () => dayPhase(clock())
  const evening = () => phase().known && phase().dayTime >= 10500 && phase().dayTime <= sleepAt + 650
  if (!evening() || unsafe()) return null
  const night = ctx.shared.dragonNight ??= {}
  if (now() - (night.starterTriedAt ?? -Infinity) < 60000) return null
  const dist = Math.hypot(feet.x - bed.x, feet.z - bed.z)
  if (dist > 48 || Math.abs(feet.y - bed.y) > 12) return null
  if (dist > 10 || Math.abs(feet.y - bed.y) > 3) {
    if (phase().dayTime >= sleepAt) return null
    const home = ctx.memory.early.waterguard
    const point = require('./waterguard-access').accessLayout(home.origin).approach
    if (dist > 16 && typeof ctx.hands.approach === 'function') {
      try { await ctx.hands.approach(point, 6) } catch {}
    }
    if (unsafe() || !evening()) return null
    try { await ctx.hands.walk(point) } catch {}
  }
  const ready = await standByBed({ getBlock: ctx.getBlock, foot: bed, getFeet: ctx.getFeet, walk: to => ctx.hands.walk(to),
    previewUse: at => use.previewUseBed(at), aborted: unsafe })
  if (!ready || unsafe() || !evening()) return null
  if (phase().dayTime < sleepAt) return { phase: 'waiting', reason: '施工中の拠点でベッドを使える時刻を待ちます。', wait: { code: 'DAWN' }, way: 'bedside' }
  const asked = now(), prior = ctx.shared.lastSpawnSet
  night.starterTriedAt = asked
  try { await use.useBed(bed) } catch { return null }
  while (now() - asked < 12000 && phase().shelter && !unsafe() && !answerSince(ctx.shared, asked).refused) await sleep(250)
  if (ctx.cancelled() || liveScope(ctx) !== scope) return null
  const notice = ctx.shared.lastSpawnSet
  if (notice !== prior && validNotice(notice, bed) && notice.at >= asked && notice.at <= now()) ctx.shared.starterSpawn = { notice, scope, bed }
  if (phase().resume) {
    ctx.log?.('遠征: 施工中の拠点でベッドを使い、朝になったことを受信しました。')
    return { phase: 'waiting', reason: '朝になりました。拠点の施工を再開します。', way: 'awake' }
  }
  if (answerSince(ctx.shared, asked).asleep && !unsafe()) {
    night.inBed = { at: asked, bed }
    return { phase: 'waiting', reason: '施工中の拠点のベッドで朝を待ちます。', wait: { code: 'DAWN' }, way: 'bed' }
  }
  try { await use.wakeBed(bed) } catch {}
  return null
}

module.exports = { starterSleep, starterSpawn, bedtimeWork, bedStock }
