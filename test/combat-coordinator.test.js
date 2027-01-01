'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setImmediate: turn } = require('node:timers/promises')
const { createCombatCoordinator } = require(process.env.COMBAT_COORDINATOR_TEST_SOURCE ?? '../src/combat/combat-coordinator')
const { createQuarryCombatBridge } = require('../src/quarry/quarry-combat-bridge')

function deferred () { let resolve; let reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
function fixture ({ bow = false, targetX = 2.2, meleePreviewCode = null, acquireHook = null, resumeHook = null, approachHook = null, meleeHook = null, rangedHook = null, sleepHook = null, drainHook = null, ...options } = {}) {
  let time = 1000; let enabled = true; let resourceMoving = true; let cleanup = false; let staleCleanupResult = false; let meleeReady = true; let rangedReady = true; let activeMelee = null; let activeRanged = null; let coordinator
  const events = []; const acquisitions = []; const resumes = []; const approaches = []; const meleeCalls = []; const rangedCalls = []; const cancels = []; const drains = []; const previewCalls = []; const surveyCalls = []
  const state = { phase: 'spawned', profile: 'bot', realm: { id: '21225335' }, connectionId: 'scope-A', startedAt: 'start-A', runtimeEntityId: '1', dimension: 'overworld', health: 20, position: { x: 0.5, y: 66.62, z: 0.5 }, lifecycle: { deathId: 0, phase: 'alive' }, inventory: { known: true, items: bow ? [{ name: 'minecraft:bow', count: 1, slot: 0 }, { name: 'minecraft:arrow', count: 8, slot: 10, metadata: 0 }] : [] }, safetyWanted: true, autoWanted: true }
  const target = { runtimeId: '70', uniqueId: '-700', kind: 'mob', entityType: 'minecraft:zombie', hostile: true, alive: true, positionKnown: true, dimension: 'overworld', position: { x: targetX, y: 65, z: 0.5 } }
  const actors = [target]; const removed = []
  const terminal = (actor = target) => ({ phase: 'completed', code: 'TARGET_DEAD', targetRuntimeId: actor.runtimeId, targetUniqueId: actor.uniqueId, targetDead: true, serverConfirmed: true, confirmedBy: 'fixture_server_death' })
  const stopped = code => ({ code, targetRuntimeId: target.runtimeId, targetUniqueId: target.uniqueId, targetDead: false, serverConfirmed: false })
  const context = () => ({ coordinator, state, target, actors, removed, events, terminal, stopped, setCleanup: value => { cleanup = value }, setEnabled: value => { enabled = value }, advance: ms => { time += ms }, setMeleeReady: value => { meleeReady = value }, setRangedReady: value => { rangedReady = value } })
  function controller (name) {
    return {
      preview: (runtimeId, options) => { events.push(`preview_${name}`); previewCalls.push({ name, runtimeId, options }); return { ready: !resourceMoving && (name === 'melee' ? meleeReady : rangedReady), code: resourceMoving ? 'BUSY' : name === 'melee' && meleePreviewCode ? meleePreviewCode(target) : 'LOS_BLOCKED' } },
      survey: runtimeId => { surveyCalls.push({ name, runtimeId }); return { ready: !cleanup && (name === 'melee' ? meleeReady : rangedReady), code: cleanup ? 'CLEANUP_PENDING' : 'LOS_BLOCKED' } },
      engage: (runtimeId, args) => {
        events.push(`engage_${name}`); (name === 'melee' ? meleeCalls : rangedCalls).push({ runtimeId, args })
        const hook = name === 'melee' ? meleeHook : rangedHook
        const value = hook ? hook({ ...context(), args, runtimeId, calls: name === 'melee' ? meleeCalls : rangedCalls }) : terminal(actors.find(a => a.runtimeId === runtimeId))
        if (value === 'pending') { const d = deferred(); if (name === 'melee') activeMelee = d; else activeRanged = d; return d.promise }
        return Promise.resolve(value)
      },
      cancel: (reason, code) => { events.push(`cancel_${name}`); cancels.push({ name, reason, code }); if (name === 'ranged' && ['MELEE_PRIORITY', 'NEAR_HOSTILE_PRIORITY'].includes(code)) cleanup = true; const d = name === 'melee' ? activeMelee : activeRanged; d?.resolve(stopped(code ?? 'CANCELLED')) },
      drain: async () => { drains.push(name); events.push(`drain_${name}`); await drainHook?.({ name, drains, ...context() }) },
      snapshot: () => ({ cleanupUnconfirmed: name === 'ranged' && cleanup, lastResult: { cleanupUnconfirmed: staleCleanupResult } })
    }
  }
  const melee = controller('melee'), ranged = controller('ranged')
  coordinator = createCombatCoordinator({ getState: () => state, entities: { snapshot: () => structuredClone(actors), snapshotRemoved: () => structuredClone(removed) }, melee, ranged,
    acquire: async args => { acquisitions.push(args); events.push('acquire'); resourceMoving = false; return acquireHook ? acquireHook({ ...context(), args }) : { acquired: true, token: 'root-token' } },
    resume: async args => { resumes.push(args); events.push('resume'); return resumeHook?.({ ...context(), args, resumes }) },
    approach: approachHook ? async (actor, args) => { approaches.push({ actor, args }); events.push('approach'); return approachHook({ ...context(), actor, args }) } : null,
    canAct: () => enabled, now: () => time, sleep: async ms => { time += ms; sleepHook?.(context()); await turn() }, ...options })
  return { ...context(), coordinator, state, target, actors, removed, events, acquisitions, resumes, approaches, meleeCalls, rangedCalls, cancels, drains, previewCalls, surveyCalls, setCleanup: value => { cleanup = value }, setStaleCleanupResult: value => { staleCleanupResult = value }, setEnabled: value => { enabled = value }, setMeleeReady: value => { meleeReady = value }, advance: ms => { time += ms }, resourceMoving: () => resourceMoving }
}

test('combat exceptions are errors with target context, while a normal terminal result is informational', async () => {
  const { formatLogLine, parseLogLine } = require('../src/common/log-format')
  const rows = []
  const log = (message, options) => rows.push(parseLogLine(formatLogLine(message, options)))
  const error = Object.assign(new Error('controller detail ' + 'x'.repeat(250)), { code: 'ECONTROLLER' })
  const failed = fixture({ log, meleeHook: () => { throw error } })
  assert.equal((await failed.coordinator.tick()).code, 'CONTROLLER_ERROR')
  const slice = rows.find(row => row.message.startsWith('戦闘スライス:'))
  assert.deepEqual([slice.level, slice.category], ['ERROR', 'combat'])
  const details = JSON.parse(slice.message.split(' context=')[1])
  assert.equal(details.runtimeId, '70')
  assert.equal(details.error.code, 'ECONTROLLER')
  assert.equal(details.error.message, error.message)
  assert.equal(rows.find(row => row.message.startsWith('戦闘終了:')).level, 'ERROR')
  rows.length = 0
  const normal = fixture({ log })
  assert.equal((await normal.coordinator.tick()).code, 'TARGET_DEAD')
  assert.equal(rows.find(row => row.message.startsWith('戦闘終了:')).level, 'INFO')
  assert.equal(rows.find(row => row.message.startsWith('戦闘スライス:')).level, 'DEBUG')
})

test('combat cleanup failures retain their errors and log once per failure code while a claim retries', async () => {
  const { formatLogLine, parseLogLine } = require('../src/common/log-format')
  const rows = []
  let failDrain = true, failRelease = true
  const drainError = Object.assign(new Error('drain detail ' + 'x'.repeat(250)), { code: 'EDRAIN' })
  const releaseError = Object.assign(new Error('release detail ' + 'y'.repeat(250)), { code: 'ERELEASE' })
  const f = fixture({
    log: (message, options) => rows.push(parseLogLine(formatLogLine(message, options))),
    drainHook: ({ drains }) => { if (failDrain && drains.length > 1) throw drainError },
    resumeHook: () => { if (failRelease) throw releaseError }
  })
  const failures = () => rows.filter(row => row.message.startsWith('戦闘後処理に失敗:'))
  const first = await f.coordinator.tick()
  assert.equal(first.code, 'CONTROLLER_DRAIN_FAILED')
  assert.equal(first.pendingOutcome, 'TARGET_DEAD')
  assert.equal(f.resumes.length, 0)
  f.advance(1600)
  assert.equal((await f.coordinator.tick()).code, 'CONTROLLER_DRAIN_FAILED')
  assert.equal(failures().length, 1)
  failDrain = false
  f.advance(1600)
  assert.equal((await f.coordinator.tick()).code, 'LEASE_RELEASE_FAILED')
  f.advance(1600)
  assert.equal((await f.coordinator.tick()).code, 'LEASE_RELEASE_FAILED')
  assert.equal(failures().length, 2, 'each cleanup failure is recorded once, including a later different code')
  for (const [index, error] of [drainError, releaseError].entries()) {
    const row = failures()[index]
    assert.deepEqual([row.level, row.category], ['ERROR', 'combat'])
    const details = JSON.parse(row.message.split(' context=')[1])
    assert.equal(details.claimId, first.claimId)
    assert.equal(details.runtimeId, '70')
    assert.equal(details.scope.connectionId, 'scope-A')
    assert.equal(details.error.code, error.code)
    assert.equal(details.error.message, error.message)
    assert.match(details.error.stack, new RegExp(error.code === 'EDRAIN' ? 'drain detail' : 'release detail'))
  }
  assert.equal(rows.filter(row => row.message.startsWith('戦闘終了:')).length, 1)
  assert.equal(rows.find(row => row.message.startsWith('戦闘終了:')).level, 'INFO')
  failRelease = false
  f.advance(1600)
  assert.equal((await f.coordinator.tick()).code, 'TARGET_DEAD')
  assert.equal(f.coordinator.snapshot().busy, false)
  assert.equal(failures().length, 2)
})

test('expected controller cleanup pending does not create a cleanup error event', async () => {
  const rows = []
  const f = fixture({ bow: true, targetX: 8, log: (message, options) => rows.push({ message, ...options }), rangedHook: ({ setCleanup, terminal }) => { setCleanup(true); return terminal() } })
  assert.equal((await f.coordinator.tick()).code, 'RANGED_CLEANUP_PENDING')
  assert.equal(f.coordinator.snapshot().blocked, true)
  assert.equal(rows.some(row => row.level === 'ERROR'), false)
  assert.equal(rows.some(row => row.message.startsWith('戦闘後処理に失敗:')), false)
  f.setCleanup(false)
  assert.equal((await f.coordinator.tick()).code, 'TARGET_DEAD')
})

test('automatic melee previews disable the unused critical-hop prediction before ordinary attacks', async () => {
  const f = fixture(); await f.coordinator.tick()
  assert.ok(f.previewCalls.some(call => call.name === 'melee'))
  assert.ok(f.previewCalls.filter(call => call.name === 'melee').every(call => call.options?.critical === false))
  assert.equal(f.meleeCalls[0].args.critical, false)
})

test('one selection surveys each bow target once and resamples on the next tick', async () => {
  const f = fixture({ bow: true, targetX: 12, approachHook: () => ({ ready: false, reason: 'blocked' }) })
  await f.coordinator.tick()
  assert.equal(f.rangedCalls.length, 1)
  assert.deepEqual(f.surveyCalls, [{ name: 'ranged', runtimeId: '70' }])
  f.advance(500); f.setRangedReady(false)
  await f.coordinator.tick()
  assert.equal(f.surveyCalls.length, 2)
  assert.equal(f.rangedCalls.length, 1, 'a prior ready survey must not survive into the next selection')
  assert.equal(f.approaches.length, 0, 'a newly blocked shot leaves resource work alone')
})

test('blocked creeper sight selection shares its survey and never chooses a closing approach', async () => {
  const f = fixture({ bow: true, targetX: 14, approachHook: () => ({ ready: false, reason: 'blocked' }) })
  f.target.entityType = 'minecraft:creeper'; f.setRangedReady(false)
  await f.coordinator.tick()
  assert.deepEqual(f.surveyCalls, [{ name: 'ranged', runtimeId: '70' }])
  assert.equal(f.approaches.length, 0)
  assert.equal(f.acquisitions.length, 0)
})

test('distance and retry holds skip expensive selection callbacks without losing another eligible target', async () => {
  const routes = [], work = []
  const f = fixture({ bow: true, targetX: 12, rangedHook: ({ stopped }) => stopped('NO_READY_ACTION'), canEngage: actor => { routes.push(actor.runtimeId); return true }, workGuard: { canSelectTarget: actor => { work.push(actor.runtimeId); return true }, canContinue: () => true } })
  f.actors.push({ ...f.target, runtimeId: '71', uniqueId: '-701', position: { x: 80, y: 65, z: 0.5 } })
  await f.coordinator.tick()
  assert.ok(routes.length > 0); assert.ok(routes.every(id => id === '70')); assert.deepEqual(work, ['70']); assert.equal(f.surveyCalls.length, 1)
  const checked = routes.length
  assert.equal((await f.coordinator.tick()).code, 'NO_CANDIDATE')
  assert.equal(routes.length, checked); assert.deepEqual(work, ['70']); assert.equal(f.surveyCalls.length, 1)
  f.actors.push({ ...f.target, runtimeId: '72', uniqueId: '-702', position: { x: 2.2, y: 65, z: 0.5 } })
  await f.coordinator.tick()
  assert.equal(f.meleeCalls[0].runtimeId, '72')
  assert.equal(f.surveyCalls.length, 1)
})

test('stale sight observations retry with fresh decisions within a bounded grace (moving bow targets) and never fall through to an old closing approach', async () => {
  for (const type of ['minecraft:zombie', 'minecraft:creeper']) {
    const f = fixture({ bow: true, targetX: 14, rangedHook: ({ stopped }) => stopped('SIGHT_STALE') })
    f.target.entityType = type
    const result = await f.coordinator.tick()
    // Frozen fixture clock: the 0.9s grace never expires, so the 8-retry cap ends the claim.
    assert.equal(result.code, 'SIGHT_STALE'); assert.equal(f.rangedCalls.length, 9)
    assert.equal(f.approaches.length, 0)
    assert.equal(f.resumes.length, 1); assert.equal(f.coordinator.snapshot().busy, false)
    assert.equal((await f.coordinator.tick()).code, 'NO_CANDIDATE')
    f.advance(450); await f.coordinator.tick()
    assert.equal(f.rangedCalls.length, 18, 'another claim gets its own bounded retries after the ordinary backoff')
  }
})

test('selects a near hostile before preview, preempts resource movement through acquire, then re-previews', async () => {
  const f = fixture(); const result = await f.coordinator.tick()
  assert.equal(result.targetDead, true); assert.equal(f.acquisitions.length, 1); assert.equal(f.resumes.length, 1); assert.ok(f.events.indexOf('preview_melee') > f.events.indexOf('acquire')); assert.equal(f.meleeCalls.length, 1); assert.equal(f.rangedCalls.length, 0); assert.equal(f.coordinator.snapshot().busy, false)
  assert.equal(f.resumes[0].token, 'root-token'); assert.equal(f.state.safetyWanted, true); assert.equal(f.state.autoWanted, true)
})
test('near melee has priority over a far bow target, even when bow and arrows are owned', async () => {
  const f = fixture({ bow: true }); f.actors.unshift({ ...f.target, runtimeId: '71', uniqueId: '-701', position: { x: 8, y: 65, z: 0.5 } })
  await f.coordinator.tick(); assert.equal(f.meleeCalls[0].runtimeId, '70'); assert.equal(f.rangedCalls.length, 0)
})
test('far targets without real owned bow/arrows do not acquire or disturb resource work', async () => {
  for (const modify of [s => {}, s => { s.inventory.items = [{ name: 'minecraft:bow', count: 1 }] }, s => { s.inventory.items = [{ name: 'minecraft:arrow', count: 8, metadata: 0 }] }, s => { s.inventory.items = [{ name: 'minecraft:bow', count: 1 }, { name: 'minecraft:spectral_arrow', count: 8 }] }, s => { s.inventory.known = false }]) {
    const f = fixture({ targetX: 8 }); modify(f.state); const r = await f.coordinator.tick(); assert.equal(r.code, 'NO_CANDIDATE'); assert.equal(f.acquisitions.length, 0); assert.equal(f.resourceMoving(), true); assert.equal(f.events.some(e => e.startsWith('preview_')), false)
  }
  const valid = fixture({ targetX: 8, bow: true }); await valid.coordinator.tick(); assert.equal(valid.rangedCalls.length, 1); assert.equal(valid.meleeCalls.length, 0)
})
test('Bedrock tipped-only arrow inventory admits far ranged combat without Java spectral assumptions', async () => {
  const f = fixture({ targetX: 8, bow: true }); f.state.inventory.items.find(i => i.name === 'minecraft:arrow').metadata = 23
  await f.coordinator.tick(); assert.equal(f.rangedCalls.length, 1); assert.equal(f.acquisitions.length, 1)
})
test('automatic mode must be explicitly enabled and players/passives/unknown UIDs are not candidates', async () => {
  const disabled = fixture(); disabled.setEnabled(false); assert.equal((await disabled.coordinator.tick()).code, 'NO_CANDIDATE'); assert.equal(disabled.acquisitions.length, 0)
  for (const change of [{ kind: 'player', entityType: 'minecraft:player' }, { hostile: false, entityType: 'minecraft:cow' }, { uniqueId: null }, { alive: false }, { positionKnown: false }, { dimension: 'nether' }]) { const f = fixture(); Object.assign(f.target, change); await f.coordinator.tick(); assert.equal(f.acquisitions.length, 0) }
})
test('tick coalesces while acquisition is pending, and manual cancellation drains before one release', async () => {
  const admission = deferred(); const f = fixture({ acquireHook: () => admission.promise })
  const first = f.coordinator.tick(); const second = f.coordinator.tick(); assert.equal(first, second); assert.equal(f.coordinator.snapshot().busy, true)
  await turn(); f.setEnabled(false); f.coordinator.cancel('manual stop'); admission.resolve({ acquired: true, token: 'cancelled-admission-token' }); await f.coordinator.drain()
  assert.equal(f.acquisitions.length, 1); assert.equal(f.resumes.length, 1); assert.equal(f.resumes[0].canActNow, false); assert.equal(f.meleeCalls.length, 0); assert.equal(f.coordinator.snapshot().busy, false)
  assert.equal(f.resumes[0].token, 'cancelled-admission-token')
})
test('bound target stays within one lease across melee out-of-reach and bow switching', async () => {
  const f = fixture({ bow: true, meleeHook: ({ target, stopped }) => { target.position.x = 8; return stopped('OUT_OF_REACH') } })
  const r = await f.coordinator.tick(); assert.equal(r.targetDead, true); assert.equal(f.acquisitions.length, 1); assert.equal(f.resumes.length, 1); assert.equal(f.meleeCalls.length, 1); assert.equal(f.rangedCalls.length, 1); assert.equal(f.resumes[0].target.uniqueId, '-700')
})
test('a ranged target entering melee reach cancels safely and holds the same lease through cleanup', async () => {
  let moved = false
  const f = fixture({ bow: true, targetX: 8, rangedHook: () => 'pending', sleepHook: ({ events, target }) => { if (!moved && events.includes('engage_ranged')) { moved = true; target.position.x = 2.2 } } })
  const blocked = await f.coordinator.tick(); assert.equal(blocked.code, 'RANGED_CLEANUP_PENDING'); assert.equal(f.coordinator.snapshot().busy, true); assert.equal(f.coordinator.snapshot().blocked, true); assert.equal(f.acquisitions.length, 1); assert.equal(f.resumes.length, 0); assert.equal(f.meleeCalls.length, 0)
  await f.coordinator.tick(); assert.equal(f.acquisitions.length, 1); assert.equal(f.resumes.length, 0)
  f.setCleanup(false); f.setStaleCleanupResult(true); const result = await f.coordinator.tick(); assert.equal(result.targetDead, true); assert.equal(f.meleeCalls.length, 1); assert.equal(f.acquisitions.length, 1); assert.equal(f.resumes.length, 1); assert.equal(f.coordinator.snapshot().busy, false)
})
test('target death still cannot hand resources back while actual bow cleanup remains unconfirmed', async () => {
  const f = fixture({ bow: true, targetX: 8, rangedHook: ({ setCleanup, terminal }) => { setCleanup(true); return terminal() } })
  const blocked = await f.coordinator.tick(); assert.equal(blocked.targetDead, true); assert.equal(blocked.blocked, true); assert.equal(f.resumes.length, 0); await f.coordinator.drain(); assert.equal(f.coordinator.snapshot().claim.targetUniqueId, '-700')
  f.setCleanup(false); const done = await f.coordinator.tick(); assert.equal(done.targetDead, true); assert.equal(f.resumes.length, 1)
})
test('another near hostile preempts a far bow fight without rebinding the old target lease', async () => {
  let entered = false
  const f = fixture({ bow: true, targetX: 8, rangedHook: () => 'pending', sleepHook: ({ events, actors, target }) => { if (!entered && events.includes('engage_ranged')) { entered = true; actors.push({ ...target, runtimeId: '71', uniqueId: '-701', position: { x: 2.2, y: 65, z: 0.5 } }) } } })
  const pending = await f.coordinator.tick(); assert.equal(pending.blocked, true); assert.equal(f.coordinator.snapshot().claim.targetUniqueId, '-700'); assert.equal(f.meleeCalls.length, 0)
  f.setCleanup(false); const ended = await f.coordinator.tick(); assert.equal(ended.code, 'NEAR_HOSTILE_PRIORITY'); assert.equal(ended.targetDead, false)
  await f.coordinator.tick(); assert.equal(f.meleeCalls[0].runtimeId, '71'); assert.equal(f.acquisitions.length, 2); assert.equal(f.acquisitions[0].target.uniqueId, '-700'); assert.equal(f.acquisitions[1].target.uniqueId, '-701')
})
test('confirmed life reset may release an old cleanup-held lease; unknown scope changes do not pretend equipment proof', async () => {
  const f = fixture({ bow: true, targetX: 8, rangedHook: ({ setCleanup, terminal }) => { setCleanup(true); return terminal() } })
  await f.coordinator.tick(); f.state.lifecycle = { deathId: 1, phase: 'alive', lastResult: { deathId: 1, serverConfirmed: true } }; f.state.health = 20
  await f.coordinator.tick(); assert.equal(f.resumes.length, 1); assert.equal(f.coordinator.snapshot().busy, false)
})
test('pre-existing unconfirmed bow cleanup blocks another fight before any acquisition', async () => {
  const f = fixture(); f.setCleanup(true); const r = await f.coordinator.tick(); assert.equal(r.blocked, true); assert.equal(f.acquisitions.length, 0); assert.equal(f.meleeCalls.length, 0)
})
test('server death and removal are separate outcomes; mismatched UID terminal claims are rejected', async () => {
  const removed = fixture({ meleeHook: ({ target }) => ({ code: 'TARGET_REMOVED', targetRemoved: true, targetDead: false, serverConfirmed: false, targetRuntimeId: target.runtimeId, targetUniqueId: target.uniqueId }) }); const a = await removed.coordinator.tick(); assert.equal(a.targetRemoved, true); assert.equal(a.targetDead, false); assert.equal(a.serverConfirmed, false)
  const wrong = fixture({ meleeHook: ({ terminal }) => ({ ...terminal(), targetUniqueId: '-999' }) }); const b = await wrong.coordinator.tick(); assert.equal(b.code, 'UNCONFIRMED_CONTROLLER_TERMINAL'); assert.equal(b.targetDead, false)
  const death = fixture(); const c = await death.coordinator.tick(); assert.equal(c.serverConfirmed, true); assert.equal(c.targetDead, true); assert.equal(c.botCausedDeath, null)
})
test('actual actor death/removal cache interrupts an active controller without inventing attribution', async () => {
  for (const mode of ['death', 'removed']) {
    let changed = false
    const f = fixture({ meleeHook: () => 'pending', sleepHook: ({ events, target, actors, removed }) => { if (!changed && events.includes('engage_melee')) { changed = true; if (mode === 'death') { target.alive = false; target.lastEvent = { event: 'death_animation' } } else { removed.push(structuredClone(target)); actors.splice(0) } } } })
    const r = await f.coordinator.tick(); assert.equal(r.code, mode === 'death' ? 'TARGET_DEAD' : 'TARGET_REMOVED'); assert.equal(r.targetDead, mode === 'death'); assert.equal(f.cancels.length, 1); assert.ok(f.drains.includes('melee')); assert.equal(f.resumes.length, 1)
  }
})
test('unique ID, lifecycle and connection changes cancel and drain the bound action', async () => {
  for (const mode of ['uid', 'life', 'connection']) {
    let changed = false
    const f = fixture({ meleeHook: () => 'pending', sleepHook: ({ events, state, target }) => { if (!changed && events.includes('engage_melee')) { changed = true; if (mode === 'uid') target.uniqueId = '-999'; else if (mode === 'life') state.lifecycle.deathId++; else state.connectionId = 'scope-B' } } })
    const r = await f.coordinator.tick(); assert.equal(r.targetDead, false); assert.equal(r.code, mode === 'uid' ? 'TARGET_CHANGED' : 'SESSION_CHANGED'); assert.equal(f.cancels.length, 1); assert.equal(f.resumes.length, 1)
  }
})
test('self damage alone keeps the claim and does not cancel a living fight', async () => {
  const f = fixture({ meleeHook: ({ state, terminal }) => { state.health = 1; return terminal() } }); const r = await f.coordinator.tick(); assert.equal(r.targetDead, true); assert.equal(f.cancels.length, 0); assert.equal(f.state.health, 1)
})
test('optional approach keeps UID/scope and requests a known bounded stance before re-preview', async () => {
  let calls = 0
  const f = fixture({ meleeHook: ({ target, stopped, terminal }) => { if (++calls === 1) { target.position.x = 3.6; return stopped('OUT_OF_REACH') }; return terminal() }, approachHook: ({ state, args }) => { assert.equal(args.maxStepDistance, 6); assert.deepEqual(args.desiredDistance, { min: 1.8, max: 2.2 }); assert.equal(args.primaryHostileUniqueId, '-700'); state.position.x = 1.6; return { ready: true, phase: 'completed' } } })
  const result = await f.coordinator.tick(); assert.equal(result.targetDead, true); assert.equal(f.approaches.length, 1); assert.equal(f.acquisitions.length, 1); assert.equal(f.resumes.length, 1)
})
test('no safe preview or approach releases with bounded backoff instead of a busy-cancel loop', async () => {
  const f = fixture({ approachHook: () => ({ ready: false, reason: 'unknown body/world' }) }); f.setMeleeReady(false)
  const first = await f.coordinator.tick(); assert.equal(first.code, 'APPROACH_NOT_READY'); assert.equal(f.acquisitions.length, 1); assert.equal(f.resumes.length, 1)
  await f.coordinator.tick(); assert.equal(f.acquisitions.length, 1); f.advance(1600); await f.coordinator.tick(); assert.equal(f.acquisitions.length, 1, 'no-route backoff is 2s'); f.advance(500); await f.coordinator.tick(); assert.equal(f.acquisitions.length, 2); assert.equal(f.resumes.length, 2)
})
test('a nominally ready approach without movement or ready attack stops as no progress', async () => {
  const f = fixture({ approachHook: () => ({ ready: true }) }); f.setMeleeReady(false); const r = await f.coordinator.tick(); assert.equal(r.code, 'NO_PROGRESS'); assert.equal(f.approaches.length, 1); assert.equal(f.resumes.length, 1)
})
test('claim-origin chase and 120-second ceiling cancel active operations honestly', async () => {
  for (const mode of ['chase', 'duration']) {
    let moved = false
    const f = fixture({ durationMs: 1000, meleeHook: () => 'pending', sleepHook: ({ events, state, target }) => { if (mode === 'chase' && !moved && events.includes('engage_melee')) { moved = true; state.position.x = 45; target.position.x = 46 } } })
    const r = await f.coordinator.tick(); assert.equal(r.code, mode === 'chase' ? 'CHASE_LIMIT' : 'DURATION_LIMIT'); assert.equal(r.serverConfirmed, false); assert.equal(f.cancels.length, 1); assert.equal(f.resumes.length, 1)
  }
})
test('failed Root release retains the protective lease and retries only after backoff', async () => {
  const f = fixture({ resumeHook: ({ resumes }) => { if (resumes.length === 1) throw new Error('fixture release failure') } })
  const first = await f.coordinator.tick(); assert.equal(first.code, 'LEASE_RELEASE_FAILED'); assert.equal(f.coordinator.snapshot().busy, true)
  await f.coordinator.tick(); assert.equal(f.resumes.length, 1); f.advance(1600); const done = await f.coordinator.tick(); assert.equal(done.targetDead, true); assert.equal(f.resumes.length, 2); assert.equal(f.coordinator.snapshot().busy, false)
})
test('explicit acquisition denial never resumes or drains another owner', async () => {
  const f = fixture({ acquireHook: () => false }); const r = await f.coordinator.tick(); assert.equal(r.code, 'ACQUIRE_DENIED'); assert.equal(f.resumes.length, 0); assert.equal(f.drains.length, 0); assert.equal(f.meleeCalls.length, 0)
})
test('controller drain rejection retains ownership and is retried with backoff before resume', async () => {
  let rejectDrain = true
  const f = fixture({ drainHook: () => { if (rejectDrain) throw new Error('fixture controller still owns input') } })
  const r = await f.coordinator.tick(); assert.equal(r.code, 'CONTROLLER_DRAIN_FAILED'); assert.equal(f.resumes.length, 0); assert.equal(f.coordinator.snapshot().busy, true)
  const count = f.drains.length; await f.coordinator.tick(); assert.equal(f.drains.length, count); rejectDrain = false; f.advance(1600); await f.coordinator.tick(); assert.equal(f.resumes.length, 1); assert.equal(f.coordinator.snapshot().busy, false)
})
test('two no-progress controller returns release safely rather than spin under a permanent claim', async () => {
  const f = fixture({ meleeHook: ({ stopped }) => ({ ...stopped('HIT_LIMIT'), hitsRequested: 0 }) })
  const r = await f.coordinator.tick(); assert.equal(r.code, 'NO_PROGRESS'); assert.equal(f.meleeCalls.length, 2); assert.equal(f.resumes.length, 1); assert.equal(f.coordinator.snapshot().busy, false)
})
test('combat mode requires a current threat verdict for every target within the 32-block engage radius', async () => {
  const blocked = fixture({ bow: true, targetX: 8, canEngage: () => false }); const r = await blocked.coordinator.tick()
  assert.equal(r.code, 'NO_CANDIDATE'); assert.equal(blocked.acquisitions.length, 0); assert.equal(blocked.resourceMoving(), true)
  const near = fixture({ canEngage: () => false }); assert.equal((await near.coordinator.tick()).code, 'NO_CANDIDATE')
  assert.equal(near.acquisitions.length, 0)
  const routed = fixture({ bow: true, targetX: 8, canEngage: () => true }); await routed.coordinator.tick(); assert.equal(routed.acquisitions.length, 1)
  const far = fixture({ bow: true, targetX: 8, canEngage: () => true, engageRadius: 4 }); assert.equal((await far.coordinator.tick()).code, 'NO_CANDIDATE')
})
test('per-enemy profiles gate selection: warden is never claimed, low HP keeps only an in-reach counterattack until health recovers', async () => {
  const warden = fixture(); warden.target.entityType = 'minecraft:warden'; assert.equal((await warden.coordinator.tick()).code, 'NO_CANDIDATE'); assert.equal(warden.acquisitions.length, 0)
  const far = fixture({ bow: true, targetX: 8 }); far.state.health = 6; assert.equal((await far.coordinator.tick()).code, 'NO_CANDIDATE'); assert.equal(far.acquisitions.length, 0)
  far.state.health = 10; assert.equal((await far.coordinator.tick()).code, 'NO_CANDIDATE', 'hysteresis: 50% is not yet the 60% resume threshold')
  const near = fixture(); near.state.health = 6; assert.equal((await near.coordinator.tick()).targetDead, true, 'an in-reach counterattack continues at low health')
})
test('a creeper between melee reach and the 8-block shot distance is not claimed even with a bow', async () => {
  const f = fixture({ bow: true, targetX: 6 }); f.target.entityType = 'minecraft:creeper'
  assert.equal((await f.coordinator.tick()).code, 'NO_CANDIDATE'); assert.equal(f.acquisitions.length, 0)
})
test('a bow draw cancelled by own movement is retried from the new spot instead of forcing an approach', async () => {
  const f = fixture({ bow: true, targetX: 8, approachHook: () => ({ ready: false, reason: 'must not approach' }), rangedHook: ({ calls, stopped, terminal }) => calls.length === 1 ? { ...stopped('SHOOTER_MOVED'), shotsRequested: 0 } : terminal() })
  const r = await f.coordinator.tick()
  assert.equal(r.targetDead, true, JSON.stringify(r)); assert.equal(f.rangedCalls.length, 2); assert.equal(f.approaches.length, 0)
})
test('melee_kite (risky trade only): one hit per slice, then a short retreat step before the next hit; no retreat hook keeps the old behaviour', async () => {
  const retreats = []
  const healthy = fixture({ retreat: async () => { retreats.push('healthy'); return { ready: true } } }); await healthy.coordinator.tick(); assert.equal(retreats.length, 0, 'full health and one hostile: press on, no kite'); assert.equal(healthy.meleeCalls[0].args.maxHits, undefined)
  const f = fixture({ retreat: async (actor, args) => { retreats.push({ actor, args }); return { ready: true } }, meleeHook: ({ calls, terminal, target }) => calls.length === 1 ? { code: 'HIT_LIMIT', hitsRequested: 1, targetRuntimeId: target.runtimeId, targetUniqueId: target.uniqueId, targetDead: false, serverConfirmed: false } : terminal() })
  f.actors.push({ ...structuredClone(f.target), runtimeId: '72', uniqueId: '-702', position: { x: 4, y: 65, z: 3 } }) // surrounded at healthy HP: the kite applies
  const r = await f.coordinator.tick()
  assert.equal(r.targetDead, true, JSON.stringify(r)); assert.equal(retreats.length, 1); assert.equal(retreats[0].actor.runtimeId, '70')
  assert.equal(f.meleeCalls[0].args.maxHits, 1)
  const plain = fixture(); await plain.coordinator.tick(); assert.equal(plain.meleeCalls[0].args.maxHits, undefined)
})
test('a creeper closing fast during ranged fire ends the claim with one bounded retreat step before it reaches the shot distance', async () => {
  const retreats = []
  const f = fixture({ bow: true, targetX: 14, rangedHook: () => 'pending', retreat: async (actor, args) => { retreats.push(args); return { ready: true } }, sleepHook: ({ target }) => { target.position.x -= 0.3 } })
  f.target.entityType = 'minecraft:creeper'
  const r = await f.coordinator.tick()
  assert.equal(r.code, 'CREEPER_CLOSING', JSON.stringify(r)); assert.ok(r.closingSpeed > 0)
  assert.equal(r.creeperRetreat, 'stepped'); assert.equal(retreats.length, 1); assert.deepEqual(retreats[0].radii, [9, 10, 8.5]); assert.equal(retreats[0].maxStep, 6)
  assert.ok(f.target.position.x > 8, 'stopped before the creeper reached the 8-block shot distance')
})
test('a pure creeper evade keeps its retreat permission between two steps across the quarry anchor', async () => {
  const bridge = createQuarryCombatBridge(); bridge.activate({ jobId: 'quarry', epoch: 1 })
  const steps = []
  const f = fixture({ bow: true, targetX: 2.8, workGuard: bridge, retreat: async () => {
    f.state.position.x += 2
    steps.push(f.state.position.x)
    return { ready: true }
  } })
  f.state.position.x = 8
  f.target.entityType = 'minecraft:creeper'
  bridge.interrupt(f.state, { anchor: { x: 0.5, y: 65, z: 0.5 } })
  assert.equal(bridge.canMoveTo({ x: 10, y: 65, z: 0.5 }).reason, 'BEYOND_ANCHOR_RADIUS')
  const result = await f.coordinator.tick()
  assert.equal(result.code, 'CREEPER_EVADED')
  assert.deepEqual(steps, [10, 12]); assert.equal(f.acquisitions.length, 1)
  assert.equal(f.meleeCalls.length + f.rangedCalls.length + f.approaches.length, 0)
})

test('ordinary approach, melee and ranged claims remain bound to the quarry anchor', async () => {
  for (const mode of ['approach', 'melee', 'ranged']) {
    const bridge = createQuarryCombatBridge(); bridge.activate({ jobId: 'quarry', epoch: 1 })
    const f = fixture({ bow: mode === 'ranged', targetX: { approach: 13.5, melee: 10, ranged: 19 }[mode], workGuard: bridge,
      canAcquireMeleeApproach: () => true, approachHook: () => assert.fail('ordinary approach outside the anchor'),
      acquireHook: ({ state, target }) => {
        state.position.x = 10
        if (mode === 'melee') target.position.x = 15
        return { acquired: true, token: 'root-token' }
      }
    })
    f.state.position.x = 8
    if (mode === 'ranged') f.target.entityType = 'minecraft:creeper'
    bridge.interrupt(f.state, { anchor: { x: 0.5, y: 65, z: 0.5 } })
    const result = await f.coordinator.tick()
    assert.equal(result.code, 'WORK_GUARD', mode); assert.equal(result.workGuardReason, 'ANCHOR_LIMIT', mode)
    assert.equal(f.meleeCalls.length + f.rangedCalls.length + f.approaches.length, 0, mode)
  }
})

test('a creeper inside the shot distance gets an evade claim: repeated retreat steps, no attack, ending once it is 9m away', async () => {
  const retreats = []
  const f = fixture({ bow: true, targetX: 6, retreat: async (actor, args) => { retreats.push(args); f.target.position.x += 2; return { ready: true } } })
  f.target.entityType = 'minecraft:creeper'
  const r = await f.coordinator.tick()
  assert.equal(r.code, 'CREEPER_EVADED', JSON.stringify(r)); assert.ok(retreats.length >= 1 && retreats.length <= 4)
  assert.equal(f.meleeCalls.length, 0); assert.equal(f.rangedCalls.length, 0); assert.ok(retreats.every(a => a.maxStep === 6))
})
test('low HP under fire answers a hostile (bow band with a bow, 12m without); without recent damage only the 4m defence remains', async () => {
  const calm = fixture({ bow: true, targetX: 8 }); calm.state.health = 6
  assert.equal((await calm.coordinator.tick()).code, 'NO_CANDIDATE', 'no recent damage: retreat keeps only the 4m defence')
  const hit = fixture({ bow: true, targetX: 8, getRecentDamageAt: () => Date.now() }); hit.state.health = 6
  await hit.coordinator.tick(); assert.equal(hit.acquisitions.length, 1, 'being hit at 35% HP: the 8m shooter is answered')
})
test('a creeper whose shot is not ready is never approached', async () => {
  const f = fixture({ bow: true, targetX: 14, rangedHook: () => ({ code: 'LOS_BLOCKED', shotsRequested: 0 }) }); f.target.entityType = 'minecraft:creeper'
  await f.coordinator.tick()
  assert.equal(f.approaches.length, 0)
})
test('low HP: one close hostile is pressed with continuous hits (no kite); two close hostiles not yet in reach disengage, one in reach is fought', async () => {
  const retreats = []
  const single = fixture({ retreat: async () => { retreats.push(1); return { ready: true } } }); single.state.health = 6
  await single.coordinator.tick(); assert.equal(retreats.length, 0); assert.equal(single.meleeCalls[0].args.maxHits, undefined)
  const crowd = fixture({ targetX: 4.5 }); crowd.state.health = 6
  crowd.actors.push({ ...structuredClone(crowd.target), runtimeId: '72', uniqueId: '-702', position: { x: 4, y: 65, z: 3 } })
  assert.equal((await crowd.coordinator.tick()).code, 'NO_CANDIDATE'); assert.equal(crowd.acquisitions.length, 0)
  const pinned = fixture(); pinned.state.health = 6
  pinned.actors.push({ ...structuredClone(pinned.target), runtimeId: '72', uniqueId: '-702', position: { x: 3, y: 65, z: 2 } })
  await pinned.coordinator.tick(); assert.equal(pinned.acquisitions.length, 1, 'an adjacent hostile is fought, not fled')
})
test('a blocked bow line does not acquire or search for a sight stance', async () => {
  const f = fixture({ bow: true, targetX: 12, approachHook: ({ args }) => args.purpose === 'sight' ? { ready: false, reason: 'none nearby' } : { ready: false, reason: 'no stance' } })
  f.setRangedReady?.(false)
  const result = await f.coordinator.tick()
  const purposes = f.approaches.map(a => a.args.purpose ?? 'melee')
  assert.equal(result.code, 'NO_CANDIDATE'); assert.equal(f.acquisitions.length, 0); assert.deepEqual(purposes, [])
})
test('a creeper behind terrain (>= 8m) leaves resource control untouched', async () => {
  const f = fixture({ bow: true, targetX: 14, approachHook: ({ args }) => ({ ready: false, reason: args.purpose ?? 'melee' }) })
  f.target.entityType = 'minecraft:creeper'; f.setRangedReady(false)
  const r = await f.coordinator.tick()
  const purposes = f.approaches.map(a => a.args.purpose ?? 'melee')
  assert.deepEqual(purposes, []); assert.equal(f.acquisitions.length, 0)
  assert.equal(r.code, 'NO_CANDIDATE'); assert.equal(f.resourceMoving(), true)
})

// Live 2026-12-05 14:14-14:31 JST: a zombie 1.3-1.8 m off behind the house's wall (LOS_BLOCKED) was claimed and released
// about 470 times; the in-reach bypass of the retry hold ended after IMMEDIATE_NO_ROUTE no-route outcomes in a row.
test('a hostile in reach that keeps ending without a route is held back after three tries', async () => {
  const f = fixture({ approachHook: () => ({ ready: false, reason: 'LOS_BLOCKED' }), canEngage: () => true }); f.setMeleeReady(false)
  for (let i = 0; i < 3; i++) { const r = await f.coordinator.tick(); assert.equal(r.code, 'APPROACH_NOT_READY', JSON.stringify(r)) }
  assert.equal(f.acquisitions.length, 3, 'in reach: tried again at once')
  await f.coordinator.tick(); assert.equal(f.acquisitions.length, 3, 'then held by the backoff')
  f.advance(9000); await f.coordinator.tick(); assert.equal(f.acquisitions.length, 4, 'tried again after the backoff')
})

test('a failed distant approach does not silence a sword when the same hoglin walks into reach', async () => {
  let clear = true
  const f = fixture({ targetX: 6, approachHook: () => ({ ready: false, reason: 'no route' }),
    canEngage: () => clear, canAcquireMeleeApproach: () => true })
  f.target.entityType = 'minecraft:hoglin'
  f.state.dimension = f.target.dimension = 'nether'
  f.setMeleeReady(false)
  for (const ms of [0, 2100, 4100]) {
    f.advance(ms)
    assert.equal((await f.coordinator.tick()).code, 'APPROACH_NOT_READY')
  }
  assert.equal(f.acquisitions.length, 3)
  f.target.position.x = 1.9
  f.setMeleeReady(true)
  clear = false
  await f.coordinator.tick()
  assert.equal(f.acquisitions.length, 3, 'the normal exposure check still applies')
  clear = true
  assert.equal((await f.coordinator.tick()).code, 'TARGET_DEAD')
  assert.equal(f.meleeCalls.length, 1)
})

// Live 2026-12-07 18:12:44-18:12:53 JST, Nether (2013, 90, 1493): a ghast 22-24 m off was shot at while the Bot
// burned, and the way back to the gate waited for the fight until death.
test('while burning no bow target beyond reach is taken, and one in reach still is', async () => {
  let fire = true
  const far = fixture({ bow: true, targetX: 12, approachHook: () => ({ ready: false, reason: 'blocked' }), burning: () => fire })
  await far.coordinator.tick()
  assert.equal(far.rangedCalls.length, 0)
  fire = false; far.advance(500)
  await far.coordinator.tick()
  assert.equal(far.rangedCalls.length, 1, 'out of the fire the shot is taken again')
  const near = fixture({ burning: () => true, canEngage: () => true })
  assert.equal((await near.coordinator.tick()).code, 'TARGET_DEAD')
})

// Live 2026-12-07 18:34:57-18:35:42 JST, Nether by the gate: the walk back waited for each magma cube until death.
test('hurt on the way back to a near gate, no fight is taken, even in reach; afterwards it is again', async () => {
  let back = true
  const f = fixture({ canEngage: () => true, yieldToGate: () => back })
  assert.equal((await f.coordinator.tick()).code, 'NO_CANDIDATE')
  back = false; f.advance(500)
  assert.equal((await f.coordinator.tick()).code, 'TARGET_DEAD')
})

// Live 2026-12-10 02:11-02:12 JST: skeletons below the Bot were claimed and dropped as no threat over and over.
test('a hostile dropped as no current threat is held back longer on each repeat', async () => {
  let claimed = false
  const f = fixture({ bow: true, targetX: 8, canEngage: () => !claimed, acquireHook: () => { claimed = true; return { acquired: true, token: 'root-token' } }, approachHook: () => ({ ready: false, reason: 'blocked' }) }); f.setMeleeReady(false)
  const tick = () => { claimed = false; return f.coordinator.tick() }
  const first = await tick(); assert.equal(first.code, 'NOT_A_CURRENT_THREAT', JSON.stringify(first)); assert.equal(f.acquisitions.length, 1)
  f.advance(1000); await tick(); assert.equal(f.acquisitions.length, 1, 'held 2 s after the first drop')
  f.advance(1100); const second = await tick(); assert.equal(second.code, 'NOT_A_CURRENT_THREAT'); assert.equal(f.acquisitions.length, 2)
  f.advance(3000); await tick(); assert.equal(f.acquisitions.length, 2, 'held 4 s after the second drop')
  f.advance(1100); await tick(); assert.equal(f.acquisitions.length, 3)
})

// Live 2026-12-10 04:09-04:10 JST: by the blazes' spawner seven fights ended FIRE_DISENGAGE with the blaze 3-6 m off.
test('burning, a hostile within six metres is still taken; farther off it is not', async () => {
  const near = fixture({ bow: true, targetX: 5, approachHook: () => ({ ready: false, reason: 'blocked' }), burning: () => true, canEngage: () => true })
  await near.coordinator.tick()
  assert.equal(near.acquisitions.length, 1)
  const far = fixture({ bow: true, targetX: 8, approachHook: () => ({ ready: false, reason: 'blocked' }), burning: () => true, canEngage: () => true })
  await far.coordinator.tick()
  assert.equal(far.acquisitions.length, 0)
})

// Live 2026-12-10 05:42:04-12 JST: a blaze beyond reach was approached while a wither skeleton 2.7 m off struck.
test('while the bound hostile is beyond reach, one that walks into sword reach ends the approach', async () => {
  const f = fixture({ targetX: 8, canEngage: () => true, canAcquireMeleeApproach: () => true, approachHook: ({ actors }) => {
    if (!actors.some(a => a.runtimeId === '71')) actors.push({ ...structuredClone(actors[0]), runtimeId: '71', uniqueId: '-710', position: { x: 2.2, y: 65, z: 0.5 } })
    return { ready: true, phase: 'completed' }
  } }); f.setMeleeReady(false); f.setRangedReady(false)
  const r = await f.coordinator.tick()
  assert.equal(r.code, 'NEARER_THREAT', JSON.stringify(r))
})

// Warped forest 2026-12-10: in the pearl post (nether/pearl-post.js) the Bot strikes from the hole and is not walked out
// after a target beyond reach.
test('an unreachable hostile behind the post cannot monopolize the recovery step by reclaiming every tick', async () => {
  const f = fixture({ holdPost: () => true, canEngage: () => true, approachHook: () => assert.fail('stay under cover') })
  f.setMeleeReady(false)
  for (let i = 0; i < 3; i++) assert.equal((await f.coordinator.tick()).code, 'POST_HELD')
  await f.coordinator.tick()
  assert.equal(f.acquisitions.length, 3)
  assert.equal(f.resumes.length, 3)
  f.advance(9000)
  f.setMeleeReady(true)
  await f.coordinator.tick()
  assert.ok(f.meleeCalls.length)
})

test('a target held back behind the post\'s wall is struck as soon as the Bot is out of the post', async () => {
  let inPost = true
  const f = fixture({ holdPost: () => inPost, canEngage: () => true, approachHook: () => assert.fail('no approach') })
  f.setMeleeReady(false)
  for (let i = 0; i < 4; i++) await f.coordinator.tick()
  const before = f.acquisitions.length
  inPost = false
  f.setMeleeReady(true)
  await f.coordinator.tick()
  assert.equal(f.acquisitions.length, before + 1)
  assert.ok(f.meleeCalls.length)
})

test('holding the post, a hostile beyond reach is not walked to; one in reach is still struck', async () => {
  let approaches = 0
  const far = fixture({ targetX: 8, canEngage: () => true, canAcquireMeleeApproach: () => true, holdPost: () => true, approachHook: () => { approaches++; return { ready: true, phase: 'completed' } } }); far.setMeleeReady(false); far.setRangedReady(false)
  const r = await far.coordinator.tick()
  assert.equal(approaches, 0, JSON.stringify(r))
  const near = fixture({ holdPost: () => true })
  const hit = await near.coordinator.tick()
  assert.notEqual(hit?.code, 'POST_HELD', JSON.stringify(hit))
  assert.ok(near.meleeCalls.length > 0, JSON.stringify(hit))
})

// Live 2026-12-10 09:44:16.9-09:44:19.0 JST: magma cubes at 1.6 m hit the Bot for two seconds with no claim and no line.
test('a hostile in sword reach that is passed over is named once a second with the reason', async () => {
  const lines = []
  const f = fixture({ bodyInFire: () => true, log: (message, options) => lines.push({ message, options }) })
  await f.coordinator.tick()
  await f.coordinator.tick()
  const said = lines.filter(l => /^戦闘見送り/.test(l.message))
  assert.equal(said.length, 1, JSON.stringify(lines))
  assert.match(said[0].message, /zombie 1\.\dm:in_fire/)
  assert.equal(said[0].options.level, 'DEBUG')
})

// Live 2026-12-11 21:48-21:57 JST, the base's dug ground (15346, 68, 11525): an unprimed creeper 6-8 m off was claimed
// and dropped over and over while a bogged shot the Bot down to HP 1.55.
test('an unprimed creeper at the drawing distance or beyond that keeps ending without a route is held back after three tries', async () => {
  const f = fixture({ targetX: 6.5, approachHook: () => ({ ready: false, reason: 'LOS_BLOCKED' }), canEngage: () => true }); f.setMeleeReady(false)
  f.target.entityType = 'minecraft:creeper'
  for (let i = 0; i < 3; i++) await f.coordinator.tick()
  const tried = f.acquisitions.length
  await f.coordinator.tick(); assert.equal(f.acquisitions.length, tried, 'held by the backoff')
})

test('a near unprimed creeper that can be neither reached nor left is rested after six tries, until it moves or its fuse is lit', async () => {
  for (const change of ['moves', 'primed']) {
    const f = fixture({ targetX: 3.7, approachHook: () => ({ ready: false, reason: 'No current reachable creeper melee stance' }), retreatHook: () => ({ phase: 'unavailable', reason: 'No known retreat standpoint' }), canEngage: () => true }); f.setMeleeReady(false)
    f.target.entityType = 'minecraft:creeper'
    for (let i = 0; i < 12; i++) await f.coordinator.tick()
    const tried = f.acquisitions.length
    assert.ok(tried >= 6, `${tried}`)
    await f.coordinator.tick(); await f.coordinator.tick()
    assert.equal(f.acquisitions.length, tried, 'rested')
    if (change === 'moves') f.target.position = { ...f.target.position, x: f.target.position.x - 0.8 }
    else f.target.primed = true
    await f.coordinator.tick()
    assert.equal(f.acquisitions.length, tried + 1, change)
  }
})

function blockedPack ({ retreatHook, approachHook, meleePreviewCode, log, damageAge = 0, count = 3, losses = 3 } = {}) {
  const { createProvocation } = require('../src/combat/provocation')
  const at = Date.now() - damageAge
  const observed = createProvocation({ recentDamageAt: () => at, actors: () => f.actors })
  const steps = []
  const f = fixture({
    targetX: 2.7, getRecentDamageAt: () => at, provoked: observed.by, meleePreviewCode, log,
    meleeHook: ({ target, calls, terminal }) => {
      if (calls.length > losses) return terminal()
      // One possible TARGET_UNKNOWN cause: the same neutral temporarily leaves the 4m evidence range.
      target.position.x = 4.8
      return 'pending'
    },
    approachHook: approachHook ?? (() => ({ ready: false, reason: 'no approach' })),
    retreat: async (actor, args) => {
      steps.push({ actor, args })
      return retreatHook ? retreatHook(f) : { accepted: true, serverConfirmed: false, phase: 'predicted' }
    }
  })
  Object.assign(f.target, { hostile: false, entityType: 'minecraft:polar_bear' })
  Object.assign(f.state, { playerPlay: true, health: 17.18 })
  for (let i = 1; i < count; i++) f.actors.push({ ...f.target, uniqueId: String(-700 - i), runtimeId: String(70 + i), position: { ...f.target.position, x: i === 1 ? 4.5 : 6 } })
  async function lose () {
    for (let i = 0; i < losses; i++) {
      if (i === losses - 1) f.state.health = 6.92
      assert.equal((await f.coordinator.tick()).code, 'TARGET_UNKNOWN')
      f.advance(401)
      f.target.position.x = 2.7
    }
    f.setMeleeReady(false)
    assert.equal(steps.length, 0, 'never move on a lost target')
  }
  return { ...f, lose, steps }
}

test('2026-12-14: a blocked defence after repeated target loss at 6.92 HP tries one guarded step away from the pack, not another approach', async () => {
  const f = blockedPack()
  await f.lose()
  const r = await f.coordinator.tick()
  assert.equal(f.steps.length, 1)
  assert.equal(f.steps[0].actor.uniqueId, f.target.uniqueId)
  assert.equal(f.steps[0].args.claimId, f.acquisitions.at(-1).claimId)
  assert.equal(f.steps[0].args.avoidPack, true)
  assert.equal(r.code, 'HP_DISENGAGE')
  assert.equal(r.serverConfirmed, false)
  assert.equal(f.approaches.length, 0)
  assert.equal(f.meleeCalls.length, 3, 'no attack on companions')
  assert.equal(f.resumes.length, 4)
})

test('a single neutral, available defence, another life, stale history, recovery and missing evidence retain the original policy', async () => {
  for (const change of [
    f => { f.actors.length = 1 },
    f => { f.state.health = 8 },
    f => { f.state.totemGuard = true },
    f => { f.state.playerPlay = false },
    f => { f.state.connectionId = 'new' },
    f => { f.state.lifecycle.deathId++ },
    f => { f.advance(6000) },
    f => { f.setMeleeReady(true) },
    f => { f.actors[1].alive = false; f.actors[2].positionKnown = false },
    f => { f.actors[1].dimension = 'nether'; f.actors[2].position.x = 10 },
    f => { f.actors[1].entityType = f.actors[2].entityType = 'minecraft:cow' }
  ]) {
    const f = blockedPack()
    await f.lose()
    change(f)
    const r = await f.coordinator.tick()
    assert.equal(f.steps.length, 0, String(change))
    assert.ok(['TARGET_DEAD', 'APPROACH_NOT_READY'].includes(r.code), String(change) + ': ' + r.code)
  }
  for (const options of [{ damageAge: 3000 }, { losses: 1 }]) {
    const f = blockedPack(options)
    await f.lose()
    assert.equal((await f.coordinator.tick()).code, 'APPROACH_NOT_READY')
    assert.equal(f.steps.length, 0)
  }
})

test('no known retreat is not success; recheck contact before any move, and honour a changed life', async () => {
  const f = blockedPack({ retreatHook: f => { f.setMeleeReady(true); return { ready: false, reason: 'no route' } } })
  await f.lose()
  assert.equal((await f.coordinator.tick()).code, 'TARGET_DEAD')
  assert.equal(f.steps.length, 1)
  assert.equal(f.approaches.length, 0)
  const changed = blockedPack({ retreatHook: f => { f.state.lifecycle.deathId++; return { accepted: true } } })
  await changed.lose()
  assert.equal((await changed.coordinator.tick()).code, 'SESSION_CHANGED')
  assert.equal(changed.approaches.length, 0)
})

test('2026-12-14 19:52 JST: re-evaluate blocked defence inside one approach claim, before its close hold', async () => {
  for (const accepted of [false, true]) {
    const log = []
    const f = blockedPack({
      log: message => log.push(message),
      meleePreviewCode: target => target.position.x > 4 ? 'OUT_OF_REACH' : 'LOS_BLOCKED',
      approachHook: ({ state, target, advance }) => {
        // The log proves one approach call, not whether a movement was accepted.
        state.health = 4.104
        target.position.x = 2.58
        advance(567)
        return accepted ? { accepted: true, phase: 'predicted', serverConfirmed: false } : { ready: false }
      }
    })
    await f.lose()
    f.target.position.x = 4.42 // body distance 3.986 m, displayed as 4.0 m
    const result = await f.coordinator.tick()
    assert.ok(log.some(line => line.includes('mode=approach')))
    assert.ok(log.some(line => line.includes('distance=4.0m mode=- preview=OUT_OF_REACH')))
    assert.ok(log.some(line => line.includes('distance=2.2m mode=melee preview=LOS_BLOCKED')))
    assert.equal(f.steps.length, 1)
    assert.equal(f.steps[0].args.claimId, f.approaches[0].args.claimId)
    assert.equal(f.steps[0].actor.position.x, 2.58, 'move relative to the latest actor, not its old 4m position')
    assert.equal(result.code, 'HP_DISENGAGE')
    assert.equal(result.serverConfirmed, false)
    assert.deepEqual([result.controllerCalls, result.approachCalls], [0, 1])
  }
})
