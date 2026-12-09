'use strict'

// A bed beside the overworld gate: where the Bot wakes after a death in the nether.
//
// Under keepInventory a death costs only the way back. The Bot woke in the house, 185 m from the gate
// (15462,72,11654), and that walk alone took ten minutes and more (live 2026-12-09 17:21-17:32 JST; 18:29-18:41 JST
// with two cancelled trips). With a bed set down 5-12 m from the gate and used once, the next death wakes it there,
// and nether/kit-commit.js `reenter` sends it in with what it carries.
// - Only under keepInventory: without it the Bot must wake beside its spare kit at home.
// - `carry`: at home, before the walk, a bed is made only from wool that is carried or lies in the home's chests
//   (three of one colour, taken out by its own name). Nothing is hunted for it; five minutes of its own steps at
//   most, then two hours without.
// - `place`: within 16 m of the gate the bed is set down on walked ground, used, and the server's notice of the
//   place to wake is read (shared.lastSpawnSet within 3 of it). Six tries without that, ten seconds apart at the
//   least: left alone two hours, and the trip goes on as before.
// - The ground may lie up to RISE_M above or below the gate, which stands on a hill: the Bot came up to it from
//   eight cells below, within three of the gate's height there was no cell in its reach, and the six tries were
//   spent in two seconds (live 2026-12-09 23:11:38-23:11:40 JST, feet (15444, 64, 11649), 「歩ける場所 940・候補 0」).
//   With no cell to try from where the Bot stands nothing is counted and the walk to the gate goes on: the next pass
//   looks again from nearer.
// - A later notice that names another place (the house's bed used again) has the gate's bed used again.
// - The bed stays: it is the outpost of every trip, not a temporary block.
const { walkableCells } = require('../player-drops')
const { bedStands } = require('../house/house-spawn')
const { keepInventoryRule } = require('../keep-inventory')
const { homeChest } = require('../dragon-stored-items')

const NEAR_M = 16, MIN_M = 5, MAX_M = 12, RISE_M = 8, HOME_M = 48
const CARRY_MS = 5 * 60000, GAP_MS = 30000, REST_MS = 2 * 60 * 60000, TRIES = 6, TRY_GAP_MS = 10000, SAY_MS = 60000
// The record's rule: a rest written by an older rule (the two hours of 23:11:40 JST above) is not kept.
const RULE = 2
function stateOf (n) {
  const state = n.gateBed ??= {}
  if (state.v !== RULE) { state.v = RULE; delete state.restUntil; delete state.triedAt; state.tries = 0 }
  return state
}
const BED = /^minecraft:(?:bed|[a-z_]+_bed)$/, WOOL = /^minecraft:([a-z_]+)_wool$/
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const pending = reason => ({ done: false, phase: 'working', reason })
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
const clock = ctx => (ctx.now ?? Date.now)()
const bag = ctx => ctx.shared?.inventoryUncertain ? [] : ctx.runtime?.inventory?.()?.items ?? []
const bedCarried = ctx => bag(ctx).find(row => row?.count > 0 && BED.test(row.name ?? ''))?.name ?? null
const playerSpawn = set => [0, 'player'].includes(set?.type) && !!set.position
const spawnAt = (set, bed) => playerSpawn(set) && [0, 'overworld'].includes(set.dimension) && Math.hypot(set.position.x - bed.x, set.position.y - bed.y, set.position.z - bed.z) <= 3

const wanted = (ctx, n) => !!n?.homeGate && ctx.runtime?.raw?.()?.dimension === 'overworld' && keepInventoryRule(ctx) === true

// The colour with the most wool carried or in the home's chests: { colour, carried, total } or null.
function bestWool (ctx) {
  const origin = ctx.shared?.playerHouse?.origin, by = new Map()
  const add = (row, carried) => {
    const colour = WOOL.exec(row?.name ?? '')?.[1]
    if (!colour || !(row.count > 0)) return
    const entry = by.get(colour) ?? { colour, carried: 0, total: 0 }
    entry.total += row.count; if (carried) entry.carried += row.count
    by.set(colour, entry)
  }
  for (const row of bag(ctx)) add(row, true)
  for (const [id, slots] of ctx.shared?.playerChestMemory?.seen ?? []) {
    const [x, y, z] = String(id).split(',').map(Number)
    if (origin && homeChest(origin, { x, y, z })) for (const row of slots ?? []) add(row, false)
  }
  return [...by.values()].sort((a, b) => b.carried - a.carried || b.total - a.total).find(entry => entry.total >= 3) ?? null
}
const woolAtHand = ctx => bestWool(ctx)?.total ?? Math.max(0, ...bag(ctx).map(row => WOOL.test(row?.name ?? '') ? row.count : 0))

// At home, before the walk: the bed for the gate, when its wool is at hand.
async function carry (ctx, n) {
  if (!wanted(ctx, n)) return null
  const state = stateOf(n), now = clock(ctx)
  if (state.bed || state.restUntil > now || bedCarried(ctx)) return null
  const origin = ctx.shared?.playerHouse?.origin, feet = ctx.getFeet?.()
  if (!origin || !feet || Math.hypot(feet.x - origin.x - 8, feet.z - origin.z - 8) > HOME_M) return null
  const wool = bestWool(ctx)
  if (!wool) return null
  // Its own steps' time only: other steps between two looks are not charged (30 s a gap at most).
  const watch = state.carry ??= { ms: 0, last: now }
  watch.ms += Math.min(GAP_MS, Math.max(0, now - watch.last)); watch.last = now
  if (watch.ms > CARRY_MS) {
    delete state.carry
    state.restUntil = now + REST_MS
    ctx.log?.('プレイヤーモード: ゲートの横に置くベッドを 5 分で用意できなかったため、ベッドなしで出発します（2 時間は作り直しません）')
    return null
  }
  if (!watch.said) { watch.said = true; ctx.log?.('プレイヤーモード: ネザーで倒れたときにゲートの横で起きられるよう、家の羊毛でベッドを 1 つ用意します') }
  // The wool by its own name first: the supplies read a chest for exact names, and 'wool' names no colour (it would
  // send the Bot to look for sheep with three white wool in the chest beside it).
  const got = wool.carried < 3 ? await ctx.supplies.acquire(`${wool.colour}_wool`, 3) : await ctx.supplies.acquire('bed', 1)
  return { ...pending(got?.reason ?? 'ゲートの横に置くベッドを用意しています。'), ...(got?.result ? { result: got.result } : {}) }
}

// One try is counted every TRY_GAP_MS at the most: the passes come every second or two.
function giveUp (ctx, state, why) {
  const now = clock(ctx)
  if (!(now - (state.triedAt ?? -Infinity) < TRY_GAP_MS)) { state.tries = (state.tries ?? 0) + 1; state.triedAt = now }
  if (state.tries < TRIES) return pending(why)
  state.tries = 0
  state.restUntil = clock(ctx) + REST_MS
  ctx.log?.(`プレイヤーモード: ゲートの横のベッドを使えるようにできませんでした（${why}）。2 時間はベッドなしでゲートをくぐります`)
  return null
}

// By the gate: the bed is set down and used once. `ports`: { preview(item, plan), place(item, plan) } (house-ports.js).
async function place (ctx, n, gate, { ports = null, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  if (!wanted(ctx, n) || !gate) return null
  const state = stateOf(n), now = clock(ctx), feet = ctx.getFeet?.()
  if (state.restUntil > now || !feet || flat(feet, gate) > NEAR_M) return null
  const getBlock = ctx.getBlock, use = ctx.operations?.interactions
  const read = p => getBlock(p.x, p.y, p.z)
  const isAir = p => { const b = read(p); return b?.known === true && (b.boundingBox === 'empty' || /^minecraft:(?:air|cave_air)$/.test(b.name ?? '')) && !/water|lava|portal|fire/.test(b.name ?? '') }
  const isFloor = p => { const b = read(p); return b?.known === true && b.boundingBox === 'block' && !/portal|obsidian|leaves|bed$/.test(b.name ?? '') }
  if (state.bed && read(state.bed)?.known === true && read(state.bed).name !== 'minecraft:bed') { delete state.bed; delete state.spawnAt }
  // Set, and no later notice names another place.
  if (state.bed && state.spawnAt && (!playerSpawn(ctx.shared.lastSpawnSet) || spawnAt(ctx.shared.lastSpawnSet, state.bed))) return null
  if (!state.bed) {
    const item = bedCarried(ctx)
    if (!item) return null
    ports ??= require('../house/house-ports').createHousePorts({ operations: ctx.operations, getBlock, getInventory: () => ctx.shared?.inventoryUncertain ? null : ctx.runtime.inventory(), disposed: ctx.cancelled })
    const nearby = [...walkableCells({ ...feet, y: feet.y + 1.62 }, getBlock).values()]
    const walked = p => nearby.some(q => q.x === p.x && q.y === p.y && q.z === p.z)
    const choices = nearby.filter(p => flat({ x: p.x + 0.5, z: p.z + 0.5 }, { x: gate.x + 0.5, z: gate.z + 0.5 }) >= MIN_M && flat({ x: p.x + 0.5, z: p.z + 0.5 }, { x: gate.x + 0.5, z: gate.z + 0.5 }) <= MAX_M &&
      Math.abs(p.y - gate.y) <= RISE_M && isFloor({ x: p.x, y: p.y - 1, z: p.z }) && isAir(p))
      .sort((a, b) => flat({ x: a.x + 0.5, z: a.z + 0.5 }, feet) - flat({ x: b.x + 0.5, z: b.z + 0.5 }, feet))
    // None from where the Bot stands: not a try, and the walk to the gate goes on (said once a minute).
    if (!choices.length) {
      if (!(now - (state.saidAt ?? -Infinity) < SAY_MS)) { state.saidAt = now; ctx.log?.(`プレイヤーモード: ゲートから ${MIN_M}〜${MAX_M}m に、ここから歩いて行けてベッドを置ける場所がまだ見えません（歩ける場所 ${nearby.length}）。ゲートへ進んでから探します`) }
      return null
    }
    // Three cells a pass, the next three on the next (a walk can take seconds).
    const offset = (state.cursor ?? 0) % Math.max(1, choices.length)
    state.cursor = offset + 3
    for (const foot of choices.slice(offset, offset + 3)) for (const [dx, dz] of DIRS) {
      if (ctx.cancelled?.()) return pending('ゲートの横にベッドを置く作業を中断しました。')
      const head = { x: foot.x + dx, y: foot.y, z: foot.z + dz }, stand = { x: foot.x - dx, y: foot.y, z: foot.z - dz }
      if (!walked(stand) || !isAir(head) || !isFloor({ x: head.x, y: head.y - 1, z: head.z })) continue
      if (!await ctx.hands.walk({ x: stand.x + 0.5, y: stand.y, z: stand.z + 0.5 }) || ctx.cancelled?.()) continue
      const plan = { position: foot, head, clicked: { ...foot, y: foot.y - 1 }, face: 1, alignFacing: true }
      if (!ports.preview(item, plan)) continue
      await ports.place(item, plan)
      if (read(foot)?.known === true && read(foot).name === 'minecraft:bed') {
        state.bed = foot; delete state.spawnAt; state.tries = 0
        ctx.log?.(`プレイヤーモード: ゲートの横 (${foot.x}, ${foot.y}, ${foot.z}) にベッドを置きました。ここを起きる場所にします`)
        return pending('ゲートの横にベッドを置きました。')
      }
      return giveUp(ctx, state, 'ベッドを置いた結果を受信できません')
    }
    return giveUp(ctx, state, `ゲートから ${MIN_M}〜${MAX_M}m に、ベッドを置ける平らな 2 マスが見つかりません（歩ける場所 ${nearby.length}・候補 ${choices.length}）`)
  }
  if (use.previewUseBed(state.bed)?.ready !== true) {
    for (const stand of bedStands(getBlock, state.bed).slice(0, 6)) {
      if (ctx.cancelled?.()) return pending('ゲートの横のベッドへ向かう途中で中断しました。')
      if (await ctx.hands.walk(stand) && use.previewUseBed(state.bed)?.ready === true) break
    }
  }
  if (ctx.cancelled?.()) return pending('ゲートの横のベッドを使う前に中断しました。')
  const before = Date.now()
  try { await use.useBed(state.bed) } catch { /* judged by the notice below */ }
  const noticed = () => ctx.shared.lastSpawnSet?.at >= before && spawnAt(ctx.shared.lastSpawnSet, state.bed)
  for (let i = 0; i < 24 && !ctx.cancelled?.() && !noticed(); i++) await sleep(150)
  if (!ctx.cancelled?.()) { try { await use.wakeBed?.(state.bed) } catch { /* not asleep */ } }
  if (noticed()) {
    state.spawnAt = ctx.shared.lastSpawnSet.at; state.tries = 0
    ctx.log?.(`プレイヤーモード: 起きる場所をゲートの横のベッド (${state.bed.x}, ${state.bed.y}, ${state.bed.z}) にしました（サーバーの通知で確認）。ネザーで倒れてもここから入り直します`)
    return pending('起きる場所をゲートの横のベッドにしました。')
  }
  return giveUp(ctx, state, '起きる場所の通知が届きません')
}

module.exports = { carry, place, woolAtHand, wanted, NEAR_M, MIN_M, MAX_M, RISE_M, TRIES, TRY_GAP_MS, REST_MS, CARRY_MS }
