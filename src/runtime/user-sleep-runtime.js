'use strict'

// Moved out of runtime.js by scripts/extract-runtime-block.js (the server's own sleep: its start, its wake, the
// proof of an unchanged wake), then the sleep input below was added.
// `rt` exposes the bindings of that closure this code uses; each read or write
// of rt.<name> reads or writes the closure's own variable at that moment.
// Modules are loaded through rt.require, the require of runtime.js.
//
// The sleep input. The Bedrock server ticks the player only on its input (idle-frame-fallback.js: with no frame the
// player neither fell nor regenerated, live 2026-12-09), and its sleep timer is part of that tick: a night is skipped
// only when every player has slept 100 ticks. With all input stopped while the server held the Bot asleep, the house
// bed never ended a night (「本拠点のベッドを使いましたが、朝になりません」 every 30 s, live 2026-12-24 17:51-18:02
// JST; the use was also sent from too far then, see modes/house/house-spawn.js `standByBed`). So while the server holds
// it asleep, and nothing else moves it, the stream sends what a sleeping player's client sends: a frame at the received
// position with no movement and no flags (inputOwner 'sleep'). Those frames do not change the pose, so the proof of an
// unchanged wake counts them as no input, when they are all the stream sent.
const RESTART_MS = 1000

function createUserSleepRuntime (rt) {
  let sleepFrames = 0, startedAt = -Infinity
  function sleepProducerCounts () {
    const stream = rt.inputStream?.stats(), motion = rt.movement?.snapshot(), walk = rt.walker?.snapshot(), history = rt.inputHistory?.snapshot()
    if (![stream?.sent, motion?.sent, walk?.sent].every(v => Number.isSafeInteger(v) && v >= 0)) return null
    return { stream: stream.sent, movement: motion.sent, walker: walk.sent, cursor: history?.cursor?.tick == null ? null : String(history.cursor.tick), latestTick: history?.latestTick == null ? null : String(history.latestTick) }
  }
  function sameProducerCounts (a, b) { return a && b && ['stream', 'movement', 'walker', 'cursor', 'latestTick'].every(k => a[k] === b[k]) }
  function resumeUnchangedAuthoritativeWake (snapshot) {
    const witness = rt.userBehaviorSleepWitness, receipt = snapshot.bed?.sleepReceipt
    if (!rt.userBehaviorWakePending || !witness || witness.inputDuringStop || !receipt || receipt.sleeping !== false || !['own_server_metadata', 'own_server_wake_animation'].includes(receipt.source) || receipt.scope !== witness.receiptScope || !Number.isSafeInteger(receipt.sequence) || receipt.sequence <= witness.sequence) return false
    if (witness.stream !== rt.inputStream || witness.movement !== rt.movement || witness.walker !== rt.walker || witness.history !== rt.inputHistory || witness.forceRevision !== rt.userBehaviorForceRevision || !sameProducerCounts(witness.counts, sleepProducerCounts())) return false
    const state = rt.raw()
    if (rt.userScope(state) !== witness.scope || state.phase !== 'spawned' || state.dead || state.isDead || state.spawnPending || !(Number.isFinite(state.health) && state.health > 0) || state.positionUpdatedAt !== witness.stamp || !state.position || ['x', 'y', 'z'].some(k => state.position[k] !== witness.position[k])) return false
    if (state.positionSource === 'client_prediction' || state.positionServerConfirmed !== true && !['start_game', 'move_player', 'correct_player_move_prediction', 'server_post_move', 'respawn'].includes(state.positionSource)) return false
    try {
      const physical = rt.idlePhysics.fromServer({ ...state, predicted: null, workingPrediction: null })
      if (physical.onGround !== true || physical.isInWater || physical.isInLava || physical.isInWeb || physical.flying || physical.riding) return false
      const p = physical.position
      for (let x = Math.floor(p.x - 0.299); x <= Math.floor(p.x + 0.299); x++) for (let z = Math.floor(p.z - 0.299); z <= Math.floor(p.z + 0.299); z++) for (let y = Math.floor(p.y - 0.05); y <= Math.floor(p.y + 1.799); y++) {
        const block = rt.host.world.getBlock(x, y, z)
        if (block?.known !== true || (block.extra ?? []).some(layer => layer.known === false)) return false
      }
      rt.idleOriginNavigator ??= rt.createNavigator({ world: rt.planningWorld, version: rt.host.meta.version, allowWater: true, physics: rt.idlePhysics })
      if (rt.idleOriginNavigator.verifyOrigin(physical) !== true) return false
    } catch { return false }
    // This proves continued use of the SAME received standing pose. It neither
    // writes a position nor creates a new server movement/arrival receipt.
    rt.userBehaviorWakePending = false; rt.userBehaviorSleepWitness = null
    rt.idlePhysicsState = null; rt.idleStamp = null; rt.motionOrigin = null; rt.stationaryRawPending = null
    rt.inputHistory?.invalidate('unchanged_authoritative_wake')
    return true
  }
  function synchronizeUserSleep () {
    const snapshot = rt.userBehaviorSnapshot(), sleeping = snapshot.sleeping === true
    if (sleeping && !rt.userBehaviorSleeping) {
      const state = rt.raw(), counts = sleepProducerCounts(), receipt = snapshot.bed?.sleepReceipt
      rt.userBehaviorSleeping = true; rt.userBehaviorWakePending = false; rt.userBehaviorSleepStamp = state.positionUpdatedAt; sleepFrames = 0
      rt.stopOrdinaryUserStream(); rt.mining.stop('実際の睡眠中は通常入力を休止します。'); rt.walker?.stop('server_sleep'); rt.movement?.resetLifecycle?.('server_sleep')
      rt.autonomyRuntime.autonomy.stop('user_behavior_sleep'); rt.inputHistory?.invalidate('user_behavior_sleep'); rt.stationaryRawPending = null; rt.motionOrigin = null; rt.host.shared.prediction = null; rt.host.shared.motionSource = null
      const after = sleepProducerCounts()
      rt.userBehaviorSleepWitness = receipt?.sleeping === true && ['own_server_metadata', 'own_server_wake_animation'].includes(receipt.source) && typeof receipt.scope === 'string' && Number.isSafeInteger(receipt.sequence) && state.position && state.positionUpdatedAt != null ? { scope: rt.userScope(state), position: { ...state.position }, stamp: state.positionUpdatedAt, receiptScope: receipt.scope, sequence: receipt.sequence, counts: after, inputDuringStop: !counts || !after || ['stream', 'movement', 'walker'].some(k => counts[k] !== after[k]), forceRevision: rt.userBehaviorForceRevision, stream: rt.inputStream, movement: rt.movement, walker: rt.walker, history: rt.inputHistory } : null
      const cleanup = Promise.resolve(rt.idleSafety?.stop('server_sleep')).then(() => rt.idleSafety?.drain()).catch(error => rt.userBehaviorError(error, 'sleep_cleanup'))
      rt.pendingStops.add(cleanup); void cleanup.finally(() => rt.pendingStops.delete(cleanup))
    } else if (!sleeping && rt.userBehaviorSleeping) {
      rt.userBehaviorSleeping = false; rt.userBehaviorWakePending = rt.raw().positionUpdatedAt === rt.userBehaviorSleepStamp
      rt.stopOrdinaryUserStream(); rt.motionOrigin = null; rt.host.shared.prediction = null; rt.host.shared.motionSource = null; rt.inputHistory?.invalidate('user_behavior_wake')
      countSleepFrames()
    }
    if (!sleeping && rt.userBehaviorWakePending) resumeUnchangedAuthoritativeWake(snapshot)
  }
  // While the server holds the Bot asleep: the sleep stream runs, unless another owner moves the Bot (a fight's lease,
  // its walk). Otherwise, and once awake, every stream stays stopped, as before. A stream that stopped on its own is
  // started again RESTART_MS after the last start.
  function sleepInput () {
    const snapshot = rt.userBehaviorSnapshot()
    const asleep = rt.userBehaviorSleeping && !rt.userBehaviorWakePending && snapshot.sleeping === true && !rt.userBehaviorLease && snapshot.busy !== true
    if (asleep && rt.inputOwner === 'sleep' && rt.inputStream?.stats().running) return
    rt.stopOrdinaryUserStream()
    if (!asleep || Date.now() - startedAt < RESTART_MS) return
    startedAt = Date.now()
    try { rt.inputOwner = 'sleep'; rt.inputStream.start() } catch (error) {
      rt.stopOrdinaryUserStream()
      rt.host.shared.sleepInputError = { at: Date.now(), error: String(error?.message ?? error).slice(0, 160) }
    }
  }
  // A sleeping player's frame: the received position, no movement, no flags, no prediction published.
  function sleepFrame (state) {
    const at = state?.rawServerPosition ?? state?.position
    if (!at || ![at.x, at.y, at.z].every(Number.isFinite)) throw new Error('睡眠中の位置を受信していません。')
    sleepFrames++
    const controls = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }
    return { position: { x: at.x, y: at.y, z: at.z }, delta: { x: 0, y: 0, z: 0 }, controls, inputFlags: [] }
  }
  // Woken after sleep frames went out: when they are all the stream sent since the witness, they held its pose, and the
  // proof's counts take them in. Any other frame in that time (a task's, a walk's, a move's) keeps the proof failing,
  // and a received position is awaited, as before.
  function countSleepFrames () {
    const witness = rt.userBehaviorSleepWitness, now = sleepProducerCounts(), frames = sleepFrames
    sleepFrames = 0
    if (!frames || !witness?.counts || !now || now.movement !== witness.counts.movement || now.walker !== witness.counts.walker) return
    if (now.stream - witness.counts.stream !== frames) return
    witness.counts = { ...witness.counts, stream: now.stream, cursor: now.cursor, latestTick: now.latestTick }
  }
  return {
    synchronizeUserSleep, sleepInput, sleepFrame
  }
}

module.exports = { createUserSleepRuntime }
