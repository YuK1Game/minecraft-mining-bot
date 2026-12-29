'use strict'

const { active } = require('./dragon-stronghold-navigation')
const { distance, nextGround } = require('./dragon-end-terrain')

const valid = p => p && [p.x, p.y, p.z].every(Number.isFinite)
const recent = (site, now, limit = 300000) => valid(site?.position) && Number.isFinite(site.at) && now >= site.at && now - site.at <= limit
const inArena = p => valid(p) && Math.hypot(p.x, p.z) <= 125 && p.y >= 35 && p.y <= 118
const valuable = /^minecraft:(?:diamond_(?:helmet|chestplate|leggings|boots|pickaxe|sword)|iron_(?:helmet|chestplate|leggings|boots|sword)|bow|arrow|shield|water_bucket|bread|cooked_\w+)$/

// A second death on the way in must not erase the still visible first
// kit. Keep only nearby, short-lived search hints, never a credit.
function rememberLoss (record, loss) {
  if (record.stage !== 'end' || !record.end || loss?.fromStage !== 'end' || loss.dimension !== 'end' ||
      !loss.observedEmpty || !loss.deathInventory?.known || !(loss.deathInventory.valuedCount > 0) ||
      !inArena(loss.position) || !recent(loss, Date.now(), 240000)) return
  const old = record.end.reclaim
  if (old?.at === loss.at) return
  const previous = [old, ...(old?.previous ?? [])].filter(s => recent(s, Date.now())).slice(0, 2)
    .map(({ position, gear, at }) => ({ position, gear, at }))
  record.end.reclaim = { position: { ...loss.position }, at: loss.at, previous }
}

// A fresh short recovery run is permitted only at a live portal after
// an actual outpost shortage and an empty server inventory.
function arrivalLoss (ctx, record, raw) {
  const s = record.stronghold, r = record.recovery, saved = record.end?.reclaim
  const retry = saved?.gear && recent(saved, Date.now())
  if (record.stage !== 'end' || !record.end || r?.fromStage !== 'end' || r.dimension !== 'end' ||
      !r.gather || !r.observedEmpty || !r.deathInventory?.known || !(r.deathInventory.valuedCount > 0 || retry) ||
      !inArena(r.position) || !recent(r, Date.now(), 240000) || raw.dimension !== 'overworld' || !(raw.health >= 18) ||
      ctx.shared?.inventoryUncertain || raw.inventory?.known !== true || raw.inventory.uncertain ||
      !Array.isArray(raw.inventory.items) || raw.inventory.items.some(i => i.count > 0) ||
      !s?.prepared || !s.outpostChest || !s.bed || !s.spawnAt || !s.portal || !valid(ctx.getFeet?.()) ||
      distance(ctx.getFeet(), s.portal) > 12 || !active(ctx.getBlock, s.portal)) return false
  const bed = ctx.getBlock(s.bed.x, s.bed.y, s.bed.z)
  if (!bed?.known || bed.name !== 'minecraft:bed') return false
  rememberLoss(record, r)
  if (!record.end.reclaim) return false
  record.recovery = null
  return true
}

function equipped (ctx, bag) {
  const worn = ctx.runtime.armor?.()
  return bag?.known === true && !bag.uncertain && !ctx.shared?.inventoryUncertain &&
    worn?.known && !worn.uncertain && ['helmet', 'chestplate', 'leggings', 'boots'].every(piece =>
      worn.worn?.some(i => i?.name === 'minecraft:diamond_' + piece)) &&
    ['diamond_sword', 'diamond_pickaxe', 'arrow', 'bow'].every(name =>
      bag.items.some(i => i.name === 'minecraft:' + name && i.count > 0)) &&
    bag.items.some(i => /^minecraft:(?:bread|cooked_)/.test(i.name) && i.count > 0)
}

function targets (record, actors, feet, tunnel) {
  const saved = record.reclaim
  if (!saved) return []
  const players = actors.filter(e => e.kind === 'player')
  const drops = actors.filter(a => a.kind === 'item' && a.count > 0 && valid(a.position) && valuable.test(a.name) &&
    !players.some(e => !valid(e.position) || distance(e.position, a.position) < 12))
  const now = Date.now()
  const sites = [saved, ...(saved.previous ?? [])].filter(site => recent(site, now) ||
    (valid(site.gear) && drops.some(a => distance(a.position, site.gear) < 10)))
  if (!sites.length) { delete record.reclaim; return [] }
  // A position correction can lag behind the last walk. A nearby cluster
  // of actual equipment narrows the search; disappearance alone proves nothing.
  for (const site of sites) {
    const cluster = drops.find(a => a.name.startsWith('minecraft:diamond_') && distance(a.position, site.position) <= 32 &&
      drops.filter(b => distance(a.position, b.position) < 9).length >= 3)
    if (cluster) site.gear = { ...cluster.position }
  }
  const cost = a => distance(a.position, feet) - (a.name === 'minecraft:diamond_sword' ? 6 : 0)
  return drops.filter(a => sites.some(site => {
    if (tunnel && site.position.x > feet.x + 10) return false
    return distance(a.position, site.position) <= 6 || valid(site.gear) && distance(a.position, site.gear) < 10
  })).sort((a, b) => cost(a) - cost(b))
}

async function retrieve (ctx, record, actors, danger, dragon) {
  const feet = ctx.getFeet(), raw = ctx.runtime.raw()
  const tunnel = feet.x > 53 && Math.abs(feet.z) <= 5
  const rushing = tunnel && (record.reclaim || raw.health < 18 || dragon && distance(feet, dragon.position) < 25)
  if (!record.reclaim && !rushing) return null
  const bag = ctx.runtime.inventory?.()
  if (record.reclaim && equipped(ctx, bag)) {
    delete record.reclaim
    if (ctx.memory?.lootRecovery?.dimension === 'end') ctx.memory.lootRecovery = null
    return null
  }
  if (!rushing && (raw.health <= 12 && ctx.operations?.food?.preview?.()?.ready ||
      bag?.known && bag.items.filter(i => i.count > 0).length >= 36)) return null
  const goals = targets(record, actors, feet, tunnel)
  const target = goals.find(a => !danger(a.position))?.position
  const blocked = !target && !rushing && goals[0]?.position
  if (!target && !blocked && !rushing) return null
  const aim = target || blocked || { x: 0.5, z: 0.5 }
  const next = nextGround(ctx.getBlock, feet, aim, q => danger(q) || (blocked && distance(q, blocked) < 10))
  if (next && !ctx.cancelled?.() && (!blocked || distance(feet, blocked) > 13)) {
    const sprint = ctx.operations?.food?.snapshot?.()?.hunger > 6
    if (await ctx.hands.walk(next, tunnel ? { throughDamage: true, sprint } : { sprint })) {
      return { phase: 'working', reason: target ? 'エンドで受信した落とし物へ向かい、装備の回収を確認します。'
        : blocked ? 'ブレスの外側から装備へ近づきます。' : 'ドラゴンが通る到着通路から本島へ走ります。' }
    }
  }
  return blocked && raw.health > 12 ? { phase: 'working', reason: '装備の上に残るブレスを避け、回収できる足場を確認しています。' } : null
}

module.exports = { arrivalLoss, rememberLoss, retrieve }
