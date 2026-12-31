'use strict'

const { buildGate, useGate, leaveGate, nearestGate, cell, center, distance, held, floor, air, pending, live, place } = require('./dragon-nether-portal')
const { isSupportedFood } = require('../actions/food')
const { approachHome } = require('./dragon-early-home')
const { chestOf } = require('./house/house-spawn')
const { inside, leaveHouse } = require('./house/house-exit')
const { openDoor } = require('./house/house-door')
const { nearby, recordStep, retrieve, returnAlongRoute, retreatFromFlyer, survey, findWart, reachable } = require('./dragon-nether-route')
const { barterGoldGoal, pearlProgress, stepBarter, MIN_GOLD_BATCH } = require('./dragon-barter')
// A return through the nether gate can come out at another overworld gate (one the server made when the home gate
// was out of its search range): that gate is recorded and accepts the return proof. Without it the probe trip never
// certified and the Bot went in and out again (live 2026-12-07 00:56-01:11 JST, a new gate about 190 m from home).
const { recordOverworldArrivalGate } = require('./dragon-nether-relink')
const { staleLandmarks } = require('./goal/landmark-check')
const { NETHER_FOOD_MIN } = require('./nether/nether-food')
const { EYES_WANTED } = require('./stronghold/eye-plan')
const { keepInventoryRule } = require('./keep-inventory')
const { noteWarped, biomeReport, huntOpen, stepPearlHunt, resumeHunt, pearlsHeld } = require('./nether/warped-forest')
const { bootsWaived, noteNether, noteOverworld } = require('./nether/boots-waiver')
const blazePost = require('./nether/blaze-post')
// The fire resistance brew is made when its nether wart is at hand or was seen; it is not searched for, and the plan
// does not wait on it. Required, it stood between the first rods and the rest: a trip for wart that a fortress may
// not have, then bottles, a stand and the brewing, for three potions of three minutes each.
const BREW_GIVE_UP_MS = 30 * 60000

const count = (ctx, name) => held(ctx, 'minecraft:' + name)
const DROPS_WANTED = { blaze_rod: Infinity, nether_wart: 16, soul_sand: 4, magma_cream: 4 }
// Carried and stashed at home (valuables-bank.js): a death in the nether no longer takes what was banked.
const atHand = (ctx, name) => count(ctx, name) + require('./valuables-bank').stashed(ctx, name)
const eyeBudget = ctx => atHand(ctx, 'ender_eye') + atHand(ctx, 'blaze_powder') + 2 * atHand(ctx, 'blaze_rod')
const potion = ctx => ctx.supplies.countPotion('fire_resistance')
const effect = ctx => ctx.supplies.remainingEffect('fire_resistance')
const safetyFood = ctx => (ctx.runtime.inventory()?.items ?? []).reduce((sum, i) => sum + (isSupportedFood(i.name, ctx.runtime.raw()) ? i.count : 0), 0)
const stopped = reason => ({ done: false, phase: 'waiting', reason })
// Gold for the barter that needs no mining: ingots and raw gold, carried or in a recorded chest.
function goldAtHand (ctx) {
  const { banked } = require('./nether/tunnel-pick-budget')
  return ['gold_ingot', 'raw_gold'].reduce((sum, name) => sum + count(ctx, name) + banked(ctx.shared, name), 0)
}

function portalProof (record, raw, destination, arrivedGate = null) {
  const event = record.lastTransition, departure = record.nether.departure
  const gates = destination === 'nether'
    ? [record.nether.gate].filter(Boolean)
    : [record.nether.homeGate, arrivedGate, ...(record.nether.extraOverworldGates ?? [])].filter(Boolean)
  return gates.length > 0 && !!event?.position && gates.some(gate => distance(event.position, gate) < 8) && !!departure && event?.from === departure.from && event.to === destination && event.respawn === false &&
    (!raw.dimension || raw.dimension === destination) && event.connectionId === departure.connectionId &&
    event.deathId === departure.deathId && Number.isSafeInteger(event.sequence) && event.sequence > departure.sequence
}

async function cross (ctx, gate, to) {
  const record = ctx.memory, raw = ctx.runtime.raw(), n = record.nether
  const life = record.lastLife
  if (!life || life.connectionId !== raw.connectionId || life.deathId == null) return stopped('ゲートに入る前に生存情報を確認しています')
  // Save the departure before stepping into the gate. A dimension transition
  // invalidates an in-flight step's old world scope.
  if (n.departure?.from !== raw.dimension || n.departure.connectionId !== raw.connectionId || n.departure.deathId !== life.deathId) {
    n.departure = { from: raw.dimension, connectionId: raw.connectionId, deathId: life.deathId, sequence: record.lastTransition?.connectionId === raw.connectionId ? record.lastTransition.sequence : 0 }
    return pending('出発する次元・ゲートと生存情報を記録しました')
  }
  return useGate(ctx, gate, to)
}

async function afterEntry (ctx, n, gate, dim) {
  const proof = ctx.memory.lastTransition
  if (proof?.respawn === true) return null
  const key = proof && proof.to === dim && proof.connectionId === ctx.runtime.raw().connectionId ? [proof.connectionId, proof.sequence].join(':') : null
  if (!key || n.arrival?.key === key && n.arrival.cleared) return null
  if (!n.arrival || n.arrival.key !== key) n.arrival = { key }
  const exit = require('./nether/gate-exit')
  // Waiting to reuse a portal in the open exposed the newly returned
  // cargo to archers for sixteen seconds. Start walking to storage now.
  const home = ctx.shared?.playerBase
  const delivery = dim === 'overworld' && n.roundTrip && home && typeof ctx.supplies?.store === 'function' &&
    ['ender_pearl', 'blaze_rod', 'blaze_powder', 'ender_eye'].some(item => count(ctx, item) > 0)
  if (!n.arrival.leftAt) {
    // The fight stands down for the walk out of the gate and takes its turn back whether the walk went or not
    // (nether/fight-yield.js). Fought inside the gate, each knock of a magma cube put the Bot out of the portal and
    // back into it, and four seconds in it sent the Bot to the overworld again with the cubes behind it: 14 seconds in
    // the nether, health 19.8 → 9.8 (live 2026-12-10 09:42:38-09:42:56 JST; the same bounce as 2026-12-09 23:49).
    const turn = require('./nether/fight-yield')
    if (dim === 'nether') turn.give(ctx.shared, 4000)
    let left = false
    try {
      left = await leaveGate(ctx, gate, { entrance: dim === 'nether' && n.sheltered ? n.shelter?.entrance ?? null : null,
        toward: delivery ? home : null })
    } finally { if (dim === 'nether') turn.back(ctx.shared) }
    if (left) {
      n.arrival.leftAt = Date.now()
      if (dim === 'nether') {
        const feet = cell(ctx.getFeet())
        ctx.log?.(`プレイヤーモード: ネザーのゲートを出ました（足元 ${feet.x}, ${feet.y}, ${feet.z}・落ちる側 ${exit.dropSides(ctx.getBlock, feet)}/8${n.shelter?.entrance && feet.x === n.shelter.entrance.x && feet.z === n.shelter.entrance.z ? '・囲いの入口' : ''}）`)
      }
    }
    return pending('到着ゲートから一度外へ出ます')
  }
  if (Date.now() - n.arrival.leftAt < 16000) {
    // The gate's rest matters only to a Bot that goes back through it: one that goes on does not stand it out in the
    // open (nether/gate-exit.js). `cleared` is set once the rest is over, on whichever later step sees it.
    if (delivery) { n.arrival.delivering = true; return null }
    if (dim === 'nether' && exit.goesOn(n)) return null
    return pending('ゲートの外で再使用できるまで待機しています')
  }
  n.arrival.cleared = true
  return null
}

function shelterPlan (ctx, n, at = n.gate) {
  for (const [dx, dz] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
    const atOffset = (ahead, side, up = 0) => ({ x: at.x + dx * ahead - dz * side, y: at.y + up, z: at.z + dz * ahead + dx * side })
    const get = p => ctx.getBlock(p.x, p.y, p.z)
    const plan = []
    let ok = true
    for (let a = 2; a <= 3 && ok; a++) for (let s = -1; s <= 1 && ok; s++) {
      if (!floor(get(atOffset(a, s, -1)))) { ok = false; break }
      for (let h = 0; h < 3; h++) {
        const p = atOffset(a, s, h), b = get(p), wall = s !== 0 || h === 2
        if (wall && air(b)) plan.push(p)
        else if (wall ? !floor(b) : !air(b)) { ok = false; break }
      }
    }
    if (ok) return { steps: plan.sort((a, b) => a.y - b.y), entrance: atOffset(2, 0) }
  }
  return null
}

function landingStep (ctx, gate) {
  const frame = ctx.getBlock(gate.x, gate.y, gate.z)
  if (frame?.known !== true || !['x', 'z'].includes(frame.properties?.portal_axis)) return null
  const axisX = frame.properties.portal_axis === 'x'
  for (const sign of [1, -1]) {
    for (let step = 1; step <= 3; step++) {
      const x = gate.x + (axisX ? 0 : sign * step), z = gate.z + (axisX ? sign * step : 0), y = gate.y - 1
      const below = ctx.getBlock(x, y, z)
      if (!air(ctx.getBlock(x, y + 1, z)) || !air(ctx.getBlock(x, y + 2, z))) break
      if (floor(below)) continue
      const previous = ctx.getBlock(x - (axisX ? 0 : sign), y, z - (axisX ? sign : 0))
      if (air(below) && floor(previous)) return { x, y, z }
      break
    }
  }
  return null
}

async function outpost (ctx, n) {
  if (n.sheltered) return null
  if (!n.shelter) {
    n.shelter = shelterPlan(ctx, n)
    if (!n.shelter) {
      const candidates = reachable(ctx).filter(p => distance(p, n.gate) <= 8).sort((a, b) => distance(a, n.gate) - distance(b, n.gate))
      for (const p of candidates.slice(0, 40)) {
        n.shelter = shelterPlan(ctx, n, p)
        if (n.shelter) break
      }
    }
  }
  if (!n.shelter) {
    // The portal sometimes opens over a drop. Verify a natural refuge rather
    // than placing a roof or picking a direction over an unknown floor.
    const refuge = reachable(ctx).find(p => distance(p, n.gate) <= 9 && floor(ctx.getBlock(p.x, p.y + 2, p.z)) &&
      [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([x, z]) => floor(ctx.getBlock(p.x + x, p.y, p.z + z))).length >= 2)
    if (!refuge) {
      n.returning = 'unsafe_exit'
      return pending('ネザー側の出口に退避場所を作れないため地上へ戻ります')
    }
    n.shelter = { entrance: refuge, steps: [] }
  }
  const step = n.shelter.steps.find(p => !floor(ctx.getBlock(p.x, p.y, p.z)))
  if (!step) { n.sheltered = true; return null }
  if (count(ctx, 'cobblestone') < 1) { n.returning = 'supplies'; return pending('遮蔽用の丸石を補給します') }
  return place(ctx, { item: 'minecraft:cobblestone', position: step })
}

async function ingredients (ctx, n, at) {
  if (!n.wartBed || count(ctx, 'nether_wart') < 1 && ctx.getBlock(n.wartBed.x, n.wartBed.y, n.wartBed.z)?.name !== 'minecraft:nether_wart') {
    n.wartBed = findWart(ctx, at)
  }
  if (!n.wartBed) return null
  const wart = n.wartBed
  let position = wart, name = 'minecraft:nether_wart'
  if (count(ctx, 'nether_wart') > 0) {
    if (count(ctx, 'soul_sand') > 0) return null
    position = { ...wart, y: wart.y - 1 }; name = 'minecraft:soul_sand'
    if (!air(ctx.getBlock(wart.x, wart.y, wart.z))) return null
  }
  if (ctx.getBlock(position.x, position.y, position.z)?.name !== name) return null
  if (distance(at, position) > 4) {
    const stand = reachable(ctx).sort((a, b) => distance(a, position) - distance(b, position)).find(p => distance(p, position) < 4)
    if (!stand) return null
    if (await ctx.hands.walk(center(stand))) recordStep(n, cell(ctx.getFeet()))
    return pending('ネザーウォート畑の安全な足場へ向かいます')
  }
  const target = { ...position, accessPreparation: 'nether_ingredient', expectedName: name }
  if (!ctx.hands.canMine(target)) return null
  await ctx.hands.mine(target)
  return pending('醸造材料を採取し、ドロップの受信を確認します')
}

async function hunt (ctx, n) {
  const at = cell(ctx.getFeet()), actors = nearby(ctx, 40)
  // A drop is walked to only while the bag holds fewer of it than the plan can use: with 65 magma cream carried the Bot
  // still stood by one more at its gate (live 2026-12-10 04:00:31 JST).
  const drops = actors.filter(a => a.kind === 'item' && Object.entries(DROPS_WANTED).some(([name, most]) => a.name === 'minecraft:' + name && count(ctx, name) < most))
  const enemies = actors.filter(a => a.kind !== 'item')
  if (n.firstReturned && !n.brewed && potion(ctx) > 0) n.brewed = true
  // No arrows is no reason to turn back: the kit may come without them when feathers and flint are not at hand
  // (dragon-supplies.js `arrowStock`), and the sword answers a blaze that comes close.
  // A wither skeleton or a brute within five blocks sent the Bot home through the gate. With its own tunnel behind it
  // that is 650 m and a kit judged again for an enemy the fight answers, and one that a tunnel two cells high keeps
  // out: hurt, the wait for health takes the Bot into the tunnel (nether/tunnel-refuge.js). Without a tunnel as before.
  const tunnelled = Array.isArray(n.fortressTunnel?.dug) && n.fortressTunnel.dug.length >= 16
  if (ctx.runtime.raw().health <= 12 || safetyFood(ctx) < NETHER_FOOD_MIN ||
      !tunnelled && enemies.some(a => /wither_skeleton|piglin_brute/.test(a.entityType) && a.distance < 5)) {
    n.returning = 'supplies'
    return pending('体力・補給・接敵状況から退路へ戻ります')
  }
  // Under fire from a ghast we cannot shoot back at (no bow/arrows or out of
  // 32 m bow range): step back along the recorded route or into a safer cell
  // instead of standing exposed on a ledge.
  const hasBow = count(ctx, 'bow') > 0 && count(ctx, 'arrow') > 0
  const recentHit = Date.now() - Number(ctx.shared?.recentDamageNoPrimary?.at ?? NaN) <= 6000
  // …or one the bow did not answer: hit again while the health runs low (live 2026-12-07 01:54 JST the bow
  // refused every shot on a lava-edged ledge and the Bot stood until it died).
  const low = recentHit && ctx.runtime.raw().health <= 12
  const unshootableGhasts = enemies.filter(a => a.entityType === 'minecraft:ghast' && (!hasBow || a.distance > 32 || low))
  if (unshootableGhasts.length && (recentHit || ctx.runtime.raw().health <= 16)) {
    const backed = await retreatFromFlyer(ctx, n, unshootableGhasts)
    if (backed) return backed
  }
  const blaze = enemies.find(a => a.entityType === 'minecraft:blaze')
  // The place is the blaze's own, taken again at each sight of one (nether/blaze-site.js).
  if (blaze) require('./nether/blaze-site').seen(n, blaze)
  const needsWart = !n.brewed && !count(ctx, 'nether_wart')
  const needsCream = !n.brewed && !count(ctx, 'magma_cream') && !count(ctx, 'slime_ball')
  const cube = needsCream && enemies.find(a => a.entityType === 'minecraft:magma_cube')
  // The trip for the brew's ingredients is made only for wart that is carried or was seen (BREW_GIVE_UP_MS above).
  const brewTrip = Boolean(n.firstReturned && !n.brewed && !n.brewGivenUp && (count(ctx, 'nether_wart') || n.wartBed))
  const resourcesReady = !needsWart && !needsCream
  // The first two rods are carried home at once only where a death would lose them.
  const bootstrap = !n.firstReturned && !keepInventoryRule(ctx)
  const sourceFound = Boolean(n.fortress || n.blazeSite)
  const cargoReady = bootstrap ? count(ctx, 'blaze_rod') >= 2 && sourceFound : brewTrip ? resourcesReady : eyeBudget(ctx) >= EYES_WANTED && sourceFound
  if (cargoReady) {
    n.returning = bootstrap ? 'first_rods' : brewTrip ? 'ingredients' : 'rods'
    return pending('採取した素材を持って地上へ戻ります')
  }
  const cover = require('./nether/blaze-cover').blazeCover(ctx, n, enemies)
  const target = brewTrip ? cube || (blaze?.distance < 8 && blaze) : cover?.target || blaze || cube
  // The first pair is already at home. In a loss-on-death world an
  // unprotected fight for all the remaining rods can undo a whole trip.
  // This return is not evidence of a complete eye budget.
  const rods = count(ctx, 'blaze_rod')
  if (rods && n.firstReturned && n.banked && !brewTrip && sourceFound && !keepInventoryRule(ctx) &&
      !(ctx.supplies.remainingEffect?.('fire_resistance') > 20000) &&
      (rods >= 2 || cover && !hasBow && cover.exposure(at) >= 2)) {
    n.returning = 'secure_rods'
    return pending(`ブレイズロッド${rods}本を確保したので、いったん拠点へ預けに戻ります。`)
  }
  if (cover && !blazePost.inside(ctx, n, at)) {
    const retreat = await cover.retreat()
    if (retreat || !live(ctx)) return retreat ?? pending('ブレイズの射線を確認します。')
  }
  const sword = await require('./nether/hunt-sword').fortressSword(ctx, n, at, enemies, pending)
  if (sword) return sword
  // Once the spawner is known, branch off inside the tunnel. Waiting for
  // the platform to be clear before digging a refuge can cost the whole kit.
  if (!brewTrip && !keepInventoryRule(ctx) && !potion(ctx) &&
      !(ctx.supplies.remainingEffect?.('fire_resistance') > 20000) && !blazePost.inside(ctx, n, at)) {
    const gallery = await require('./nether/blaze-gallery').step(ctx, n, at, { enemies, rods, recordStep, drops, cover })
    if (gallery || !live(ctx)) return gallery ?? pending('要塞の壁を再確認します。')
  }
  // By the blazes' spawner the hunt is held from a pit next to it (nether/blaze-post.js), not on the open platform.
  if (!brewTrip) {
    const posted = await blazePost.step(ctx, n, at, { blazes: enemies.filter(a => a.entityType === 'minecraft:blaze'), rods: drops.filter(a => a.name === 'minecraft:blaze_rod' && (!cover || cover.allow(cell(a.position)))) })
    if (posted) return posted
  }
  const missed = n.missedShot
  const occluded = missed?.id === target?.runtimeId && missed?.position && target?.position && distance(missed.position, target.position) < 1 && Date.now() < missed.until
  if (target && !occluded && target.distance <= 32) {
    // A potion carried is drunk; none left is no reason to walk home (the plan does not wait on the brew).
    if (potion(ctx) && effect(ctx) < 20000) {
      await ctx.supplies.drink('fire_resistance', { signal: ctx.signal })
      return pending('受信した耐火効果を確認しています')
    }
    // Leave other hostiles to the regular defensive combat mode.
    const weapon = target.distance <= 3 || !hasBow ? 'melee' : 'bow'
    if (live(ctx)) {
      try {
        const result = await ctx.runtime.expeditionStrike(target, weapon, { signal: ctx.signal })
        if (result?.shotsRequested || result?.hitsRequested) return pending('単体を攻撃し、戦利品は実際の持ち物で確認します')
      } catch (error) {
        if (ctx.signal?.aborted) throw error
      }
      n.missedShot = { id: target.runtimeId, position: target.position, until: Date.now() + 8000 }
    }
  }
  const loot = await retrieve(ctx, n, drops, cover)
  if (loot) return loot
  if (cover && !brewTrip && !blazePost.inside(ctx, n, at) && live(ctx)) {
    const corner = await cover.approach(hasBow, recordStep)
    if (corner) return corner
  }
  if (!n.brewed) {
    const gathered = await ingredients(ctx, n, at)
    if (gathered) return gathered
  }
  return survey(ctx, n, brewTrip ? needsWart ? 'wart' : 'magma' : 'blaze')
}

async function exitHome (ctx) {
  const { getFeet, getBlock, log, shared } = ctx
  const walk = p => live(ctx) && ctx.hands.walk(p)
  const door = options => openDoor({ origin: shared.playerHouse.origin, getBlock, getFeet, walk, log, useDoor: p => ctx.operations.interactions.useDoor(p), useBlock: options => ctx.hands.useBlock?.(options), ladderMove: request => ctx.runtime.mineLadderMove(request, { signal: ctx.signal }), aborted: () => !live(ctx), ...options })
  await leaveHouse({ house: shared.playerHouse, getBlock, getFeet, walk, door, log })
  return pending('ネザーゲートへ向かうため本拠点のドアから出ます')
}

// The way in is the nearer of the home gate and an overworld gate the return came out at from this same nether
// gate: after a return the Bot walked about 190 m back to the home gate on every trip (live 2026-12-07 01:16-01:26
// JST, nine minutes). A received gate cell that is no longer a portal is not used.
function entryGate (ctx, n) {
  const feet = ctx.getFeet()
  const portalGone = g => { const b = ctx.getBlock(g.x, g.y, g.z); return b?.known === true && !/portal$/.test(String(b.name ?? '')) }
  const linked = (n.extraOverworldGates ?? []).filter(g => (!g.fromNetherGate || !n.gate || distance(g.fromNetherGate, n.gate) < 8) && !portalGone(g))
  if (!feet || !linked.length) return n.homeGate
  return [n.homeGate, ...linked].sort((a, b) => distance(feet, a) - distance(feet, b))[0]
}

// This decision uses only received inventory and chest records. Even
// when the bed is blocked it can be made without leaving the house.
function switchToHunt (ctx, n) {
  if (!n.barterGoal || !n.fortressReturn || !ctx.shared?.expeditionStarterOnly || n.returning ||
      pearlProgress(ctx) >= n.barterGoal || goldAtHand(ctx) >= MIN_GOLD_BATCH) return null
  const scout = require('./nether/warped-scout')
  if (!huntOpen(n) && !scout.available(ctx, { ...n, barterExhausted: true })) return null
  n.pearlGoal = n.barterGoal
  delete n.barterGoal
  n.barterExhausted = true
  scout.prepare(ctx, n)
  return pending('交易用の金が足りないため、歪んだ森でエンダーパールを集める準備に移ります。')
}

async function overworld (ctx, n) {
  // A fresh trip rechecks all positions. The verified structure remains.
  if (ctx.shared?.blazeGallery) delete ctx.shared.blazeGallery
  const at = cell(ctx.getFeet())
  // Remembered gates received as gone are let go before any is walked to or waited at (goal/landmark-check.js): the
  // Bot waited beside a home gate the base's building had replaced (live 2026-12-08 03:16-03:28 JST).
  staleLandmarks({ record: ctx.memory, shared: ctx.shared, dimension: 'overworld', getBlock: ctx.getBlock, log: ctx.log })
  // Out of the house first only to find the gate. A departure left from an earlier trip (a death in the nether keeps
  // it) no longer sends the Bot out before the kit is ready: it walked out of the door every five seconds while the
  // kit's own supply walked it back to the chest inside (live 2026-12-07 22:42-22:46 JST, 「ネザーゲートへ向かうため
  // 本拠点のドアから出ます」 and 「掘り始めた区間を仕上げる床材・照明・道具を補給します」). The way out comes after the kit.
  if (!n.homeGate && inside(ctx.shared.playerHouse?.origin, ctx.getFeet())) return exitHome(ctx)
  if (!n.homeGate) {
    const gate = nearestGate(ctx.getBlock, at, 8)
    if (!gate) return buildGate(ctx, n)
    n.homeGate = gate
    return pending('地上のゲートブロックと座標を記録しました')
  }
  const arrivedGate = recordOverworldArrivalGate(ctx, n)
  const proof = portalProof(ctx.memory, ctx.runtime.raw(), 'overworld', arrivedGate)
  if (proof && n.returning) {
    if (n.returning === 'unsafe_exit') n.unsafeExit = true
    if (n.returning === 'probe') n.roundTrip = true
    if (n.returning === 'barter_none') n.barterExhausted = true
    if (count(ctx, 'blaze_rod') >= 2) n.firstReturned = true
    if (n.returning === 'rods') n.fortressReturn = true
    n.route = []
    n.returning = null
    n.departure = null
  } else if (n.returning && !proof) {
    // Death/reconnect without an arrival receipt cannot certify a handoff.
    n.returning = null
    n.route = []
  }
  if (n.unsafeExit) return stopped('ネザー側の足場を確保できず地上へ帰還しました。出口の修復後、ネザーで地形を再確認します。')
  if (n.barterGoal) {
    if (pearlProgress(ctx) >= n.barterGoal) {
      delete n.barterGoal
      ctx.shared.dragonGoldBoots = false
      return { done: true, reason: 'ピグリン交易で必要なエンダーパールを確認し、現世へ戻りました。' }
    }
    if (n.barterExhausted) {
      delete n.barterGoal
      ctx.shared.dragonGoldBoots = false
      return { done: true, reason: 'ネザーで交易できるピグリンが見つからなかったため、現世の洞窟探索へ切り替えます。' }
    }
    // Only gold that is carried or banked is bartered. A piglin gives pearls for about one ingot in fifteen, and the
    // mine gave about one raw gold an hour (live 2026-12-09 03:14-10:28 JST, four for one pair of boots): mined for,
    // a batch of forty-eight ingots stood days in front of a handful of pearls.
    const gold = goldAtHand(ctx)
    if (count(ctx, 'gold_ingot') < MIN_GOLD_BATCH && gold < MIN_GOLD_BATCH) {
      const hunt = switchToHunt(ctx, n)
      if (hunt) return hunt
      delete n.barterGoal
      n.barterExhausted = true
      ctx.shared.dragonGoldBoots = false
      ctx.log?.(`プレイヤーモード: 交易に使える金は手持ちと収納を合わせて ${gold} 個です（${MIN_GOLD_BATCH} 個未満）。金を掘りには行かず、エンダーマンからパールを集めます`)
      return { done: true, reason: '交易に使える金が足りないため、エンダーマンからパールを集めます。' }
    }
  } else if (n.pearlGoal) {
    // The pearls of the warped forest (nether/warped-forest.js): done with the pearls, or when the hunt gave up.
    const scout = !n.warped && pearlsHeld(ctx) < n.pearlGoal && require('./nether/warped-scout').prepare(ctx, n)
    if (pearlsHeld(ctx) >= n.pearlGoal || (!scout && !huntOpen(n))) {
      const got = pearlsHeld(ctx) >= n.pearlGoal
      // The last load skips the resupply branch below. Step out toward
      // home before handing it to the eye-crafting stage as well.
      if (got && n.roundTrip && ctx.shared.playerBase && count(ctx, 'ender_pearl') > 0) {
        const leaving = await afterEntry(ctx, n, arrivedGate ?? n.homeGate, 'overworld')
        if (leaving) return leaving
      }
      delete n.pearlGoal
      delete n.pearlHunt
      ctx.shared.dragonGoldBoots = false
      return { done: true, reason: got ? '歪んだ森で必要なエンダーパールを確認し、現世へ戻りました。' : '歪んだ森でパールを集められなかったため、現世の洞窟探索へ切り替えます。' }
    }
  // Rods carried on the overworld are home, whichever way they came (a death under keepInventory brings them too).
  } else if (n.roundTrip && eyeBudget(ctx) >= EYES_WANTED) {
    ctx.shared.dragonGoldBoots = false
    return { done: true, reason: `ネザー往復と、地上でアイ${EYES_WANTED}個分のブレイズ素材を確認しました。` }
  }
  const cooldown = await afterEntry(ctx, n, arrivedGate ?? n.homeGate, 'overworld')
  if (cooldown) return cooldown
  if (n.firstReturned) {
    const chest = ctx.shared.playerBase ?? (ctx.shared.playerHouse?.origin && chestOf(ctx.shared.playerHouse.origin))
    // The first rods are banked only where a death would lose them; rods banked earlier stay for the brew.
    const bankFirst = !n.banked && !n.brewed && !keepInventoryRule(ctx)
    if (bankFirst) {
      if (!chest) return stopped('最初のロッドを預ける本拠点のチェストを確認しています')
      if (!await approachHome(ctx, chest)) return pending('最初のロッドを本拠点へ運んでいます')
      const bank = await ctx.supplies.store(chest, 'blaze_rod', 2)
      if (bank.done) n.banked = true
      return pending(bank.reason)
    }
    if (!potion(ctx) && !n.brewGivenUp) {
      const ready = count(ctx, 'nether_wart') && (count(ctx, 'magma_cream') || count(ctx, 'slime_ball'))
      if (n.brewing || ready) {
        if (!n.brewing && n.banked && !n.rodsBack) {
          if (!chest) return stopped('醸造に使うロッドを預けた本拠点のチェストを確認しています')
          if (!await approachHome(ctx, chest)) return pending('醸造に使うロッドを受け取りに戻ります')
          const retrieved = await ctx.supplies.withdraw(chest, 'blaze_rod', 2)
          if (retrieved.done) { n.rodsBack = true; n.brewing = true; n.brewingSince = Date.now() }
          return pending(retrieved.reason)
        }
        if (!n.brewing || !n.brewingSince) { n.brewing = true; n.brewingSince = Date.now() }
        // Every wait has an end: a brew that does not come (no bottle, no stand, wart gone) is let go, and the rods go on.
        if (Date.now() - n.brewingSince > BREW_GIVE_UP_MS) {
          n.brewing = false; n.brewGivenUp = true
          ctx.log?.('プレイヤーモード: 耐火のポーションを 30 分作れなかったため、醸造を待たずにブレイズロッドを集めます')
          return pending('耐火のポーションは作らずに進みます')
        }
        const brew = await ctx.supplies.brew('fire_resistance', { count: 3, signal: ctx.signal })
        if (!brew.done || !potion(ctx)) return pending(brew.reason)
      }
    }
    if (potion(ctx)) { n.brewed = true; n.brewing = false; delete n.brewingSince }
  }
  // What a death would lose and the nether does not use waits at home (valuables-bank.js).
  const home = ctx.shared.playerBase ?? (ctx.shared.playerHouse?.origin && chestOf(ctx.shared.playerHouse.origin))
  const kept = await require('./valuables-bank').stash(ctx, n, home, { pending, now: (ctx.now ?? Date.now)() })
  if (kept) return kept
  // Storage might decline the cargo. The gate itself still cannot be
  // used again until its cooldown expires.
  if (n.arrival?.delivering && !n.arrival.cleared && Date.now() - n.arrival.leftAt < 16000) return pending('ゲートの再使用まで待機しています')
  const kit = await ctx.supplies.prepare('nether', { signal: ctx.signal })
  if (!kit.done) return pending(kit.reason, kit.result)
  ctx.shared.dragonGoldBoots = true
  const shod = ctx.runtime.armor()?.worn?.some(piece => piece.name === 'minecraft:golden_boots')
  if (!shod && count(ctx, 'golden_boots') > 0) {
    await ctx.operations.armor.equipBest()
    return pending('金のブーツを装備枠で確認しています')
  }
  // Owed and not carried, the boots are made, not waited for: a kit committed for a way back in passes its armour
  // over, and the Bot stood by the gate putting on boots it did not have (live 2026-12-10 05:23:29-).
  if (!shod && !bootsWaived(ctx, (ctx.now ?? Date.now)())) { const got = await ctx.supplies.acquire('golden_boots', 1); return pending(got.reason, got.result) }
  if (count(ctx, 'cobblestone') < 24 && !n.sheltered) { const got = await ctx.supplies.acquire('cobblestone', 24); return pending(got.reason, got.result) }
  if (n.barterGoal && typeof ctx.supplies?.acquire === 'function') {
    const goldGoal = Math.min(barterGoldGoal(Math.max(1, n.barterGoal - pearlProgress(ctx))), Math.max(MIN_GOLD_BATCH, goldAtHand(ctx)))
    if (count(ctx, 'gold_ingot') < goldGoal) { const got = await ctx.supplies.acquire('gold_ingot', goldGoal); return pending(got.reason, got.result) }
  }
  // Under keepInventory a bed by the gate is where the Bot wakes after a death in the nether (nether/gate-bed.js): made
  // at home from wool at hand, set down and used within sight of the gate. Without one the trip goes on as before.
  const gateBed = require('./nether/gate-bed')
  const bedMade = await gateBed.carry(ctx, n)
  if (bedMade) return bedMade
  if (inside(ctx.shared.playerHouse?.origin, ctx.getFeet())) return exitHome(ctx)
  const gate = entryGate(ctx, n)
  const bedSet = await gateBed.place(ctx, n, gate)
  if (bedSet) return bedSet
  return cross(ctx, gate, 'nether')
}

async function stepNether (ctx) {
  if (!live(ctx) || !ctx.getFeet() || ctx.runtime.inventory()?.known !== true || ctx.shared.inventoryUncertain) return stopped('現在地と持ち物の受信を待っています')
  const raw = ctx.runtime.raw(), n = ctx.memory.nether
  biomeReport(ctx, (ctx.now ?? Date.now)())
  if (raw.dimension === 'overworld') { noteOverworld(ctx); return overworld(ctx, n) }
  if (raw.dimension !== 'nether') return stopped('ネザー遠征の次元を再確認しています')
  noteNether(ctx, (ctx.now ?? Date.now)())
  require('./nether/kit-commit').release(ctx.shared) // through the gate: the next kit is judged in full
  const at = cell(ctx.getFeet())
  if (!n.gate) {
    const gate = nearestGate(ctx.getBlock, at, 10)
    if (!gate) return stopped('ネザー側の帰還ゲートを受信するまで出発を保留しています')
    n.gate = gate
    return pending('ネザー側の帰還ゲートと退路の起点を記録しました')
  }
  if (n.unsafeExit) delete n.unsafeExit
  noteWarped(ctx, n)
  if (!n.sheltered && !n.returning && !n.shelter && !n.arrival?.cleared) {
    // On a suspended portal the only initial foothold may be the sill itself.
    // Confirm a walkable landing; build each outward floor from received air
    // adjoining a solid face, with the same placement/inventory receipts as the frame.
    const choices = reachable(ctx)
    if (!choices.some(p => distance(p, n.gate) >= 2 && distance(p, n.gate) <= 5 && air(ctx.getBlock(p.x, p.y, p.z)))) {
      const landing = landingStep(ctx, n.gate)
      if (landing && count(ctx, 'cobblestone') > 0) return place(ctx, { item: 'minecraft:cobblestone', position: landing })
      return stopped('ネザーのゲートの外に安全な足場を確認できないため、着地点の地形更新を待っています。')
    }
  }
  const cooldown = await afterEntry(ctx, n, n.gate, 'nether')
  if (cooldown) return cooldown
  if (n.roundTrip && n.sheltered) {
    const cover = await require('./nether/gate-screen').step(ctx, n, at, (ctx.now ?? Date.now)())
    if (cover) return cover
  }
  if (!n.returning && !n.sheltered) {
    const cover = await outpost(ctx, n)
    if (cover) return cover
  }
  // A walk back begun only for health (dragon-heal.js) is let go once the health is back and the food is enough: the
  // mark stayed until the overworld, so a Bot healed on its way walked on out through the gate at full health.
  if (n.returning === 'supplies' && n.returningFor === 'health' && raw.health >= 18 && safetyFood(ctx) >= NETHER_FOOD_MIN) {
    n.returning = null
    ctx.log?.(`プレイヤーモード: 体力が ${Math.round(raw.health * 10) / 10} まで戻ったため、ゲートへは戻らずネザーの作業を続けます`)
  }
  require('./nether/blaze-cover').resumeHunting(ctx, n, { health: raw.health, fed: safetyFood(ctx) >= NETHER_FOOD_MIN })
  // A hunt for pearls that had begun to strike is not left for supplies (nether/warped-forest.js `resumeHunt`).
  resumeHunt(ctx, n)
  // A pending crossing can outlive the retreat flag (a heal by the
  // portal). The departure only records intent. Only portalProof can
  // confirm arrival, and a later life or crossing invalidates the intent.
  const dep = n.departure, life = ctx.memory.lastLife, last = ctx.memory.lastTransition
  if (!n.returning && n.pearlGoal && held(ctx, 'minecraft:ender_pearl') > 0 &&
      dep?.from === 'nether' && dep.connectionId && dep.connectionId === raw.connectionId &&
      life?.connectionId === dep.connectionId && life.deathId != null && life.deathId === dep.deathId &&
      Number.isSafeInteger(dep.sequence) && dep.sequence === (last?.connectionId === dep.connectionId ? last.sequence : 0)) {
    n.returning = 'secure_pearls'
  }
  if (n.returning !== 'supplies') delete n.returningFor
  if (!n.returning && !n.roundTrip) n.returning = 'probe'
  if (n.returning) {
    if (n.pearlPost || ctx.shared.netherPearlPost?.inside) {
      const opening = await require('./nether/pearl-post').prepareReturn(ctx, n, at, (ctx.now ?? Date.now)())
      if (opening) return pending(opening)
    }
    // Out of the pit by the blazes' spawner first: no walk leads out of it.
    if (await blazePost.leave(ctx, n, at, 'ゲートへ戻るため') !== null) return pending('ブレイズのスポナーの横の穴から上がります')
    const walking = await returnAlongRoute(ctx, n)
    if (walking) return walking
    return cross(ctx, n.gate, 'overworld')
  }
  if (n.barterGoal) return stepBarter(ctx, n, { pearlTarget: n.barterGoal })
  if (n.pearlGoal) return stepPearlHunt(ctx, n, { target: n.pearlGoal })
  return hunt(ctx, n)
}

module.exports = { stepNether, portalProof, eyeBudget, landingStep, entryGate, switchToHunt }
