'use strict'

const { active } = require('./dragon-stronghold-navigation')
const { distance, nextGround } = require('./dragon-end-terrain')

const valid = p => p && [p.x, p.y, p.z].every(Number.isFinite)
const recent = (site, now, limit = 300000) => valid(site?.position) && Number.isFinite(site.at) && now >= site.at && now - site.at <= limit
const recentGear = (site, now) => valid(site?.gear) && Number.isFinite(site.seenAt) && now >= site.seenAt && now - site.seenAt < 180000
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
  const now = Date.now()
  const previous = [old, ...(old?.previous ?? [])].filter(s => recent(s, now) || recentGear(s, now)).slice(0, 2)
    .map(({ position, gear, at, seenAt }) => ({ position, gear, at, seenAt }))
  record.end.reclaim = { position: { ...loss.position }, at: loss.at, previous }
}

// A fresh short recovery run is permitted only at a live portal after
// an actual outpost shortage and an empty server inventory.
function arrivalLoss (ctx, record, raw) {
  const s = record.stronghold, r = record.recovery, saved = record.end?.reclaim
  const now = Date.now()
  const retry = recent(saved, now) || recentGear(saved, now)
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
  if (retry && r.deathInventory.valuedCount === 0) saved.retries = (saved.retries ?? 0) + 1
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
    recentGear(site, now) || (valid(site.gear) && drops.some(a => distance(a.position, site.gear) < 10)))
  if (!sites.length) { delete record.reclaim; return [] }
  // A position correction can lag behind the last walk. A nearby cluster
  // of actual equipment narrows the search; disappearance alone proves nothing.
  for (const site of sites) {
    const cluster = drops.find(a => a.name.startsWith('minecraft:diamond_') && distance(a.position, site.position) <= 32 &&
      drops.filter(b => distance(a.position, b.position) < 9).length >= 3)
    if (cluster) { site.gear = { ...cluster.position }; site.seenAt = now }
  }
  const cost = a => distance(a.position, feet) - (a.name === 'minecraft:diamond_sword' ? 6 : 0)
  return drops.filter(a => sites.some(site => {
    if (tunnel && site.position.x > feet.x + 10) return false
    return distance(a.position, site.position) <= 6 || valid(site.gear) && distance(a.position, site.gear) < 10
  })).sort((a, b) => cost(a) - cost(b))
}

// A death in an interior tower stair can leave drops one cell above
// a temporary dirt footing. Use only the received corridor and dry fill;
// the approach must not remove obsidian, end stone or a stair tread.
async function closeIn (ctx, goal, danger) {
  if (!ctx.hands.block || !ctx.hands.feet || !ctx.hands.canMine || !ctx.hands.mine) return false
  const at = ctx.getFeet()
  if (distance(at, goal) > 8 || Math.abs(at.y - goal.y) > 3) return false
  const { planBuildRouteAsync } = require('../movement/build-route')
  const { buildWalk } = require('./player-build-walk')
  const { cell, center, air, ground } = require('./dragon-end-terrain')
  const stop = () => ctx.cancelled?.() || ctx.runtime.combatOwns?.() || ctx.shared?.inventoryUncertain ||
    ctx.runtime.raw().dimension !== 'end' || !valid(ctx.getFeet()) || danger(ctx.getFeet())
  const done = q => Math.abs(q.x + 0.5 - goal.x) < 1.2 && Math.abs(q.z + 0.5 - goal.z) < 1.2 &&
    goal.y - q.y < 2.3 && goal.y >= q.y - 0.5
  if (stop() || done(cell(at))) return false
  const dirt = q => {
    const b = ctx.getBlock(q.x, q.y, q.z)
    return b?.known && b.name === 'minecraft:dirt' && !b.extra?.length && !b.protected && !b.protectionSource &&
      ground(ctx.getBlock(q.x, q.y - 1, q.z)) && air(ctx.getBlock(q.x, q.y + 1, q.z))
  }
  const plan = async opts => {
    const route = await planBuildRouteAsync(opts)
    if (!route.ok || !route.steps.every(s => s.kind === 'walk' && s.dig.every(dirt))) return { ok: false, code: 'LOOT_NO_WALK' }
    return route
  }
  const { feet, block, walk } = ctx.hands
  const ports = { feet, block, walk, canMine: q => dirt(q) && ctx.hands.canMine(q),
    mine: async q => !stop() && dirt(q) && await ctx.hands.mine(q) && air(ctx.getBlock(q.x, q.y, q.z)) }
  const result = await buildWalk({ ports, target: cell(goal), done, rounds: 2, aborted: stop, plan,
    limits: { allowShaft: false, pad: 5, rise: 4, maxNodes: 3500, canStep: (_from, to) => to.y >= Math.floor(at.y) - 1 && !danger(center(to)) } })
  return result.ok || result.moved > 0 || result.mined > 0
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
  const owns = name => bag?.known && !bag.uncertain && bag.items.some(i => i.name === name && i.count > 0)
  const goals = targets(record, actors, feet, tunnel).filter(a => {
    if (a.name === 'minecraft:bow' || a.name === 'minecraft:diamond_pickaxe') return !owns(a.name)
    if (/^minecraft:iron_/.test(a.name)) {
      const better = a.name.replace('iron_', 'diamond_')
      if (owns(better) || ctx.runtime.armor?.()?.worn?.some(i => i?.name === better)) return false
    }
    return true
  })
  const target = goals.find(a => !danger(a.position))?.position
  if (target && await closeIn(ctx, target, danger)) return { phase: 'working', reason: '落とした装備までの足場を確認し、回収を試みます。' }
  const blocked = !target && !rushing && goals[0]?.position
  const scout = record.reclaim && !target && !blocked && !rushing &&
    bag?.known && !bag.uncertain && !ctx.shared?.inventoryUncertain &&
    !bag.items.some(i => i.count > 0 && /^minecraft:(?:bow|\w+_sword)$/.test(i.name)) &&
    distance(feet, record.reclaim.position) > 15 &&
    !actors.some(a => a.kind === 'player') ? record.reclaim.position : null
  if (!target && !blocked && !rushing && !scout) return null
  let aim = target || blocked || scout || { x: 0.5, z: 0.5 }
  const arena = { x: 0.5, z: 0.5 }
  const radius = distance(feet, arena)
  const skirt = !tunnel && radius > 17 && distance(aim, arena) >= 20
  if (skirt) {
    const a = Math.atan2(feet.z - arena.z, feet.x - arena.x)
    const delta = Math.atan2(aim.z - arena.z, aim.x - arena.x) - a
    if (Math.cos(delta) < 0.4) {
      const theta = a + Math.sign(Math.sin(delta) || 1) * 0.4
      const turnRadius = Math.max(29, radius - 4)
      aim = { x: arena.x + turnRadius * Math.cos(theta), z: arena.z + turnRadius * Math.sin(theta) }
    }
  }
  const next = nextGround(ctx.getBlock, feet, aim, q => danger(q) || (blocked && distance(q, blocked) < 10) ||
    (skirt && distance(q, arena) < Math.min(radius - 0.5, 18)))
  if (next && !ctx.cancelled?.() && (!blocked || distance(feet, blocked) > 13)) {
    const sprint = ctx.operations?.food?.snapshot?.()?.hunger > 6
    const bare = bag?.known && !bag.uncertain && !bag.items.some(i => /_sword$/.test(i.name) && i.count > 0)
    if (await ctx.hands.walk(next, tunnel || bare ? { throughDamage: true, sprint } : { sprint })) {
      return { phase: 'working', reason: target ? 'エンドで受信した落とし物へ向かい、装備の回収を確認します。'
        : scout ? 'エンドで倒れた付近まで、受信済みの足場を走って戻ります。'
          : blocked ? 'ブレスの外側から装備へ近づきます。' : 'ドラゴンが通る到着通路から本島へ走ります。' }
    }
  }
  return blocked ? { phase: 'working', reason: '装備の上に残るブレスを避け、回収できる足場を確認しています。' } : null
}

module.exports = { arrivalLoss, rememberLoss, retrieve }
