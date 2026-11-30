'use strict'

const { evaluateThreats } = require('../combat/threats')
const finite = p => p && ['x', 'y', 'z'].every(axis => Number.isFinite(p[axis]) && Math.abs(p[axis]) <= 30000000)
const samePoint = (a, b) => finite(a) && finite(b) && ['x', 'y', 'z'].every(axis => a[axis] === b[axis])
const id = (value, signed = false) => {
  if (!['string', 'number', 'bigint'].includes(typeof value) || typeof value === 'number' && !Number.isSafeInteger(value)) return null
  const text = String(value)
  return (signed ? /^-?[1-9]\d*$/ : /^[1-9]\d*$/).test(text) ? text : null
}
function segmentDistance (point, from, to) {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z, length = dx * dx + dy * dy + dz * dz
  const t = length ? Math.max(0, Math.min(1, ((point.x - from.x) * dx + (point.y - from.y) * dy + (point.z - from.z) * dz) / length)) : 0
  return Math.hypot(from.x + t * dx - point.x, from.y + t * dy - point.y, from.z + t * dz - point.z)
}

// This is only the private chunk-move admission rule. Attack access and its
// profiles remain the existing combat evaluator; creeper blast margins remain
// the existing distance corridor even when a walk route or sight is blocked.
const STILL_CREEPER_RADIUS = 4.5, BATTLE_HEALTH = 12
const creeperRadius = entry => entry.standingStill === true ? Math.min(entry.dangerRadius, STILL_CREEPER_RADIUS) : entry.dangerRadius

function chunkTravelThreatsClear ({ state, previous, next, risk, attackExposure, waterExit = false, escapePaused = false, onReject = null } = {}) {
  const deny = reason => { try { onReject?.(reason) } catch {} return false }
  try {
    if (!finite(state?.position) || !finite(previous) || !finite(next) || !Array.isArray(state.entities) || state.entities.length > 1024 || typeof state.dimension !== 'string' || typeof attackExposure !== 'function' ||
      risk?.requiresObservation !== false || risk.entityListKnown !== true || risk.playerPositionKnown !== true || risk.truncated !== false ||
      !['threats', 'outsideDanger', 'suppressedByTerrain', 'unreachable', 'unclassified', 'unknownPositions'].every(key => Array.isArray(risk[key])) || risk.unknownPositions.length) {
      return deny(`precheck(obs=${risk?.requiresObservation},unk=${risk?.unknownPositions?.length ?? '?'},trunc=${risk?.truncated})`)
    }
    const segments = Math.ceil(Math.hypot(next.x - previous.x, next.y - previous.y, next.z - previous.z) / 0.25)
    if (segments + 1 > 32) return deny(`segments=${segments}`)
    const pins = new Map(), checkedEntries = []
    const resolve = (entry, prior = null) => {
      const runtimeId = id(entry?.runtimeId)
      if (!runtimeId || runtimeId === id(state.runtimeEntityId) || typeof entry.name !== 'string' || entry.positionKnown !== true || !finite(entry.position)) return null
      const matches = state.entities.filter(actor => id(actor?.runtimeId) === runtimeId)
      if (matches.length !== 1) return null
      const actor = matches[0], uniqueId = id(actor.uniqueId, true)
      if (!uniqueId || actor.entityType !== entry.name || actor.dimension !== state.dimension || actor.positionKnown !== true || actor.alive === false || actor.dead === true || actor.health === 0 ||
        !samePoint(actor.position, entry.position) || prior && (uniqueId !== prior.uniqueId || actor.entityType !== prior.entityType || actor.dimension !== prior.dimension || actor.hostile !== prior.hostile || !samePoint(actor.position, prior.position))) return null
      return { actor, uniqueId, entityType: actor.entityType, dimension: actor.dimension, hostile: actor.hostile, position: { ...actor.position } }
    }
    for (const entry of risk.unclassified) {
      if (['player', 'item', 'npc'].includes(entry.classification)) continue
      const actual = resolve(entry)
      if (!actual || actual.actor.hostile !== false) return deny(`unclassified:${entry.name}(h=${actual?.actor?.hostile},ok=${Boolean(actual)})`)
      pins.set(id(entry.runtimeId), actual); checkedEntries.push(entry)
    }
    const entries = []
    for (const group of ['threats', 'outsideDanger', 'suppressedByTerrain', 'unreachable']) for (const entry of risk[group]) {
      const actual = resolve(entry), runtimeId = id(entry?.runtimeId)
      if (!actual || pins.has(runtimeId) || !Number.isFinite(entry.dangerRadius) || entry.dangerRadius <= 0) return deny(`resolve:${group}:${entry.name}`)
      pins.set(runtimeId, actual); checkedEntries.push(entry)
      if (entry.name === 'minecraft:creeper') {
        // A creeper that has stood in one place for minutes (threats.js,
        // standingStill) only closes the cells where it could start its fuse;
        // inside its full circle the Bot may walk away (real Realm 2026-11-15:
        // every step 7.8 m from such a creeper was refused).
        // When climbing out of water onto land (waterExit), only block steps
        // that enter fuse/blast range without moving away from the creeper.
        if (waterExit === true) {
          const blast = actual.actor.primed === true || actual.actor.exploding === true || actual.actor.charged === true
            ? entry.dangerRadius : STILL_CREEPER_RADIUS
          const prevDist = Math.hypot(actual.position.x - previous.x, actual.position.y - previous.y, actual.position.z - previous.z)
          const nextDist = Math.hypot(actual.position.x - next.x, actual.position.y - next.y, actual.position.z - next.z)
          if (segmentDistance(actual.position, previous, next) < blast - 1e-4 && nextDist <= prevDist + 1e-4) return deny(`creeper(${prevDist.toFixed(1)}->${nextDist.toFixed(1)}<${blast})`)
        } else {
          const radius = creeperRadius(entry)
          // A step that never comes nearer the creeper than the Bot already is, and ends no nearer, leads away from it and
          // is allowed for a creeper three or more levels above or below and over 5 m off: refusing every step left the Bot standing beside a creeper in the cave six
          // below for fifteen minutes (live 2026-11-26 23:18-23:33 JST, creeper 7.7 m off, 「Movement frame guard
          // rejected the proposed input [threat]」 on every waypoint). A primed or exploding creeper still refuses all.
          const prevDist = Math.hypot(actual.position.x - previous.x, actual.position.y - previous.y, actual.position.z - previous.z)
          const nextDist = Math.hypot(actual.position.x - next.x, actual.position.y - next.y, actual.position.z - next.z)
          const levels = Math.abs(actual.position.y - previous.y)
          const away = group === 'threats' && levels >= 3 && prevDist > 5 && actual.actor.primed !== true && actual.actor.exploding !== true && nextDist >= prevDist - 1e-4 && segmentDistance(actual.position, previous, next) >= prevDist - 0.05
          if (!away && (group === 'threats' || entry.dangerous === true || segmentDistance(actual.position, previous, next) < radius - 1e-4)) return deny(`creeper:${group}`)
        }
      } else if (waterExit !== true) entries.push({ entry, group })
    }
    const positions = [state.position]
    for (let step = 0; step <= segments; step++) {
      const t = segments ? step / segments : 0
      positions.push({ x: previous.x + (next.x - previous.x) * t, y: previous.y + (next.y - previous.y) * t, z: previous.z + (next.z - previous.z) * t })
    }
    for (const position of positions) for (const { entry, group } of entries) {
      const before = resolve(entry, pins.get(id(entry.runtimeId)))
      if (!before) return false
      const verdict = attackExposure(before.actor, { ...state, position: { ...position } })
      if (verdict?.then) { void Promise.resolve(verdict).catch(() => {}); return false }
      if (typeof verdict?.unknown !== 'boolean' || !resolve(entry, pins.get(id(entry.runtimeId)))) return false
      // An armed and armoured Bot (safety/threat-policy.js `battleReady`) with its health up does not wait for a zombie
      // or a skeleton to go away: it walks, and the combat that has the first say takes the enemy when it comes. With
      // three of them under an overhang 5-9 m off, none to be reached, every step was refused and the Bot in full iron
      // stood for three and a half minutes under 「現在の敵を避けて歩ける状態になるまで待ちます」 (live 2026-12-01
      // 01:49-01:52 JST; the owner's rule: enemies are killed fast, not waited out). Creepers keep their own rule above.
      if (state.battleReady === true && Number(state.health) >= BATTLE_HEALTH && before.entityType !== 'minecraft:creeper') continue
      if (verdict.intercept !== false) {
        // When idle escape is paused after 3 no-route failures without taking damage (live 2026-11-25:
        // a zombie 2.8 blocks below on a cliff at 4.4 m trapped long-travel for 8+ min), allow non-creeper
        // steps that stay outside melee reach (> 3 m) and do not close in toward that hostile.
        if (escapePaused === true && verdict.unknown === false && before.entityType !== 'minecraft:creeper') {
          const prevDist = Math.hypot(before.position.x - previous.x, before.position.y - previous.y, before.position.z - previous.z)
          const nextDist = Math.hypot(before.position.x - next.x, before.position.y - next.y, before.position.z - next.z)
          if (prevDist > 3.0 && nextDist > 3.0 && nextDist >= prevDist - 0.15) continue
        }
        return false
      }
      // Far outside actors can have an intentionally unsearched attack route.
      // Only that case retains the existing complete outside-circle corridor.
      // Actors set aside by terrain or as unreachable get the same corridor
      // (live 2026-11-17 21:13-21:14 JST: zombies 31 m off and 20 blocks below,
      // beyond their 12 m recognition, refused every step of a base trip).
      if (verdict.unknown && !(group !== 'threats' && Number.isFinite(verdict.distance) && Number.isFinite(verdict.recognitionRadius) && verdict.recognitionRadius >= 0 &&
        verdict.distance > verdict.recognitionRadius && Math.hypot(position.x - before.position.x, position.y - before.position.y, position.z - before.position.z) >= entry.dangerRadius - 1e-4 &&
        segmentDistance(before.position, previous, next) >= entry.dangerRadius - 1e-4)) return false
    }
    if (checkedEntries.some(entry => !resolve(entry, pins.get(id(entry.runtimeId))))) return false
    return true
  } catch { return false }
}

// Build the planner's circles from the same received actors and admission rule
// as the live frame guard. Known blocked attack access stays traversable;
// creepers and unsearched far actors keep their existing distance corridor.
function chunkTravelAvoidance ({ state, attackExposure, escapePaused = false } = {}) {
  const unknown = () => ({ ready: false, code: 'THREAT_OBSERVATION_UNKNOWN', reason: '敵の位置・状態の確認を待っています。' })
  try {
    if (state?.emptyHandedPrep === true) return { ready: true, avoidance: [] }
    if (state?.entityStats?.unknownPositions !== 0) return unknown()
    const risk = evaluateThreats(state, state.entities, { observationRadius: 32 }), unsearched = new Set(), bypassed = new Set()
    const clear = chunkTravelThreatsClear({ state, previous: state.position, next: state.position, risk, escapePaused,
      attackExposure: (actor, projected) => {
        const result = attackExposure(actor, projected)
        if (result?.unknown === true) unsearched.add(String(actor.runtimeId))
        else if (escapePaused === true && result?.intercept === true) bypassed.add(String(actor.runtimeId))
        return result
      } })
    if (!clear) return risk.requiresObservation ? unknown() : { ready: false, code: 'NEARBY_THREAT', reason: '現在の敵を避けて歩ける状態になるまで待ちます。' }
    const avoidance = []
    for (const group of ['threats', 'outsideDanger', 'suppressedByTerrain', 'unreachable']) for (const entry of risk[group]) {
      if (entry.name !== 'minecraft:creeper' && !unsearched.has(entry.runtimeId) && !bypassed.has(entry.runtimeId)) continue
      let minDistance = entry.name === 'minecraft:creeper' ? creeperRadius(entry) : entry.dangerRadius
      if (bypassed.has(entry.runtimeId) && entry.name !== 'minecraft:creeper') {
        const dist = Math.hypot(entry.position.x - state.position.x, entry.position.y - state.position.y, entry.position.z - state.position.z)
        minDistance = Math.min(minDistance, Math.max(2.0, dist - 0.5))
      }
      avoidance.push({ id: entry.runtimeId, position: { ...entry.position }, minDistance, padding: 0.15 })
    }
    return avoidance.length > 64 ? unknown() : { ready: true, avoidance }
  } catch { return unknown() }
}

module.exports = { chunkTravelThreatsClear, chunkTravelAvoidance }
