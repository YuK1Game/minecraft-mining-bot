'use strict'

const path = require('node:path')
const { createContainerPorts } = require('../return/container-ports')
const { createChestPairs } = require('../player-chest-pairs')
const { pairedChest } = require('../chest-pair')
const { stationWorldScope } = require('../../common/world-scope')
const { completed, blocked, failed, interrupted } = require('../return/return-result')
const { key, air, solid, bottomSlab, confirmed, bare, held } = require('./mine-observed')
const { cargo, capacityCargo, occupied, isCargo, RETAIN } = require('./mine-carry')
const { commissioningPlan, firstDiamondTrip } = require('./mine-commissioning')
const { recordDeposit } = require('./mine-deposits')

const ROUNDS = 3, SETTLE_MS = 400
const bulk = /^(?:cobblestone|cobbled_deepslate)$/
const fillShort = (bag, total) => Math.max(0, total - (held(bag, 'cobblestone') ?? 0) - (held(bag, 'cobbled_deepslate') ?? 0))

function createMineStorage (ctx, actions) {
  const stopped = () => ctx.cancelled() || ctx.signal?.aborted
  const memory = ctx.shared.playerChestMemory ??= { seen: new Map() }
  const box = createContainerPorts({ operations: ctx.operations, getBlock: ctx.getBlock, getFeet: ctx.getFeet, getInventory: actions.inventory,
    held: stopped, disposed: stopped, memory, ...(ctx.sleep ? { sleep: ctx.sleep, now: ctx.now } : {}) })
  const pairs = createChestPairs({ shared: ctx.shared, worldScope: () => stationWorldScope(ctx.runtime.raw()), getBlock: ctx.getBlock,
    file: path.join(ctx.root, '.local', 'player-chest-pairs.json'), say: text => ctx.log?.('採掘場: ' + text) })
  const pairAt = typeof ctx.operations.interactions?.chestPair === 'function' ? at => ctx.operations.interactions.chestPair(at) : null
  const wait = (code, kind = 'terrain_received', extra = {}) => blocked(code, { kind }, extra)
  const layerOf = layer => typeof layer === 'string' ? layer : layer?.id
  const roomOf = (plan, layer) => plan.storage.find(room => room.layer === layerOf(layer))
  const stoppedResult = () => interrupted('MINE_STORAGE_INTERRUPTED')
  const registry = () => { const storage = ctx.memory.early.mine.branch.storage ??= {}; storage.pairs ??= {}; return storage }
  async function stand (pair) {
    const p = pair.positions[0], facing = pair.facing, tries = []
    // The walk is tried again from where the server has put the body: the first try's end was 0.3 m short of the
    // cell by the server's count (its position proof answered POSITION_NOT_FOUND), the second cell's walk met the
    // correction, and the stand was given up for a minute each time (live 2026-12-01 14:17, 14:30, 14:32 JST, feet
    // (15280.75, 31.5, 11552.69) for the cell 15280,11552).
    const pause = ctx.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
    for (let round = 0; round < ROUNDS; round++) {
      if (round > 0) { await pause(SETTLE_MS); if (stopped()) return stoppedResult() }
      let walked = false
      for (const offset of [1, 2]) {
        const x = p.x + facing.x * offset, z = p.z + facing.z * offset, floor = actions.block({ x, y: p.y - 1, z })
        if (!solid(floor) || !air(actions.block({ x, y: p.y, z })) || !air(actions.block({ x, y: p.y + 1, z }))) { tries.push(`${x},${z}:立てないマス`); continue }
        const out = await actions.walk({ x: x + 0.5, y: p.y - (bottomSlab(floor) ? 0.5 : 0), z: z + 0.5 })
        walked = true
        if (confirmed(out)) return out
        if (stopped()) return stoppedResult()
        tries.push(`${x},${z}:${String(out?.code ?? '?').replace(/^MINE_/, '')}${out?.detail ? `/${String(out.detail).slice(0, 60)}` : ''}`)
      }
      if (!walked) break
    }
    // Why no stand was reached is said each time: the wait alone named neither the cell nor the walk's answer.
    const feet = ctx.getFeet?.(), detail = tries.join(' ')
    ctx.log?.(`採掘場: チェスト ${p.x},${p.y},${p.z} の前に立てません（足元 ${feet ? [feet.x, feet.y, feet.z].map(v => Number(v).toFixed(2)).join(',') : '?'}・${detail.slice(0, 180)}）`)
    return wait('MINE_CHEST_ACCESS_UNCONFIRMED', 'position_changed', { detail })
  }
  async function inspect (pair) {
    if (stopped()) return stoppedResult()
    const moved = await stand(pair)
    if (!confirmed(moved)) return moved
    const received = await box.inspect(pair.positions[0], { aborted: stopped })
    if (stopped()) return stoppedResult()
    if (received.status !== 'completed') return received
    const mate = pairedChest(ctx.getBlock, pair.positions[0], box.contents, pairAt)
    if (received.evidence?.slotCount !== 54 || !mate || key(mate) !== key(pair.positions[1])) return failed('MINE_CHEST_NOT_DOUBLE', { evidence: { pair: pair.id, slots: received.evidence?.slotCount ?? null } })
    return actions.done('MINE_CHEST_54_RECEIVED', { pair: pair.id, slots: 54, room: received.evidence.room })
  }
  async function ensure (plan, layer, { commission = null, limit = null } = {}) {
    const room = roomOf(plan, layer)
    if (!room) return failed('MINE_STORAGE_LAYER_INVALID')
    commission ??= commissioningPlan(plan, room.layer, { branch: ctx.memory.early.mine.branch })
    const required = limit == null ? room.pairs.filter(pair => commission.pairIds.includes(pair.id)) : room.pairs.slice(0, limit)
    if (!pairs.ready()) return wait('MINE_CHEST_REGISTRY_UNAVAILABLE', 'owner_released')
    for (const pair of required) {
      if (stopped()) return stoppedResult()
      const validRoom = pair.positions.every(p => solid(actions.block({ ...p, y: p.y - 1 })) && air(actions.block({ ...p, y: p.y + 1 })) && (air(actions.block(p)) || actions.block(p)?.name === 'minecraft:chest'))
      if (!validRoom) return wait('MINE_STORAGE_ROOM_UNREADY')
      if (!await pairs.begin(pair.positions) || stopped()) return wait('MINE_CHEST_RESERVATION_FAILED', 'owner_released')
      for (const p of pair.positions) {
        if (stopped()) return stoppedResult()
        if (actions.block(p)?.known === true && actions.block(p).name === 'minecraft:chest') { await pairs.received(p); continue }
        await pairs.observe()
        if (!pairs.canAttempt(p)) return wait('MINE_CHEST_PLACEMENT_PENDING', 'inventory_update')
        const moved = await stand({ ...pair, positions: [p, p] })
        if (!confirmed(moved)) return moved
        if (!await pairs.attempt(p) || stopped()) return wait('MINE_CHEST_RESERVATION_FAILED', 'owner_released')
        const out = await actions.place({ position: p, name: 'chest', clicked: { ...p, y: p.y - 1 }, face: 1, alignFacing: true })
        if (!confirmed(out)) {
          if (!ctx.memory.early.mine.branch.pendingAction) await pairs.retry(p)
          return out
        }
        if (!await pairs.received(p)) return wait('MINE_CHEST_RESERVATION_FAILED', 'owner_released')
      }
      const result = await inspect(pair)
      if (!confirmed(result)) return result
      const previous = registry().pairs[pair.id]
      registry().pairs[pair.id] = { positions: pair.positions, purpose: pair.purpose, slots: 54 }
      if (!await actions.save() || !await pairs.complete(pair.positions[0])) {
        if (previous === undefined) delete registry().pairs[pair.id]; else registry().pairs[pair.id] = previous
        return wait('MINE_CHECKPOINT_FAILED', 'owner_released')
      }
    }
    return actions.done('MINE_STORAGE_READY', { pairs: required.length, capacityPairs: room.pairs.length })
  }
  // `drain`: one trip stores every offered stack, not only enough to reach `freeSlots`; `freeSlots` stays the least
  // that must be free afterwards. Freeing exactly six slots sent the Bot back to the chest after every few blocks
  // once the bag was near full (live 2026-11-26 01:57 JST, upper layer: 「採掘用の空き枠を…確保します」 at 31/36).
  async function deposit (plan, { layer, keep = {}, freeSlots = null, drain = false, select = null } = {}) {
    const room = roomOf(plan, layer)
    if (!room) return failed('MINE_STORAGE_LAYER_INVALID')
    const capacity = Number.isInteger(freeSlots) && freeSlots > 0 && freeSlots < 36
    const enough = () => occupied(actions.inventory()) != null && occupied(actions.inventory()) <= 36 - freeSlots
    const installed = pair => registry().pairs[pair.id] || pair.positions.every(p => actions.block(p)?.known === true && actions.block(p).name === 'minecraft:chest')
    const stacks = () => capacity && !drain && enough() ? [] : (typeof select === 'function' ? select(actions.inventory()) : (capacity ? capacityCargo : cargo)(actions.inventory(), keep))
    if (stacks() == null) return wait('MINE_INVENTORY_UNKNOWN', 'inventory_update')
    if (!stacks().length) return capacity && !enough() ? wait('MINE_CAPACITY_RETAINED', 'inventory_update') : actions.done(capacity ? 'MINE_CAPACITY_READY' : 'MINE_CARGO_EMPTY')
    let transferred = 0
    const finish = async result => {
      if (transferred > 0) {
        recordDeposit(registry(), room.layer, transferred)
        if (!await actions.save()) return wait('MINE_CHECKPOINT_FAILED', 'owner_released')
      }
      return result
    }
    for (const pair of room.pairs.filter(pair => installed(pair) && (pair.purpose === 'cargo' || capacity && pair.purpose === 'supply'))) {
      if (stopped()) return stoppedResult()
      const offered = () => (stacks() ?? []).filter(item => !capacity || (pair.purpose === 'cargo') === isCargo(item))
      if (!offered().length) continue
      const received = await inspect(pair)
      if (!confirmed(received)) return finish(received)
      const out = await box.deposit(pair.positions[0], offered, { aborted: stopped })
      transferred += out.progress?.confirmedTransferred ?? 0
      if (stopped()) return stoppedResult()
      if (!actions.inventory()) return wait('MINE_INVENTORY_UNKNOWN', 'inventory_update')
      if (!stacks().length) return finish(capacity && !enough() ? wait('MINE_CAPACITY_RETAINED', 'inventory_update') : actions.done(capacity ? 'MINE_CAPACITY_FREED' : 'MINE_CARGO_STORED', { confirmedTransferred: transferred, freeSlots: 36 - occupied(actions.inventory()) }))
      if (out.code !== 'CONTAINER_FULL' && !['completed', 'partial'].includes(out.status)) return finish(out)
    }
    // Only received full boxes (or no commissioned box for this item kind)
    // can request more capacity. Unknown/access/transfer failures returned above.
    const remaining = stacks() ?? []
    // Cargo has been banked. A loose slime ball or leaf litter is not a
    // reason to climb 145 rungs for planks if the bag has its free slots.
    if (capacity && drain && enough() && firstDiamondTrip(plan, room.layer, ctx.memory.early.mine.branch.request) &&
        !remaining.some(isCargo) && !room.pairs.some(p => p.purpose === 'supply' && installed(p))) {
      return finish(actions.done(transferred ? 'MINE_CAPACITY_FREED' : 'MINE_CAPACITY_READY',
        { confirmedTransferred: transferred, freeSlots: 36 - occupied(actions.inventory()) }))
    }
    const next = room.pairs.findIndex(pair => !installed(pair) && remaining.some(item => capacity ? (pair.purpose === 'cargo') === isCargo(item) : pair.purpose === 'cargo'))
    if (next >= 0) {
      const state = registry(), targets = state.targets ??= {}, previous = targets[room.layer]
      const supply = state.supplyTargets ??= {}, previousSupply = supply[room.layer]
      const oldSupply = room.pairs[Number(previous) - 1]?.purpose === 'supply'
      if (oldSupply || room.pairs[next].purpose === 'supply') supply[room.layer] = true
      if (room.pairs[next].purpose !== 'supply') targets[room.layer] = Math.max(oldSupply ? 0 : Number(previous) || 0, next + 1)
      if (!await actions.save()) {
        if (previous === undefined) delete targets[room.layer]; else targets[room.layer] = previous
        if (previousSupply === undefined) delete supply[room.layer]; else supply[room.layer] = previousSupply
        return finish(wait('MINE_CHECKPOINT_FAILED', 'owner_released'))
      }
      const { limit } = commissioningPlan(plan, room.layer, { branch: ctx.memory.early.mine.branch })
      return finish(wait('MINE_STORAGE_EXPANSION_REQUIRED', 'now', { progress: { confirmedTransferred: transferred }, remaining: { layer: room.layer, pairs: limit } }))
    }
    return finish(wait('MINE_STORAGE_FULL', 'container_update', { progress: { confirmedTransferred: transferred }, remaining: { items: remaining.reduce((sum, s) => sum + s.count, 0) } }))
  }
  function pickDeficits (target, stock, slots, fillTarget = 0) {
    if (!stock) return []
    const remaining = Object.fromEntries(Object.entries(target).map(([name, count]) => [name, Math.max(0, count - (held(stock, name) ?? 0))]))
    let needFill = fillShort(stock, fillTarget)
    return slots.flatMap(slot => {
      const name = bare(slot.name), fill = fillTarget > 0 && bulk.test(name)
      const count = Math.min(slot.count ?? 0, fill ? needFill : remaining[name] ?? 0)
      if (slot.known !== true || count <= 0) return []
      if (fill) needFill -= count
      else remaining[name] -= count
      return [{ chestSlot: slot.slot, name: slot.name, count }]
    })
  }
  async function take (plan, { layer, needs = {}, fillTarget = 0 } = {}) {
    const room = roomOf(plan, layer)
    if (!room) return failed('MINE_STORAGE_LAYER_INVALID')
    const target = Object.fromEntries(Object.entries(needs).map(([name, n]) => [bare(name), n + (actions.inventory()?.items ?? []).filter(i => bare(i.name) === bare(name)).reduce((sum, i) => sum + i.count, 0)]))
    // Cobblestone is banked with the cargo: when the supply chest is short of it, the cargo chests are read too, so
    // the floor and fill stone is taken from the mine's own stock (live 2026-11-26 08:27 JST: 「cobblestone 21/64」
    // dug out of the surface beside the entrance while the cargo chests held 2,758 cobblestone).
    const short = () => fillTarget > 0 ? fillShort(actions.inventory(), fillTarget) > 0
      : Object.entries(target).some(([name, count]) => bulk.test(name) && (held(actions.inventory(), name) ?? 0) < count)
    const order = [...room.pairs.filter(pair => pair.purpose === 'supply'), ...room.pairs.filter(pair => pair.purpose === 'cargo')]
    for (const pair of order.filter(pair => registry().pairs[pair.id])) {
      if (pair.purpose === 'cargo' && !short()) break
      if (pair.purpose === 'cargo' && memory.seen.get(key(pair.positions[0])) && !(memory.seen.get(key(pair.positions[0])) ?? []).some(slot => bulk.test(bare(slot.name)) && slot.count > 0)) continue
      const received = await inspect(pair)
      if (!confirmed(received)) return received
      const out = await box.withdraw(pair.positions[0], slots => pickDeficits(target, actions.inventory(), slots, fillTarget), { aborted: stopped })
      if (out.status !== 'completed') return out
    }
    return actions.done('MINE_SUPPLY_CHESTS_READ')
  }
  async function takeHome (target) {
    const origin = ctx.shared.playerHouse?.origin, feet = ctx.getFeet()
    if (stopped()) return stoppedResult()
    const stock = actions.inventory()
    if (!origin || !feet || !stock || Object.entries(target).every(([name, count]) => held(stock, name) >= count)) return null
    // Away from the house only for chests the house is known to hold: making them again was a long wood search.
    const chestsAtHome = (target.chest ?? 0) > held(stock, 'chest') && [...(memory.seen?.values?.() ?? [])].some(slots => (Array.isArray(slots) ? slots : []).some(slot => slot?.name === 'minecraft:chest' && slot.count > 0))
    if (!chestsAtHome && (Math.hypot(feet.x - origin.x, feet.z - origin.z) > 24 || Math.abs(feet.y - origin.y) > 8)) return null
    const { chestOf } = require('../house/house-spawn')
    const { approachHome } = require('../dragon-early-home')
    const { chestShut } = require('../chest-lid')
    const { REACH, RISE } = require('../base-chests')
    const anchors = [ctx.shared.playerBase, chestOf(origin)].filter(Boolean)
    const pick = slots => pickDeficits(target, actions.inventory(), slots)
    // Earlier deposit receipts locate the material. The current window and
    // inventory must confirm each withdrawal through the ordinary chest port.
    memory.ensure?.()
    for (const [id, slots] of memory.seen) {
      if (!pick(slots).length) continue
      const [x, y, z] = id.split(',').map(Number), position = { x, y, z }
      if (!anchors.some(at => Math.abs(x - at.x) <= REACH && Math.abs(z - at.z) <= REACH && Math.abs(y - at.y) <= RISE)) continue
      const chest = actions.block(position)
      if (chest?.known !== true || chest.name !== 'minecraft:chest' || chestShut(ctx.getBlock, position, box.contents)) continue
      const trial = { stage: 'mine-home-supply', target: id, code: 'MINE_HOME_SUPPLY_UNREACHABLE' }
      if (ctx.goal?.spent?.(trial)) continue
      if (!await approachHome(ctx, position, { open: true })) {
        if (stopped()) return stoppedResult()
        ctx.goal?.fail?.(trial)
        continue
      }
      const location = await actions.confirmPosition(ctx.getFeet())
      if (!confirmed(location)) return location
      const out = await box.withdraw(position, pick, { aborted: stopped })
      if (stopped()) return stoppedResult()
      const transferred = out.progress?.confirmedTransferred ?? 0
      if (transferred > 0) {
        ctx.log?.(`採掘場: 本拠点のチェスト (${id}) から施工資材 ${transferred} 個を取り出しました。`)
        return out
      }
      if (!actions.inventory() || out.hold === true || out.evidence?.transfer?.rejectionProof || out.status === 'interrupted') return out
      if (out.status !== 'completed') ctx.goal?.fail?.(trial)
    }
    return null
  }
  async function depositHome ({ keep = {}, freeSlots = null, drain = false, select = null } = {}) {
    const origin = ctx.shared.playerHouse?.origin
    if (!origin) return wait('MINE_HOME_STORAGE_UNAVAILABLE', 'container_update')
    const { chestOf } = require('../house/house-spawn')
    const { approachHome } = require('../dragon-early-home')
    const { baseChests } = require('../base-chests')
    const capacity = Number.isInteger(freeSlots) && freeSlots > 0 && freeSlots < 36
    const enough = () => occupied(actions.inventory()) != null && occupied(actions.inventory()) <= 36 - freeSlots
    const anchor = chestOf(origin), stacks = () => capacity && !drain && enough() ? [] : (typeof select === 'function' ? select(actions.inventory()) : (capacity ? capacityCargo : cargo)(actions.inventory(), keep))
    if (stacks() == null) return wait('MINE_INVENTORY_UNKNOWN', 'inventory_update')
    if (!stacks().length) return capacity && !enough() ? wait('MINE_CAPACITY_RETAINED', 'inventory_update') : actions.done(capacity ? 'MINE_CAPACITY_READY' : 'MINE_CARGO_EMPTY')
    if (!await approachHome(ctx, anchor, { open: true })) return wait('MINE_HOME_ACCESS_UNCONFIRMED', 'position_changed')
    if (stopped()) return stoppedResult()
    const visited = new Set()
    // The chest that last showed room is opened first and one that showed none last (player-chest-index.js).
    const { knownSlots } = require('../base-chests'), { roomFirst } = require('../player-chest-index')
    for (const position of roomFirst(baseChests(ctx.getBlock, [ctx.shared.playerBase, anchor], { contents: box.contents }), at => knownSlots(ctx.getBlock, box.contents, at))) {
      if (stopped()) return stoppedResult()
      if (visited.has(key(position)) || pairs.pending(position)) continue
      if (!await approachHome(ctx, position, { open: true })) continue
      const location = await actions.confirmPosition(ctx.getFeet())
      if (!confirmed(location)) return location
      const read = await box.inspect(position, { aborted: stopped })
      if (stopped()) return stoppedResult()
      if (read.status !== 'completed') return read
      if (read.evidence?.slotCount !== 54) continue
      // The window read 54 slots: it is a large chest whatever its other half is. In the house's rows of ten chests the
      // half was not named (no block entity pairing received, and the neighbour rule answers nothing in a row), so 26
      // empty large chests were each opened and passed over as unpaired, MINE_HOME_STORAGE_FULL_OR_UNKNOWN, and the
      // stash walked the house for its four minutes twice in a quarter of an hour (live 2026-12-10 04:30 and 04:41 JST).
      const mate = pairedChest(ctx.getBlock, position, box.contents, pairAt)
      visited.add(key(position)); if (mate) visited.add(key(mate))
      const out = await box.deposit(position, () => stacks() ?? [], { aborted: stopped })
      if (stopped()) return stoppedResult()
      if (stacks() && !stacks().length) return capacity && !enough() ? wait('MINE_CAPACITY_RETAINED', 'inventory_update') : actions.done(capacity ? 'MINE_CAPACITY_FREED' : 'MINE_HOME_CARGO_STORED', { chest: position, confirmedTransferred: out.progress?.confirmedTransferred ?? 0, freeSlots: 36 - occupied(actions.inventory()) })
      if (out.code !== 'CONTAINER_FULL' && !['completed', 'partial'].includes(out.status)) return out
    }
    return wait('MINE_HOME_STORAGE_FULL_OR_UNKNOWN', 'container_update')
  }
  async function withdraw (plan, { layer, resource, targetHeld, pairs = null } = {}) {
    const room = roomOf(plan, layer), item = bare(resource)
    if (!room || !Number.isSafeInteger(targetHeld) || targetHeld < 1) return failed('MINE_STOCK_REQUEST_INVALID')
    const { matches } = require('../dragon-supply-kit')
    const held = () => {
      const inv = actions.inventory()
      return inv ? inv.items.filter(i => matches(item, i)).reduce((sum, i) => sum + i.count, 0) : null
    }
    if (held() == null) return wait('MINE_INVENTORY_UNKNOWN', 'inventory_update')
    const activePairs = pairs ?? registry().pairs
    let scanned = 0, absent = true
    for (const pair of room.pairs) {
      if (held() >= targetHeld) break
      if (!activePairs?.[pair.id]) continue
      const receipt = await inspect(pair)
      if (!confirmed(receipt)) return receipt
      let inspected = false
      const pick = slots => {
        inspected = true
        if (slots.length !== 54 || new Set(slots.map(s => s.slot)).size !== 54 ||
            slots.some(s => s.known !== true || !Number.isInteger(s.slot) || s.slot < 0 || s.slot >= 54 ||
              !Number.isInteger(s.count) || s.count < 0 || s.count > 0 && (!s.name || matches(item, s)))) absent = false
        let need = Math.max(0, targetHeld - (held() ?? targetHeld))
        return slots.flatMap(slot => {
          if (slot.known !== true || !matches(item, slot) || !need) return []
          const count = Math.min(need, slot.count); need -= count
          return [{ chestSlot: slot.slot, name: slot.name, count }]
        })
      }
      const out = await box.withdraw(pair.positions[0], pick, { aborted: stopped })
      if (stopped()) return stoppedResult()
      if (!actions.inventory()) return wait('MINE_INVENTORY_UNKNOWN', 'inventory_update')
      if (!['completed', 'partial'].includes(out.status)) return out
      if (!inspected || out.status !== 'completed') absent = false
      scanned++
    }
    const missing = Math.max(0, targetHeld - held())
    return actions.done(!missing ? 'MINE_STOCK_RECEIVED' : 'MINE_STOCK_CHECKED',
      { resource: item, held: held(), missing, ...(missing && scanned && absent ? { absent: true } : {}) })
  }
  const needsRoom = () => { const inv = actions.inventory(); return !inv || inv.items.filter(i => i.count > 0).length >= 28 }
  return { ensure, deposit, depositHome, takeHome, take, withdraw, inspect, needsRoom, contents: box.contents, room: box.room }
}

module.exports = { createMineStorage, cargo, RETAIN }
