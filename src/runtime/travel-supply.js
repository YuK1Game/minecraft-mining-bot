'use strict'

const timers = require('node:timers/promises')

// Keep the original snack order. Only fall back to cooked fish from received
// main-inventory slots; raw fish stays out of both meals and travel stock.
const FOOD = /^minecraft:(?:cooked_)?(?:beef|porkchop|mutton|chicken|rabbit)$|^minecraft:(?:bread|apple|carrot|baked_potato)$/
const COOKED_FISH = /^minecraft:cooked_(?:cod|salmon)$/
function travelFood (rt) {
  const inventory = rt.working().inventory
  const items = inventory?.items ?? []
  const usual = items.filter(i => FOOD.test(i.name ?? ''))
  if (inventory?.known !== true || inventory.uncertain || rt.host.shared.inventoryUncertain) return usual
  return usual.concat(items.filter(i => COOKED_FISH.test(i.name ?? '') && Number.isSafeInteger(i.count) && i.count > 0 &&
    Number.isInteger(i.slot) && i.slot >= 0 && i.slot < 36))
}
const countTravelFood = rt => travelFood(rt).reduce((n, item) => n + (item.count ?? 0), 0)

// Food and supplies requested by a long-distance trip or its explicit kit prep.
// A stopped trip no longer owns the input: each yield is followed by a guard.
async function prepGather (rt, operations, input = {}) {
  const { signal } = input
  const initial = rt.raw?.()
  const scopeOf = state => JSON.stringify([state?.connectionId, state?.dimension, state?.runtimeEntityId, state?.lifecycle?.deathId, typeof rt.actualLifeId === 'function' ? rt.actualLifeId() : null])
  const scope = scopeOf(initial)
  const ensure = () => {
    if (signal?.aborted || rt.disposed || rt.disposing || rt.raw?.()?.dead || scopeOf(rt.raw?.()) !== scope) throw Object.assign(new Error('長距離移動の準備を中断しました。'), { code: 'LONG_TRAVEL_CANCELLED' })
  }
  ensure()
  if (rt.quarryJob?.holdsWork()) throw new Error('露天掘りの作業中です。')
  const logTarget = Math.max(0, Math.min(10, input.logs ?? 10))
  // logs: 0 is the food step alone (eat, or hunt within 24 m); no wood is taken.
  if (logTarget > 0 && !rt.longTravelLogAllowance()) throw new Error('先に prepareLongTravel({gather:false}) で準備の許可を出してください。')
  const started = Date.now(), maxMs = Math.min(40 * 60000, input.maxMs ?? 20 * 60000)
  const say = m => rt.host.log(`長距離移動の準備: ${m}`)
  const items = () => rt.working().inventory?.items ?? []
  const count = re => items().filter(i => re.test(i.name ?? '')).reduce((n, i) => n + (i.count ?? 0), 0)
  const LOGS = /^minecraft:[a-z_]+_(?:log|stem)$/
  const hunger = () => { const v = rt.host.shared.vitals?.hunger; return Number.isFinite(v) ? v : Number.isFinite(v?.value) ? v.value : null }
  const feetOf = () => { const p = rt.working().position; return p ? { x: p.x, y: p.y - 1.62, z: p.z } : null }
  const sleep = async ms => { ensure(); await timers.setTimeout(ms, undefined, { signal }); ensure() }
  const wait = async (fn, ms) => { const until = Date.now() + ms; while (Date.now() < until) { if (fn()) return true; await sleep(200) } return fn() }
  // Walk next to a point by the ordinary local movement (radius 1-2, heights -2..+2).
  const walkNear = async (pos, radii = [1, 2]) => {
    ensure()
    const opts = { allowWater: true, allowLowHealth: true, maxDistance: 16 }
    const here = feetOf(); if (!here) return false
    if (Math.hypot(pos.x - here.x, pos.z - here.z) <= 2.2 && Math.abs(pos.y - here.y) <= 2.5) return true
    const cands = []
    for (const r of radii) for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) if (Math.max(Math.abs(dx), Math.abs(dz)) === r) for (const dy of [0, -1, 1, -2, 2]) cands.push({ x: Math.floor(pos.x) + dx + 0.5, y: Math.floor(pos.y) + dy, z: Math.floor(pos.z) + dz + 0.5 })
    cands.sort((a, b) => Math.hypot(a.x - here.x, a.z - here.z) - Math.hypot(b.x - here.x, b.z - here.z))
    // Live 15:14: forty back-to-back previews stalled the event loop for 24 s
    // and the server closed the connection. Yield after each preview and
    // stop planning after two seconds.
    const planUntil = Date.now() + 2000
    for (const t of cands.slice(0, 40)) {
      ensure()
      if (Date.now() > planUntil) return false
      let pv = null; try { rt.motionOrigin = rt.working(); pv = rt.movement?.preview(t, opts) } catch {}
      await timers.setImmediate(undefined, { signal })
      ensure()
      if (pv?.ready !== true) continue
      try { rt.requireIdle({ inventoryRequired: false }); rt.startMotion('navigation', t, opts) } catch { return false }
      const mover = rt.movement, serial = rt.portableMovementSerial
      const owned = () => rt.movement === mover && rt.portableMovementSerial === serial
      const stop = () => { try { if (owned()) operations.movement.stop('LONG_TRAVEL_CANCELLED') } catch {} }
      signal?.addEventListener('abort', stop, { once: true })
      try {
        ensure()
        await wait(() => !owned() || !['moving', 'settling'].includes(mover?.snapshot()?.phase), 20000)
        if (!owned()) return false
      } finally { signal?.removeEventListener('abort', stop) }
      const f = feetOf(); return !!f && Math.hypot(t.x - f.x, t.z - f.z) <= 1.5
    }
    return false
  }
  const pickup = async center => {
    const drops = rt.allActors().filter(a => a?.kind === 'item' && a.position && Math.hypot(a.position.x - center.x, a.position.z - center.z) <= 5)
    for (const d of drops.slice(0, 4)) await walkNear(d.position, [0, 1])
    await sleep(800)
  }
  let hunts = 0, logsTried = 0, eatRefused = false, rottenTried = false
  const woolTarget = Math.max(0, Math.min(64, input.wool ?? 0)), WOOL = /^minecraft:[a-z_]*wool$/
  const foodTarget = Math.max(0, Math.min(16, input.food ?? 0))
  const skipLog = new Set() // logs that could not be reached or mined are not tried again
  while (Date.now() - started < maxMs) {
    ensure()
    const st = rt.working(); if (!st.position || st.dead) { await sleep(1000); continue }
    // 1. food first while hunger is below 18
    if ((hunger() ?? 20) < 18) {
      // Live 15:04: a raw chicken matched FOOD but the eat check refused it
      // and the step looped. One refusal ends eating here (emergency rotten
      // flesh is tried once); the step goes on to hunting.
      const rawKeep = rt.require('./modes/raw-meat-keep')
      const vitals = { hunger: hunger(), health: st.health }
      const snack = rawKeep.snackItems(rt.host.shared, vitals, travelFood(rt)).find(i => i.count > 0)
      if (!eatRefused && snack) { try { await operations.food.eat({ signal, ...(Number.isInteger(snack.slot) ? { slot: snack.slot } : {}) }); ensure(); say(`食べました（満腹度 ${hunger()}）`); continue } catch (e) { eatRefused = true; say(`食事を見送り: ${String(e.message ?? e).slice(0, 60)}`) } }
      if (!rottenTried && count(/^minecraft:rotten_flesh$/) > 0) { rottenTried = true; try { await operations.food.eat({ allowEmergencyRotten: true, signal }); ensure(); say(`非常食として腐った肉を食べました（満腹度 ${hunger()}）`); continue } catch {} }
      ensure()
      if (rawKeep.huntForSnack(rt.host.shared, vitals)) {
        const feet = feetOf()
        const animal = rt.allActors().filter(a => a?.kind === 'mob' && a.hostile === false && /^minecraft:(?:cow|pig|sheep|chicken)$/.test(a.entityType ?? '') && a.alive !== false && a.position && a.baby !== true && a.isBaby !== true && Math.hypot(a.position.x - feet.x, a.position.z - feet.z) <= 24).sort((a, b) => Math.hypot(a.position.x - feet.x, a.position.z - feet.z) - Math.hypot(b.position.x - feet.x, b.position.z - feet.z))[0]
        if (animal && hunts < 12) {
          hunts++
          const before = countTravelFood(rt)
          if (await walkNear(animal.position, [1])) {
            for (let hit = 0; hit < 6; hit++) { ensure(); try { await rt.combat.animalAttack(animal.runtimeId, { signal }) } catch { break } await sleep(500); if (!rt.allActors().some(a => String(a.runtimeId) === String(animal.runtimeId) && a.alive !== false)) break }
            await pickup(animal.position)
          }
          if (countTravelFood(rt) > before) say(`食料を得ました（${countTravelFood(rt)}個）`)
          continue
        }
      }
    }
    // 1a. a food stock before a long trip (coordinator 2026-11-14: 5-10)
    if (foodTarget && countTravelFood(rt) < foodTarget && hunts < 24) {
      const feet = feetOf()
      const animal = rt.allActors().filter(a => a?.kind === 'mob' && a.hostile === false && /^minecraft:(?:cow|pig|sheep|chicken|rabbit)$/.test(a.entityType ?? '') && a.alive !== false && a.position && a.baby !== true && a.isBaby !== true && Math.hypot(a.position.x - feet.x, a.position.z - feet.z) <= 32).sort((a, b) => Math.hypot(a.position.x - feet.x, a.position.z - feet.z) - Math.hypot(b.position.x - feet.x, b.position.z - feet.z))[0]
      if (animal) {
        hunts++
        const before = countTravelFood(rt)
        if (await walkNear(animal.position, [1])) {
          for (let hit = 0; hit < 6; hit++) { ensure(); try { await rt.combat.animalAttack(animal.runtimeId, { signal }) } catch { break } await sleep(500); if (!rt.allActors().some(a => String(a.runtimeId) === String(animal.runtimeId) && a.alive !== false)) break }
          await pickup(animal.position)
        }
        if (countTravelFood(rt) > before) say(`食料を得ました（${countTravelFood(rt)}個）`)
        continue
      }
    }
    // 1b. wool from sheep for a respawn bed (coordinator 2026-11-14)
    if (woolTarget && count(WOOL) < woolTarget && hunts < 12) {
      const feet = feetOf()
      const sheep = rt.allActors().filter(a => a?.kind === 'mob' && a.hostile === false && a.entityType === 'minecraft:sheep' && a.alive !== false && a.position && a.baby !== true && a.isBaby !== true && Math.hypot(a.position.x - feet.x, a.position.z - feet.z) <= 24).sort((a, b) => Math.hypot(a.position.x - feet.x, a.position.z - feet.z) - Math.hypot(b.position.x - feet.x, b.position.z - feet.z))[0]
      if (sheep) {
        hunts++
        const before = count(WOOL)
        if (await walkNear(sheep.position, [1])) {
          for (let hit = 0; hit < 6; hit++) { ensure(); try { await rt.combat.animalAttack(sheep.runtimeId, { signal }) } catch { break } await sleep(500); if (!rt.allActors().some(a => String(a.runtimeId) === String(sheep.runtimeId) && a.alive !== false)) break }
          await pickup(sheep.position)
        }
        if (count(WOOL) > before) say(`羊毛を得ました（${count(WOOL)}個）`)
        continue
      }
    }
    // 2. logs
    const logs = count(LOGS)
    if (logs >= logTarget) { if (logTarget > 0) say(`原木 ${logs} 本を持っています`); return { done: true, logs, food: countTravelFood(rt), hunger: hunger() } }
    if (logsTried > 40) break
    const feet = feetOf(), known = []
    for (let dx = -24; dx <= 24; dx++) for (let dz = -24; dz <= 24; dz++) for (let dy = -6; dy <= 12; dy++) {
      const x = Math.floor(feet.x) + dx, y = Math.floor(feet.y) + dy, z = Math.floor(feet.z) + dz
      const b = rt.host.world.getBlock(x, y, z)
      if (b?.known === true && LOGS.test(b.name ?? '')) known.push({ x, y, z, d: Math.hypot(dx, dz) + Math.abs(dy) * 0.5 })
    }
    known.sort((a, b) => a.d - b.d)
    const trunkLow = t => { for (let y = t.y - 1; y >= t.y - 3; y--) { const b = rt.host.world.getBlock(t.x, y, t.z); if (b?.known !== true) return false; if (LOGS.test(b.name ?? '')) continue; return b.boundingBox === 'block' && !/leaves/.test(b.name ?? '') } return false }
    const target = known.find(t => trunkLow(t) && !skipLog.has(`${t.x},${t.y},${t.z}`))
    if (!target) { say('近くに届く原木が見つかりません'); break }
    logsTried++
    if (!(await walkNear(target, [1, 2]))) { skipLog.add(`${target.x},${target.y},${target.z}`); say(`原木 (${target.x},${target.y},${target.z}) の隣へ歩けません（この原木は飛ばします）`); continue }
    const before = count(LOGS)
    ensure()
    try { operations.mining.start([{ x: target.x, y: target.y, z: target.z }]) } catch (e) { skipLog.add(`${target.x},${target.y},${target.z}`); say(`採掘を開始できません: ${String(e.message ?? e).slice(0, 60)}`); await sleep(1000); continue }
    const broken = await wait(() => { const b = rt.host.world.getBlock(target.x, target.y, target.z); return b?.known === true && !LOGS.test(b.name ?? '') }, 35000)
    if (!broken) { skipLog.add(`${target.x},${target.y},${target.z}`); say('原木を壊せませんでした'); continue }
    await pickup(target)
    if (count(LOGS) > before) say(`原木 ${count(LOGS)} 本`)
  }
  ensure()
  return { done: false, logs: count(LOGS), food: countTravelFood(rt), hunger: hunger(), reason: Date.now() - started >= maxMs ? 'TIME_LIMIT' : 'NO_TARGET' }
}

module.exports = { prepGather, countTravelFood }
