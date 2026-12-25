'use strict'

const { reconcileCrossingOrigin } = require('./crossing-origin')

const model = require('./waterguard-blueprint')
const { accessLayout, crossWaterguard, waterguardInside, waterguardRoom } = require('./waterguard-access')
const { leaveHouse, inside } = require('./house-exit')
const { openDoor } = require('./house-door')
const { chestPairs } = require('./house-large-chests')
const { createContainerPorts } = require('../return/container-ports')
const { createOpenStand } = require('../open-stand')
const { houseFile, houseDoc } = require('./house-build')
const { baseFile } = require('../player-base')
const { writeDurableJson } = require('../../common/durable-json')
const { setSpawn, bedOf } = require('./house-spawn')
const { liveScope } = require('./waterguard-journal')
const cargo = require('./waterguard-cargo')
const { stackLimit } = require('../../inventory/stack-limit')
const { routingOrigin } = require('./waterguard-home-access')
const same = (a, b) => !!a && !!b && ['x', 'y', 'z'].every(axis => a[axis] === b[axis])
const result = (reason, code = 'WATERGUARD_HOME') => ({ phase: 'working', done: false, reason, code })
const save = async ctx => !ctx.cancelled() && await ctx.saveMine() === true && !ctx.cancelled()
const access = (ctx, origin) => ({ origin: routingOrigin(ctx, origin), getBlock: ctx.getBlock, getFeet: ctx.getFeet, walk: ctx.hands.walk,
  useDoor: position => ctx.operations.interactions.useDoor(position), useBlock: ctx.house.useBlock, ladderMove: request => ctx.runtime.mineLadderMove(request, { signal: ctx.signal }), aborted: ctx.cancelled, reconcileOrigin: () => reconcileCrossingOrigin(ctx.runtime, { log: ctx.log }), log: ctx.log,
  ...(ctx.now ? { now: ctx.now } : {}), ...(ctx.sleep ? { sleep: ctx.sleep } : {}) })

async function reachWaterguard (ctx, state) {
  const origin = routingOrigin(ctx, state.origin), layout = accessLayout(origin), feet = ctx.getFeet()
  if (!feet || ctx.cancelled()) return false
  if (waterguardRoom(origin, feet)) return true
  const old = ctx.shared.playerHouse
  if (old?.origin && !same(old.origin, origin) && inside(old.origin, feet)) {
    const left = await leaveHouse({ house: old, getFeet: ctx.getFeet, getBlock: ctx.getBlock, walk: ctx.hands.walk,
      door: options => openDoor({ ...access(ctx, old.origin), useDoor: p => ctx.operations.interactions.useDoor(p), ...options }),
      why: ctx.hands.why, log: ctx.log })
    if (left === false || left?.ok === false || ctx.cancelled()) return false
  }
  if (Math.hypot(feet.x - layout.approach.x, feet.z - layout.approach.z) > 20) {
    await ctx.travelTo({ destination: { x: layout.approach.x, y: layout.approach.y, z: layout.approach.z } },
      { aborted: ctx.cancelled, until: () => require('./waterguard-home-access').localApproach(ctx, layout.approach) })
    return false
  }
  return crossWaterguard({ ...access(ctx, origin), direction: 'enter' })
}

// A base adopted once keeps the respawn point it confirmed while its bed stands: the server does not announce the same
// point again. After a repair took the finished base back through its checks, the adoption touched the bed and waited
// for that announcement from wherever it stood (live 2026-12-09 19:15-19:17 JST 「拠点の家のベッドに触れましたが、
// リスポーン地点の設定を確認できません」 x16; 19:39-19:43 「完成した拠点とリスポーン地点を保存しています」 with the outer
// door unreachable, 120 s standing, while the nether kit waited on a log).
function keptSpawn (ctx, state) {
  const r = state.spawnReceipt?.position, foot = bedOf(state.origin)
  if (!state.adopted || !r || !foot) return false
  const bed = ctx.getBlock(foot.x, foot.y, foot.z)
  return bed?.known === true && /bed$/.test(bed.name ?? '') && Math.hypot(r.x - foot.x, r.y - foot.y, r.z - foot.z) <= 3
}

async function confirmSpawn (ctx, state) {
  if (keptSpawn(ctx, state)) return true
  if (!await reachWaterguard(ctx, state) || ctx.cancelled()) return false
  const early = require('./starter-sleep').starterSpawn(ctx, state)
  if (early) { state.spawnReceipt = early; return true }
  const use = ctx.operations.interactions, scope = liveScope(ctx), aborted = () => ctx.cancelled() || liveScope(ctx) !== scope
  const confirmed = await setSpawn({ origin: state.origin, shared: ctx.shared, getBlock: ctx.getBlock, getFeet: ctx.getFeet, strict: true, aborted,
    walk: ctx.hands.walk, useBed: p => use.useBed(p), wakeBed: p => use.wakeBed(p), previewUse: p => use.previewUseBed(p),
    log: ctx.log, ...(ctx.now ? { now: ctx.now } : {}), ...(ctx.sleep ? { sleep: ctx.sleep } : {}) })
  if (!confirmed || aborted()) return false
  const receipt = ctx.shared.lastSpawnSet
  state.spawnReceipt = { type: receipt.type, dimension: receipt.dimension, position: { ...receipt.position }, at: receipt.at, scope }
  return true
}

async function adoptWaterguard (ctx, state, { complete = false } = {}) {
  if (!state.operational || state.verifiedPairs?.length < 2 || !await confirmSpawn(ctx, state) || ctx.cancelled()) return false
  const old = state.previousHouse, at = chestPairs(state.origin)[0][0].position
  const origins = [...(old?.protectedOrigins ?? []), ...(old?.origin ? [old.origin] : [])]
  const house = { origin: { ...state.origin }, operational: true, done: complete, spawn: true,
    ...(complete ? { built: true } : {}), ...(origins.length ? { protectedOrigins: origins } : {}) }
  // Both public home records are durable before the expedition checkpoints
  // the handoff. A restart can repeat this idempotent handoff safely.
  const write = ctx.writeWaterguardHome ?? writeDurableJson
  await write(houseFile(ctx.root), houseDoc(house))
  if (ctx.cancelled()) return false
  await write(baseFile(ctx.root), { version: 1, chest: at, savedAt: new Date().toISOString() })
  if (ctx.cancelled()) return false
  const changing = !same(ctx.shared.playerHouse?.origin, state.origin)
  ctx.shared.playerHouse = house
  ctx.shared.playerBase = { ...at }
  ctx.memory.early.spawnReady = true
  if (changing && old?.origin) { ctx.memory.early.reserveReady = false; ctx.memory.early.reserveAt = { ...at } }
  state.adopted = true
  return save(ctx)
}

function migrationSources (state) {
  const old = state.previousHouse?.origin
  const positions = old ? chestPairs(old).map(pair => pair[0].position) : []
  if (state.previousBase && !positions.some(p => same(p, state.previousBase))) positions.push(state.previousBase)
  return positions
}

// One confirmed stack operation per step, loaded into a bounded shipment
// before walking to the new base. The old structures stay protected even
// after their inventories are empty. Nothing is dropped to create capacity.
async function migrateWaterguard (ctx, state, options = {}) {
  if (!state.previousHouse?.origin && !state.previousBase) return { done: true }
  const transfer = state.migration ??= { index: 0, done: false, inTransit: null }
  if (transfer.done) return { done: true }
  const sources = migrationSources(state), source = sources[transfer.index]
  if (!source && !transfer.inTransit && !transfer.pending && !transfer.pendingDeposit) { transfer.done = true; return await save(ctx) ? { done: true } : result('旧拠点の移行記録を保存します。') }
  if (transfer.inTransit) {
    const batch = cargo.asBatch(transfer.inTransit)
    if (!batch) return result('移行中の荷物の実スタック記録を確認します。', 'WATERGUARD_TRANSFER_UNCONFIRMED')
    transfer.inTransit = batch
    if (!source) batch.phase = 'deliver'
  }
  const inventory = () => typeof ctx.getInventory === 'function' ? ctx.getInventory() : ctx.runtime.inventory()
  const main = () => cargo.mainSnapshot(ctx, inventory())
  const observed = cargo.cargoOperations(ctx.operations)
  let guard = null, issued = false
  const changed = () => { if (guard && !issued) guard.refused = true; throw Object.assign(new Error('移行対象の受信スタックが変わりました。'), { code: 'WATERGUARD_CARGO_CHANGED' }) }
  // Recheck at the public transfer boundary, after reopening the window.
  // One request per tick also bounds partial deposits into nearly full boxes.
  const operations = { ...observed, chest: { ...observed.chest,
    depositItem: request => {
      if (issued) throw Object.assign(new Error('次の移行操作は受信状態を保存してから行います。'), { code: 'WATERGUARD_TRANSFER_BOUND' })
      const row = main()?.find(row => row.slot === request.sourceSlot), owned = guard?.cargo?.rows.find(row => row.slot === request.sourceSlot)
      if (guard?.action !== 'deposit' || !owned || row?.fingerprint !== guard.fingerprint || row.stackId !== owned.stackId || row.count !== owned.observedCount || request.count > owned.count) return changed()
      const receipt = observed.chest.depositItem(request)
      issued = true
      return receipt
    },
    withdrawItem: request => {
      if (issued) return changed()
      const row = observed.chest.snapshot()?.slots?.find(row => row.slot === request.chestSlot)
      if (guard?.action !== 'withdraw' || request.chestSlot !== guard.chestSlot || row?.fingerprint !== guard.fingerprint || row.stackId !== guard.stackId || request.count > guard.count || !main()) return changed()
      const receipt = observed.chest.withdrawItem(request)
      issued = true
      return receipt
    }
  } }
  const containers = createContainerPorts({ operations, getInventory: inventory, getBlock: ctx.getBlock, getFeet: ctx.getFeet,
    disposed: ctx.cancelled, memory: ctx.shared.playerChestMemory ??= { seen: new Map() }, ...(ctx.sleep ? { sleep: ctx.sleep, now: ctx.now } : {}) })
  const stand = createOpenStand({ getBlock: ctx.getBlock, getFeet: ctx.getFeet, walk: ctx.hands.walk })
  const goNew = () => (options.reachNew ?? reachWaterguard)(ctx, state)
  const goOld = at => (options.reachOld ?? require('../dragon-early-home').approachHome)(ctx, at)
  const pairs = model.chestPairs(state.origin), pairAt = at => ctx.house?.chestPair?.(at) ?? ctx.operations.interactions?.chestPair?.(at)
  const paired = (at, inspection) => inspection?.evidence?.slotCount === 54 && pairs.some(pair => same(pair[0].position, at) && same(pairAt(at), pair[1].position) && same(pairAt(pair[1].position), at))
  const beforeSendFailure = out => ['CONTAINER_NOT_IN_REACH', 'CONTAINER_NOT_VISIBLE', 'CONTAINER_FULL', 'CONTAINER_NOT_FOUND', 'CONTAINER_UNKNOWN', 'INVENTORY_FULL', 'WATERGUARD_CARGO_CHANGED'].includes(out?.code) || !issued && guard?.refused === true
  const collect = (received, pending) => {
    const batch = cargo.appendCargo(transfer.inTransit, received, pending.before, main(), liveScope(ctx))
    if (!batch) return false
    transfer.inTransit = batch
    const contents = containers.contents(source)
    if (cargo.knownChest(contents) && contents.every(row => row.count === 0)) transfer.index++
    if (transfer.index >= sources.length || main().filter(row => row.count > 0).length >= 30) batch.phase = 'deliver'
    return true
  }
  if (!main()) return result('移行前の持ち物と実スタックを受信しています。')
  if (transfer.pendingDeposit) {
    const pending = transfer.pendingDeposit
    if (!await goNew() || !await stand.go(pending.target, ctx.cancelled)) return result('収納中だった箱の受信状態を確認します。')
    const seen = await containers.inspect(pending.target, { aborted: ctx.cancelled })
    if (seen?.status !== 'completed' || !paired(pending.target, seen) || ctx.cancelled()) return result('収納先の54枠と指定した相方の受信を待ちます。')
    const proof = cargo.depositedCargo(pending, main(), containers.contents(pending.target), liveScope(ctx))
    if (proof) {
      transfer.inTransit = cargo.replaceCargo(transfer.inTransit, pending.fingerprint, proof.cargo)
      delete transfer.pendingDeposit
      await save(ctx)
      return result('中断していた収納の受信結果を照合しました。')
    }
    if (pending.scope !== liveScope(ctx) && cargo.transferUnchanged(pending, main(), containers.contents(pending.target))) { delete transfer.pendingDeposit; if (!await save(ctx)) return result('収納の照合結果を保存します。') }
    else return result('移行中の収納結果を照合しています。重ねて移動しません。', 'WATERGUARD_TRANSFER_UNCONFIRMED')
  }
  if (transfer.pending) {
    const pending = transfer.pending
    if (!source) return result('取り出し元のチェスト記録を照合しています。', 'WATERGUARD_TRANSFER_UNCONFIRMED')
    if (!await goOld(source) || !await stand.go(source, ctx.cancelled)) return result('取り出し中だった旧チェストを確認します。')
    const seen = await containers.inspect(source, { aborted: ctx.cancelled })
    if (seen?.status !== 'completed' || ctx.cancelled()) return result('旧チェストの中身を再受信します。')
    const received = cargo.withdrawnCargo(pending, main(), containers.contents(source), liveScope(ctx))
    if (received && collect(received, pending)) {
      delete transfer.pending
      if (!await save(ctx)) return result('取り出した実スタックの記録を保存します。')
      return result('中断していた取り出しの実スタックを運搬便へ戻しました。')
    } else if (pending.scope !== liveScope(ctx) && cargo.transferUnchanged(pending, main(), containers.contents(source))) { delete transfer.pending; if (!await save(ctx)) return result('取り出しの照合結果を保存します。') }
    else return result('移行中の取り出し結果と持ち物の受信を照合しています。', 'WATERGUARD_TRANSFER_UNCONFIRMED')
  }
  if (transfer.inTransit?.phase === 'deliver') {
    if (!await goNew()) return result('旧拠点の荷物を新しい収納へ運びます。')
    const ordered = pairs
    for (const pair of ordered) {
      const target = pair[0].position
      if (ctx.cancelled()) return result('移行を安全な区切りで中断します。')
      if (!await stand.go(target, ctx.cancelled)) continue
      const inspected = await containers.inspect(target, { aborted: ctx.cancelled })
      if (inspected?.status !== 'completed' || !paired(target, inspected) || ctx.cancelled()) return result('運搬先の54枠と指定した相方を受信しています。')
      const stack = transfer.inTransit.stacks[0]
      const pending = cargo.depositIntent(stack, main(), containers.contents(target), target, liveScope(ctx))
      if (!pending) return result('取り出した荷物の実スタックを照合しています。', 'WATERGUARD_TRANSFER_INVENTORY')
      transfer.inTransit = cargo.replaceCargo(transfer.inTransit, pending.fingerprint, pending.cargo)
      transfer.pendingDeposit = pending
      if (!await save(ctx)) { delete transfer.pendingDeposit; return result('運ぶ荷物と収納先を保存します。') }
      guard = { ...pending, action: 'deposit' }
      const selected = pending.cargo.rows.map(row => ({ slot: row.slot, name: pending.name, count: row.count }))
      const out = await containers.deposit(target, selected, { aborted: ctx.cancelled })
      const moved = out?.progress?.confirmedTransferred ?? 0, proof = cargo.depositedCargo(pending, main(), containers.contents(target), liveScope(ctx))
      if (moved > 0 && proof?.delivered === moved) {
        delete transfer.pendingDeposit
        transfer.inTransit = cargo.replaceCargo(transfer.inTransit, pending.fingerprint, proof.cargo)
        await save(ctx)
        return result('旧拠点の荷物を新しいチェストへ収納しました。')
      }
      if (beforeSendFailure(out)) { delete transfer.pendingDeposit; if (!await save(ctx)) return result('収納先の確認結果を保存します。') }
      else return result('新しい収納への移動結果を確認しています。')
    }
    return result('新しい収納に荷物を入れられる空きを確認します。')
  }
  if (!source) return result('運搬便の収納結果を保存します。', 'WATERGUARD_TRANSFER_UNCONFIRMED')
  if (!options.reachOld && waterguardInside(state.origin, ctx.getFeet()) && !await crossWaterguard({ ...access(ctx, state.origin), direction: 'leave' })) return result('荷物を取りに旧拠点へ向かいます。')
  if (!await goOld(source) || !await stand.go(source, ctx.cancelled)) return result('旧拠点のチェストへ戻ります。')
  const inspected = await containers.inspect(source, { aborted: ctx.cancelled })
  if (inspected?.status !== 'completed' || ctx.cancelled()) return result('旧拠点のチェストの中身を受信しています。')
  const contents = containers.contents(source)
  if (!cargo.knownChest(contents)) return result('旧拠点の全スロットとアイテム情報を確認しています。')
  const rows = contents.filter(item => item.count > 0), held = main()
  if (!rows.length) {
    transfer.index++
    if (transfer.inTransit && transfer.index >= sources.length) transfer.inTransit.phase = 'deliver'
    await save(ctx)
    return result('空になった旧チェストを確認しました。')
  }
  if (!held) return result('荷物を運ぶ持ち物の受信を待ちます。')
  const occupied = held.filter(item => item.count > 0).length
  // Thirty is a shipment target, not a reason to stall a miner already
  // carrying 31–34 stacks. One first stack can use the spare space, retaining
  // an empty slot for normal door/bed interaction, and is delivered at once.
  const allowEmpty = occupied < 30 || !transfer.inTransit && occupied < 35
  const capacity = row => { const limit = stackLimit(row.name) ?? 0; return Math.max(0, ...held.filter(item => allowEmpty && item.count === 0 || item.fingerprint === row.fingerprint).map(item => limit - item.count)) }
  const row = rows.find(item => capacity(item) > 0)
  if (!row) {
    if (transfer.inTransit) { transfer.inTransit.phase = 'deliver'; await save(ctx); return result('積み込んだ荷物をまとめて新しい収納へ運びます。') }
    return result('荷物を運ぶため、持ち物の空きを確認します。')
  }
  transfer.pending = cargo.withdrawalIntent({ ...row, count: Math.min(row.count, capacity(row)) }, held, contents, liveScope(ctx))
  if (!transfer.pending) return result('取り出すアイテムの実情報を確認します。')
  transfer.started = true
  const early = ctx.memory?.early, reserve = early?.reserveAt
  const reserveSource = !reserve || same(reserve, source) || state.previousHouse?.origin && chestPairs(state.previousHouse.origin).some(pair => same(pair[0].position, source) && pair.some(step => same(step.position, reserve)))
  if (early?.reserveReady && reserveSource) early.reserveReady = false
  if (!await save(ctx)) { delete transfer.pending; return result('取り出す荷物の記録を保存します。') }
  guard = { ...transfer.pending, action: 'withdraw' }
  const out = await containers.withdraw(source, slots => {
    const item = slots.find(i => i.slot === guard.chestSlot && i.fingerprint === guard.fingerprint && i.stackId === guard.stackId && i.count >= guard.count)
    if (!item && !issued) guard.refused = true
    return item ? [{ chestSlot: item.slot, name: item.name, count: guard.count }] : []
  }, { aborted: ctx.cancelled })
  const moved = out?.progress?.confirmedTransferred ?? 0, received = cargo.withdrawnCargo(transfer.pending, main(), containers.contents(source), liveScope(ctx))
  if (moved > 0 && received?.count === moved && !ctx.cancelled() && collect(received, transfer.pending)) {
    delete transfer.pending
    await save(ctx)
    return result('旧チェストから荷物を取り出したことを確認しました。')
  }
  if (beforeSendFailure(out)) { delete transfer.pending; await save(ctx) }
  return result('旧拠点からの取り出し結果を確認しています。')
}

function basePorch (origin) {
  if (!origin) return null
  if (model.isWaterguardOrigin(origin)) return { stand: accessLayout(origin).approach, avoid: require('./waterguard-access').entryFloorCells(origin).flatMap(p => [0, 1, 2].map(dy => ({ ...p, y: p.y + dy }))) }
  return { stand: { x: origin.x + 3, y: origin.y, z: origin.z + 10 }, avoid: [8, 9].flatMap(dz => [0, 1, 2].map(dy => ({ x: origin.x + 3, y: origin.y + dy, z: origin.z + dz }))) }
}

module.exports = { access, reachWaterguard, confirmSpawn, adoptWaterguard, migrateWaterguard, migrationSources, basePorch }
