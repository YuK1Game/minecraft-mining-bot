'use strict'

const { sameWorld, mineWorldScope } = require('./mine-state')
const { received, inventory, count, scope, live } = require('./mine-common')
const { keepInventoryRule } = require('../keep-inventory')
const { receivedInventory } = require('./mine-observed')
const { packed } = require('../dragon-pack-room')
const { unarmed } = require('../player-flee')
const { layerStands, reachLayer, walkLayer } = require('./mine-route')
const distance = (p, q) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z)
const GEAR = /^minecraft:(?:.*_(?:sword|pickaxe|helmet|chestplate|leggings|boots)|shield|bow|diamond|raw_iron|iron_ingot|torch|crafting_table|cooked_.*)$/

// A refit after a Nether trip can also be lost in the overworld
// mine. Away from the landing require a column of the actual built
// prefix. A future branch on the same Y is not a return route.
function deathLevel (record) {
  const death = record?.lastDeath, branch = record?.early?.mine?.branch, plan = branch?.plan
  const refitting = record?.stage === 'stronghold' && death?.stage === 'stronghold' && !record.stronghold?.departed
  if ((!refitting && !['early', 'nether'].includes(record?.stage)) || death?.dimension !== 'overworld' || !death.position ||
      !plan?.shaft?.ladder || !Array.isArray(plan.layers)) return null
  const level = plan.layers.find(l => branch.shaft?.landings?.[l.id] && Math.abs(death.position.y - l.y) <= 3)
  if (!level) return null
  const column = plan.shaft.ladder
  if (Math.hypot(column.x - death.position.x, column.z - death.position.z) <= 14) return level
  const state = branch.progress?.[level.id]
  if (!state?.cursor || !plan.segments) return null
  const { mineSteps, prefixContains } = require('./mine-geometry')
  const steps = mineSteps(plan, { layer: level.id }).slice(0, state.cursor)
  const completed = steps.filter((_, i) => !state.blocked?.some(span => i >= span.fromCursor && i < span.toCursor))
  const p = { x: Math.floor(death.position.x), y: level.y, z: Math.floor(death.position.z) }
  return prefixContains(plan, level.id, new Set(completed.map(s => s.id)), p) ? level : null
}

function mineLoot (record, runtime) {
  const death = record?.lastDeath, branch = record?.early?.mine?.branch
  const age = Date.now() - death?.at, misses = death?.mineDrops?.misses
  if (!death?.position || death.dimension !== 'overworld' ||
      !(age >= 0 && age < 300000) || !Array.isArray(misses) || misses.length >= 10 ||
      !branch?.plan?.shaft?.ladder || !Array.isArray(branch.plan.layers)) return null
  const raw = runtime.mineState?.() ?? runtime.raw(), bag = runtime.inventory?.()
  if (!sameWorld(branch.plan.scope, mineWorldScope(raw)) || !(raw.health >= 16) ||
      !receivedInventory(bag) || packed(bag) || unarmed(bag) || keepInventoryRule({ runtime }, raw)) return null
  const level = deathLevel(record)
  if (!level) return null
  const actors = runtime.host?.()?.entities?.snapshot?.({ kind: 'all' }) ?? []
  const nearby = actors.filter(a => a.dimension === 'overworld' && a.alive !== false)
  if (nearby.some(a => a.entityType === 'minecraft:warden' && (!a.positionKnown || !a.position || distance(a.position, death.position) <= 32))) return null
  if (nearby.some(a => a.kind === 'player' && (!a.positionKnown || !a.position || distance(a.position, death.position) <= 8))) return null
  const drops = nearby.filter(a => a.kind === 'item' && a.positionKnown === true && a.position && distance(a.position, death.position) <= 7 &&
    a.uniqueId != null && a.count > 0 && GEAR.test(a.name) && misses.filter(id => id === String(a.uniqueId)).length < 2 &&
    !nearby.some(m => m.hostile && (!m.positionKnown || !m.position || distance(m.position, a.position) <= 8)))
  return drops.length ? { branch, layer: level.id, y: level.y, drops } : null
}

async function recoverMineLoot (ctx, record) {
  const job = mineLoot(record, ctx.runtime)
  if (!job || !ctx.minePorts || !inventory(ctx)) return null
  const life = scope(ctx)
  if (!live(ctx, life)) return null
  const initial = new Map(job.drops.map(drop => [drop.name, count(ctx, drop.name)]))
  const gain = () => {
    if (!live(ctx, life)) return null
    for (const [name, before] of initial) {
      const gained = count(ctx, name) - before
      if (gained > 0) return { phase: 'recovering', reason: `採掘場で ${name.replace(/^minecraft:/, '')} を${gained}個回収しました。` }
    }
    return null
  }
  const reason = `落とした装備を回収するため、設置済みのはしごでY${job.y}へ戻ります。`
  ctx.activity?.(reason)
  const out = await reachLayer(ctx, job.branch, job.layer)
  if (!live(ctx, life)) return null
  const pickedUp = gain()
  if (pickedUp) return pickedUp
  const memory = record.lastDeath.mineDrops
  if (!received(out)) {
    if (out?.status === 'blocked' || out?.status === 'failed') {
      memory.failures = (memory.failures ?? 0) + 1
      if (memory.failures >= 3) delete record.lastDeath.mineDrops
    }
    return { phase: 'recovering', reason: out?.detail ?? reason }
  }
  const here = ctx.getFeet(), current = mineLoot(record, ctx.runtime)
  if (!here || !current || current.layer !== job.layer) return null
  const stands = [...layerStands(ctx, job.branch.plan, job.layer).values()]
  const drops = current.drops.sort((a, b) => distance(a.position, here) - distance(b.position, here))
  for (const drop of drops) {
    const stand = stands.filter(p => distance(p, drop.position) <= 1.5)
      .sort((a, b) => distance(a, drop.position) - distance(b, drop.position))[0]
    memory.misses.push(String(drop.uniqueId))
    if (!stand && memory.misses.length < 10) continue
    if (stand) {
      await walkLayer(ctx, job.branch, job.layer, stand)
      if (!live(ctx, life)) return null
      if (ctx.sleep && !gain()) await ctx.sleep(200)
    }
    break
  }
  return gain() ?? { phase: 'recovering', reason: '採掘場に残った装備の位置と所持数を確認します。' }
}

module.exports = { mineLoot, recoverMineLoot, deathLevel }
