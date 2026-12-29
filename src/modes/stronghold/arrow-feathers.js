'use strict'

const { overworldClock } = require('../../runtime/world-clock')
const { occupied } = require('../mining/mine-carry')
const { hostileWithin } = require('../work-danger')
const { mobRest } = require('../supply-mob-rest')

function adult (a) {
  return a?.entityType === 'minecraft:chicken' && a.runtimeId != null && a.alive === true && a.dimension === 'overworld' &&
    a.positionKnown === true && a.position && !a.isBaby && !a.baby && !a.owned && !a.tamed && !a.isTamed && !a.protected &&
    a.owner == null && a.ownerId == null && a.natural !== false
}

function daylight (ctx) {
  const raw = ctx.runtime.raw()
  if (raw?.dimension !== 'overworld' || !(raw.health >= 16) || ctx.runtime.combatOwns?.() ||
      !Array.isArray(ctx.runtime.hostiles?.()) || hostileWithin(ctx, 12)) return false
  const phase = require('../../travel/night-stop').dayPhase(overworldClock(ctx.shared, raw.dimension))
  return phase.known && phase.dayTime < 10000
}

// Surface searches for arrows should still be within a day's walk
// of the bed. This anchor is not used once the expedition departs.
function searchHome (ctx) {
  const home = ctx.shared?.playerHouse?.origin
  if (!ctx.shared?.expeditionStarterOnly || ctx.memory?.stage !== 'stronghold' ||
      ctx.memory.stronghold?.departed || ctx.memory.recovery || ctx.memory.lootRecovery ||
      !Number.isFinite(home?.x) || !Number.isFinite(home?.z)) return null
  return { x: Math.floor(home.x + 8), z: Math.floor(home.z + 8) }
}

// Once a feather dropped, the next missing ingredient became flint and
// the hunt walked away from the rest of the flock. Keep this detour
// short and local; the normal hunt still verifies the individual actor.
function nearbyChicken (ctx, held, recipes) {
  if (!ctx.shared?.expeditionStarterOnly || ctx.memory?.stage !== 'stronghold' ||
      ctx.memory.stronghold?.departed || ctx.memory.recovery || ctx.memory.lootRecovery ||
      ctx.shared.inventoryUncertain || ctx.shared.mineFetch || ctx.cancelled() ||
      held('arrow') < 4 || held('flint') || held('gravel') || !held('feather') ||
      held('feather') >= Math.min(8, recipes)) return null
  const feet = ctx.getFeet?.(), used = occupied(ctx.runtime.inventory())
  if (!feet || !daylight(ctx) || used == null || used > 34) return null
  const rest = mobRest(ctx.shared, { now: ctx.now })
  const distance = p => Math.hypot(p.x - feet.x, p.z - feet.z)
  const bird = (ctx.operations.perception?.entities?.() ?? []).filter(a =>
    adult(a) && Math.abs(a.position.y - feet.y) <= 4 && distance(a.position) <= 24 &&
    !rest.resting(a.runtimeId)).sort((a, b) => distance(a.position) - distance(b.position))[0]
  if (!bird) return null
  const now = (ctx.now ?? Date.now)(), prior = ctx.shared.arrowFlock
  if (!prior || prior.feathers !== held('feather') || now - prior.at > 120000) {
    ctx.shared.arrowFlock = { at: now, feathers: held('feather') }
  } else if (now - prior.at >= 30000) return null
  return bird.runtimeId
}

// The short approach cannot always get round a hill. Give a received
// animal one alternate approach, then apply the ordinary miss budget.
async function detour (ctx, actor) {
  const home = searchHome(ctx)
  if (!home || ctx.cancelled() || ctx.shared.inventoryUncertain || ctx.shared.mineFetch ||
      !adult(actor) || !daylight(ctx) || typeof ctx.travelTo !== 'function' ||
      ctx.operations.quarry?.travelStatus?.()?.busy) return false
  const feet = ctx.getFeet?.(), id = actor.runtimeId
  const current = () => ctx.operations.perception.entities()?.find(a => a.runtimeId === id && adult(a))
  const p = current()?.position
  if (!feet || !p || Math.abs(p.y - feet.y) > 8 || Math.hypot(p.x - home.x, p.z - home.z) > 165) return false
  const gap = Math.hypot(p.x - feet.x, p.z - feet.z)
  if (gap > 52 || gap <= 20 && (gap > 12 || Math.abs(p.y - feet.y) < 2)) return false
  const now = (ctx.now ?? Date.now)()
  const recent = (ctx.shared.featherTrips ?? []).filter(t => now - t.at < 300000)
  if (recent.some(t => t.id === id)) return false
  ctx.shared.featherTrips = [...recent.slice(-15), { id, at: now }]
  ctx.activity?.('段差を避けて、羽根を集められるニワトリのそばへ向かいます。')
  if (gap <= 12) {
    const route = await require('../hunt-approach').approachSource(ctx, p, {
      stop: 2.2, climb: at => !!current() && Math.abs(p.y - at.y) >= 2
    })
    return route.built
  }
  const destination = { x: Math.floor(p.x), z: Math.floor(p.z) }
  const until = () => {
    const here = ctx.getFeet?.(), target = current()?.position
    return !here || !target || ctx.cancelled() || Math.hypot(here.x - target.x, here.z - target.z) <= 10 ||
      Math.hypot(target.x - p.x, target.z - p.z) > 12
  }
  try { await ctx.travelTo({ destination }, { aborted: ctx.cancelled, until }) } catch { return false }
  return true
}

// Take an adjacent exposed source while already at a gravel patch.
// This does not seek a new stand or break any cover. The ordinary
// sifter owns the next turn when there is nothing within pickup range.
function nearbyGravel (ctx, held, recipes) {
  const carried = held('gravel')
  if (!ctx.shared?.expeditionStarterOnly || ctx.memory?.stage !== 'stronghold' || ctx.memory.stronghold?.departed ||
      ctx.memory.recovery || ctx.memory.lootRecovery || ctx.shared.inventoryUncertain || ctx.shared.mineFetch ||
      !carried || carried >= Math.min(4, recipes) || held('flint') || !held('feather') || held('arrow') < 4 ||
      !ctx.hands?.mine || !ctx.hands.canMine || ctx.cancelled() || !daylight(ctx)) return null
  const feet = ctx.getFeet?.(), used = occupied(ctx.runtime.inventory())
  if (!feet || used == null || used > 33) return null
  const { gravelAccess, canCollectBrokenStone } = require('../dragon-stone-cover')
  const rested = require('../supply-cell-rest').cellRest(ctx.shared, 'overworld', { now: ctx.now, getBlock: ctx.getBlock })
  const usable = gravelAccess(ctx, { skip: require('../dragon-supply-gather').unavailable(ctx), rested })
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    for (const dy of [0, -1]) {
      const p = { x: Math.floor(feet.x) + dx, y: Math.floor(feet.y + 0.01) + dy, z: Math.floor(feet.z) + dz }
      const b = ctx.getBlock(p.x, p.y, p.z), above = ctx.getBlock(p.x, p.y + 1, p.z)
      if (b?.name !== 'minecraft:gravel' || !above?.known || above.boundingBox !== 'empty' || above.extra?.length ||
          !canCollectBrokenStone(ctx.getBlock, p, feet, true) || !usable(p)) continue
      const target = { ...p, accessPreparation: 'quarry', expectedName: b.name, expectedRuntimeId: b.runtimeId }
      if (ctx.hands.canMine(target)) return { target, rested }
    }
  }
  return null
}

async function gatherGravel (ctx, held, recipes) {
  const next = nearbyGravel(ctx, held, recipes)
  if (!next || ctx.cancelled() || ctx.runtime.combatOwns?.()) return null
  const before = held('gravel'), { target, rested } = next
  ctx.activity?.('次の矢にも使えるよう、手の届く砂利をまとめて集めています。')
  const mined = await ctx.hands.mine(target)
  if (ctx.cancelled() || ctx.shared.inventoryUncertain || ctx.runtime.combatOwns?.()) return '砂利と持ち物を再確認します。'
  if (!mined || !require('../mining/mine-common').air(ctx.getBlock(target.x, target.y, target.z))) rested.miss(target, 0, 0)
  const after = held('gravel')
  return after > before ? `矢の材料用に砂利を${after}個確保しました。` : '砂利か火打石の受け取りを確認します。'
}

function arrowActivity (held) {
  const have = '（矢' + held('arrow') + '本）'
  if (!held('stick')) return '矢に使う棒を用意しています' + have + '。'
  if (!held('feather')) return '矢の羽根を集めるためニワトリを探しています' + have + '。'
  if (!held('flint')) return (held('gravel') ? '砂利を掘り直して火打石を集めています' : '矢に使う火打石を取るため砂利を探しています') + have + '。'
  return '矢の材料がそろいました。作業台を確認します' + have + '。'
}

module.exports = { nearbyChicken, nearbyGravel, gatherGravel, searchHome, detour, arrowActivity }
