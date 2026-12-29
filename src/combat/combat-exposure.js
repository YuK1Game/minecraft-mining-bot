'use strict'

const { evaluateCombatThreat, CONTACT_M } = require('./combat-threat-policy')
const { PROVOKED_WINDOW_MS, PROVOKED_DISTANCE, PROVOKED_SHOOTER_DISTANCE } = require('./combat-profiles')
const threatReachability = require('./threat-reachability')
const { combatSearchBudgetFor } = require('./combat-search-budget')

// Eye height of a standing two-block mob (skeleton 1.74, pillager 1.62).
const TARGET_EYE = 1.6

// solidCover: only a received block with a body counts as being in the way
// (water, lava, cobweb and plants do not). Combat's own choice of target keeps
// the stricter default; a caller that asks "is the Bot safe from this one
// here" (player-flee-threats.js) must not take water for a wall: a drowned
// throws its trident through it (live 2026-11-18 05:09 JST).
// recentDamageAt: when the Bot last lost health (ms). A mob within PROVOKED_DISTANCE inside PROVOKED_WINDOW_MS of
// that is "this one attacked us" - the same evidence the coordinator's profile gate uses. Without it here, the
// profile gate let a neutral mob through and this evaluation then declined it as NOT_CONFIRMED_HOSTILE (live
// 2026-11-19 11:36 JST: an enderman 2.6 m away hit three times for 7 each; combat never started).
function createCombatExposure ({ world, entities, scopeOf, solidCover = false, recentDamageAt = null, provokedBy = null }) {
  function struck () {
    const at = Number(typeof recentDamageAt === 'function' ? recentDamageAt() : NaN), age = Date.now() - at
    return Number.isFinite(at) && age >= 0 && age <= PROVOKED_WINDOW_MS
  }
  let decisionSight = null
  // Only synchronous callers share geometry. Returning (including returning a
  // promise) or throwing ends this scope; the next guard observes a fresh ray.
  // Awareness, life, hostility and motion are evaluated again on every call.
  function withDecision (fn) {
    if (typeof fn !== 'function') throw new TypeError('A combat decision must be a function')
    const parent = decisionSight
    decisionSight = new Map()
    try { return fn() } finally { decisionSight = parent }
  }
  function sightEvidence (from, to, solid = solidCover) {
    if (!from || !to || !['x', 'y', 'z'].every(k => Number.isFinite(from[k]) && Number.isFinite(to[k]))) return null
    const steps = Math.ceil(Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) / 0.25)
    let unknown = false, lastX, lastY, lastZ
    for (let i = 1; i < steps; i++) {
      const f = i / steps, x = Math.floor(from.x + (to.x - from.x) * f), y = Math.floor(from.y + (to.y - from.y) * f), z = Math.floor(from.z + (to.z - from.z) * f)
      // Quarter-block samples often repeat a cell. Read its received state
      // once within this synchronous ray; the next ray still observes anew.
      if (x === lastX && y === lastY && z === lastZ) continue
      lastX = x; lastY = y; lastZ = z
      const b = world.getBlock(x, y, z)
      if (b?.known !== true) { unknown = true; continue }
      if (solid ? b.boundingBox !== 'empty' && !/^minecraft:(?:air|cave_air|void_air)$/.test(b.name) : b.extra?.length || !(/^minecraft:(?:air|cave_air|void_air)$/.test(b.name) || b.boundingBox === 'empty' && !/water|lava|bubble|powder_snow|cobweb|portal/.test(String(b.name)))) return false
    }
    return unknown ? null : true
  }
  // Attack sight between the two bodies, not one ray: an archer behind a
  // one-block rise shoots from its eye over the edge while the ray from the
  // bot's eye to its body centre ends inside that block. Any clear ray is
  // sight; blocked only when every ray is blocked.
  function bodySight (from, target, solid = solidCover) {
    const p = target.position, feetY = from.y - 1.62
    const eye = { ...p, y: p.y + TARGET_EYE }
    const rays = [[from, { ...p, y: p.y + 0.9 }], [from, eye], [eye, { ...from, y: feetY + 0.9 }]]
    let unknown = false
    for (const [a, b] of rays) {
      const value = sightEvidence(a, b, solid)
      if (value === true) return true
      if (value === null) unknown = true
    }
    return unknown ? null : false
  }
  function targetSight (target, state) {
    const from = state.position, to = { ...target.position, y: target.position.y + 0.9 }
    if (!decisionSight) return bodySight(from, target)
    const revisionOf = world.revision, getBlock = world.getBlock
    const revision = typeof revisionOf === 'function' ? revisionOf.call(world) : null
    // No authoritative world version means no reuse, even inside one decision.
    if (!Number.isSafeInteger(revision) || revision < 0) return bodySight(from, target)
    const scope = scopeOf(state)
    if (scope == null) return bodySight(from, target)
    const key = JSON.stringify([scope, revision, state.dimension, String(state.runtimeEntityId), String(target.runtimeId), String(target.uniqueId), target.entityType, target.dimension, ...['x', 'y', 'z'].map(k => from?.[k]), ...['x', 'y', 'z'].map(k => to[k])])
    const cached = decisionSight.get(key)
    if (cached && cached.getBlock === getBlock && cached.revisionOf === revisionOf) return cached.value
    const value = bodySight(from, target)
    if (world.getBlock === getBlock && world.revision === revisionOf && revisionOf.call(world) === revision) decisionSight.set(key, { value, getBlock, revisionOf })
    return value
  }
  const enemyAttackRoutes = new Map()
  const combatSearchBudget = combatSearchBudgetFor(world)
  function evaluate (target, state) {
    let sight = null, routeToBot = null, motion = null
    try { sight = targetSight(target, state) } catch {}
    try { motion = entities.motion?.(target.runtimeId) ?? null } catch {}
    let result = evaluateCombatThreat({ target, state, sight, motion })
    // Who hit the Bot is read in one place when there is one (provocation.js); without it, the rule of before.
    // A crossbow piglin is asked out to its shot, as provocation.js and the profile gate do (6c7a359): asked only within
    // 4 m here, the one shooting the Bot from 4.3-6.3 m in its hole was never fought, 19.8 to 0 in 70 s (live 2026-12-11
    // 18:09:40-18:10:49 JST, warped forest (1930, 63, 1825)).
    const askOut = target?.entityType === 'minecraft:piglin' ? PROVOKED_SHOOTER_DISTANCE : PROVOKED_DISTANCE
    const told = Number.isFinite(result.distance) && result.distance <= askOut && typeof provokedBy === 'function' ? provokedBy(state, target) : null
    const provoked = typeof told === 'boolean' ? told : Number.isFinite(result.distance) && result.distance <= PROVOKED_DISTANCE && struck()
    if (provoked) result = evaluateCombatThreat({ target, state, sight, motion, provoked })
    if (result.accessKind === 'enemy_walk_route' && Number.isFinite(result.distance) && result.distance <= result.recognitionRadius) {
      const feet = state.position && { x: state.position.x, y: state.position.y - 1.62, z: state.position.z }
      const key = JSON.stringify([scopeOf(state), String(target.runtimeId), String(target.uniqueId), ...['x', 'y', 'z'].map(k => Math.floor(feet?.[k])), ...['x', 'y', 'z'].map(k => Math.floor(target.position?.[k]))])
      const cached = enemyAttackRoutes.get(key), now = Date.now()
      if (cached && cached.reader === world.getBlock && (cached.observer ? cached.observer.current() : Number.isSafeInteger(cached.revision) && cached.revision === world.revision?.()) && now - cached.at >= 0 && now - cached.at < (cached.value === null ? 50 : 750)) routeToBot = cached.value
      else {
        let searched = false
        const observer = world.observeTerrain?.() ?? null, revision = world.revision?.(), reader = world.getBlock
        try {
          const probe = combatSearchBudget.search(maxMs => {
            const run = () => threatReachability.seekCells(world, target.position, feet, { radius: result.recognitionRadius, maxNodes: 5000, maxMs })
            return observer ? observer.run(run) : run()
          }, { urgent: result.distance <= 3.5 || target.entityType === 'minecraft:creeper' && target.primed === true && result.distance <= 8 })
          searched = probe.executed; routeToBot = probe.value
        } catch {}
        if (searched) enemyAttackRoutes.set(key, { at: now, value: routeToBot, observer, revision, reader })
        while (enemyAttackRoutes.size > 128) enemyAttackRoutes.delete(enemyAttackRoutes.keys().next().value)
      }
      result = evaluateCombatThreat({ target, state, routeToBot, sight, motion, provoked })
    }
    // At the body, with nothing solid between: a current threat whatever the route or the water says.
    if (result.intercept !== true && Number.isFinite(result.distance) && result.distance <= (provoked ? PROVOKED_DISTANCE : CONTACT_M) && ['ATTACK_ACCESS_UNKNOWN', 'PROJECTILE_SIGHT_BLOCKED', 'ENEMY_ATTACK_ROUTE_BLOCKED', 'RECOGNITION_EVIDENCE_UNKNOWN', 'NO_CURRENT_RECOGNITION'].includes(result.reason)) {
      let touching = false
      try { touching = bodySight(state.position, target, true) === true } catch {}
      if (touching) result = evaluateCombatThreat({ target, state, routeToBot, sight, motion, provoked, touching })
    }
    // A projectile sight line is dry. A sword can reach through water:
    // use the melee controller's actual aim point and full ray, including
    // its checks for unreceived cells and intervening solid blocks.
    if (!result.intercept && target?.entityType === 'minecraft:drowned' &&
        result.reason === 'PROJECTILE_SIGHT_BLOCKED' && result.distance > CONTACT_M) {
      const { bodyAim, assertMeleeSight } = require('./melee-combat')
      const aim = bodyAim(target), eye = state.position
      if (Math.hypot(aim.x-eye.x, aim.y-eye.y, aim.z-eye.z) <= 3) {
        try {
          assertMeleeSight(world, eye, aim)
          result = evaluateCombatThreat({ target, state, sight: true, motion, provoked })
        } catch { /* retain the blocked result */ }
      }
    }
    return result
  }
  function heed (ports = {}) { if (typeof ports.recentDamageAt === 'function') recentDamageAt = ports.recentDamageAt; if (typeof ports.provokedBy === 'function') provokedBy = ports.provokedBy }
  return { heed, evaluate: require('../common/work-spans').wrap('exposure.evaluate', evaluate), sight: sightEvidence, bodySight, withDecision, snapshot: () => combatSearchBudget.snapshot() }
}
module.exports = { createCombatExposure }
