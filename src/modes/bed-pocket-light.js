'use strict'

// The closed pockets of air under and round the house bed are lit by day, one torch in a window each
// (light/bed-pocket.js): no monster spawns there where the bed's check counts it, and none is kept there out of reach.
//
// - When: on the overworld, by day (received time before LATEST), within NEAR_M of the bed and LEVEL_M up or down, while
//   a pocket with a dark cell is found (looked for again every LOOK_MS) and no window of it rests. The caller keeps it
//   out of the mine, the night's pit and fights.
// - The window: natural ground or cobblestone, never a block of the house or its plot's ground (safety/house-protection.js,
//   the plot's fill and rim included) nor of the mine's shaft. It is written in the expedition record before it is
//   opened (record.bedPocket.open), so a restart between the opening and the torch finds it: a window left open gets
//   its torch first. A window whose torch was not received after TRIES tries is closed again with cobblestone; a window
//   that could not be reached or opened rests for REST_MS.
// - Torches: one carried; with none, one batch made of carried coal or charcoal and a stick (as the surface lighting).
// - Counts only what the server sent: the window as received air, the torch as the received torch block.
const { findPockets, windowsFor, standsFor } = require('./light/bed-pocket')
const { createTorchPorts } = require('./player-torch-ports')
const { planTorchRestock } = require('./player-torch-supply')
const { bedOf } = require('./house/house-spawn')
const { houseDuty } = require('./house/house-repair')
const { dayPhase } = require('../travel/night-stop')

const TORCH = 'minecraft:torch', FILL = ['minecraft:cobblestone', 'minecraft:cobbled_deepslate', 'minecraft:dirt']
const NEAR_M = 24, LEVEL_M = 12, LATEST = 10500, LOOK_MS = 60000, AGAIN_MS = 1500, REST_MS = 30 * 60000, NO_TORCH_MS = 60000, TRIES = 3, WALK_M = 14
const key = p => `${p.x},${p.y},${p.z}`
const count = (inventory, name) => (inventory?.items ?? []).filter(item => item?.name === name && item.count > 0).reduce((sum, item) => sum + item.count, 0)
const airy = b => b?.known === true && /^minecraft:(?:air|cave_air|void_air)$/.test(b.name ?? '') && !b.extra?.length

// The blocks the Bot may open for a window: natural ground or its own cobblestone, outside the house and its plot's
// ground and outside the mine's shaft.
function cutRule (ctx, record) {
  const { ground } = require('./house/waterguard-site')
  const overlay = require('../safety/house-protection').createHouseProtection(() => ctx.shared?.playerHouse ?? null)
  const plan = record?.early?.mine?.branch?.plan
  const shaft = plan ? require('./mining/mine-location').reservedShaftCell : null
  return (at, block) => ground(block) && overlay(block, at.x, at.y, at.z)?.houseBlock !== true && !(shaft && shaft(plan, at))
}

async function lightBedPockets (ctx, record = ctx.memory, { now = Date.now } = {}) {
  const shared = ctx.shared, state = shared.bedPocketLight ??= { nextAt: 0, lookAt: 0, found: null, rested: new Map() }
  if (now() < state.nextAt) return null
  state.nextAt = now() + AGAIN_MS
  if (ctx.runtime?.raw?.()?.dimension !== 'overworld') return null
  const house = shared.playerHouse, bed = house?.origin && houseDuty(house) !== 'build' ? bedOf(house.origin) : null, feet = ctx.getFeet?.()
  if (!bed || !feet || Math.hypot(feet.x - bed.x - 0.5, feet.z - bed.z - 0.5) > NEAR_M || Math.abs(feet.y - bed.y) > LEVEL_M) return null
  // Inside the house the way out is the door routine's (as the surface lighting): the windows are all outside it.
  if (require('./house/house-exit').inside(house.origin, feet)) return null
  const phase = dayPhase(ctx.runtime.travel?.()?.travelClock?.())
  if (!phase.known || phase.dayTime >= LATEST) return null
  const inventory = ctx.runtime.inventory?.()
  if (inventory?.known !== true || inventory.uncertain || shared.inventoryUncertain) return null
  const rest = ms => { state.nextAt = now() + ms; return null }
  const memo = record.bedPocket ??= { open: [] }
  memo.open = (memo.open ?? []).filter(w => [w?.x, w?.y, w?.z].every(Number.isSafeInteger))
  const torchPorts = () => createTorchPorts({ operations: ctx.operations, getBlock: ctx.getBlock, getInventory: () => ctx.runtime.inventory(), disposed: ctx.cancelled })

  // A torch to set, or one batch made of what is carried.
  if (count(inventory, TORCH) < 1) {
    if (!memo.open.length && !(state.found ?? []).length && now() < state.lookAt) return null
    const plan = planTorchRestock(inventory, { target: 4, keepCoal: 0, keepSticks: 0 })
    const output = plan.action === 'craft_torch' ? TORCH : plan.action === 'craft_sticks' ? 'minecraft:stick' : null
    if (!output) return rest(NO_TORCH_MS)
    if (!memo.open.length) { state.found = findPockets(ctx.getBlock, bed); state.lookAt = now() + LOOK_MS; if (!state.found.length) return null }
    const made = await torchPorts().craft(output)
    if (!made) return rest(NO_TORCH_MS)
    return { phase: 'working', reason: output === TORCH ? 'ベッドの近くの空洞を照らす松明を作りました。' : 'ベッドの近くの空洞を照らす松明の棒を作りました。' }
  }

  // The window to work on: one left open first, else the best of the first pocket that does not rest.
  let choice = null, pocket = null
  const left = memo.open[0]
  if (left && (state.rested.get(key(left)) ?? 0) > now()) return rest(Math.min(LOOK_MS, state.rested.get(key(left)) - now()))
  if (left) {
    const block = ctx.getBlock(left.x, left.y, left.z)
    if (block?.known === true && !airy(block)) { memo.open.shift(); await ctx.saveMine?.(); return { phase: 'working', reason: 'ベッドの近くの空洞の窓を確かめました。' } }
    if (block?.known !== true) return rest(5000)
    choice = { window: { x: left.x, y: left.y, z: left.z }, below: { x: left.x, y: left.y - 1, z: left.z }, outside: (left.outside ?? []).filter(c => [c?.x, c?.y, c?.z].every(Number.isSafeInteger)), left }
  } else {
    if (!state.found || now() >= state.lookAt) { state.found = findPockets(ctx.getBlock, bed); state.lookAt = now() + LOOK_MS }
    const found = state.found, view = found.view
    if (!found.length || !view) return rest(LOOK_MS)
    const mayCut = cutRule(ctx, record)
    for (const candidate of found) {
      const ways = windowsFor(ctx.getBlock, candidate, view, { mayCut }).filter(w => (state.rested.get(key(w.window)) ?? 0) <= now())
      if (ways.length) { pocket = candidate; choice = ways[0]; break }
    }
    if (!choice) return rest(LOOK_MS)
  }
  const where = `(${choice.window.x}, ${choice.window.y}, ${choice.window.z})`
  const miss = (why, ms = REST_MS) => { state.rested.set(key(choice.window), now() + ms); state.lookAt = 0; ctx.log?.(`プレイヤーモード: ベッドの近くの空洞の窓 ${where}: ${why}`); return { phase: 'working', reason: `ベッドの近くの空洞の窓 ${where} を後で試します（${why}）。` } }

  // A stand that sees the window and its floor.
  const view = pocket ? state.found.view : require('./light/bed-pocket').createView(ctx.getBlock, bed)
  if (!choice.outside.length) choice.outside = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1]].map(([dx, dy, dz]) => ({ x: choice.window.x + dx, y: choice.window.y + dy, z: choice.window.z + dz })).filter(c => airy(ctx.getBlock(c.x, c.y, c.z)))
  const stands = standsFor(ctx.getBlock, choice, view, ctx.getFeet() ?? feet).slice(0, 4)
  if (!stands.length) return miss('立って開けられる場所がありません')
  let stood = false
  for (const stand of stands) {
    if (ctx.cancelled()) return null
    const goal = { x: stand.x + 0.5, y: stand.y, z: stand.z + 0.5 }, here = ctx.getFeet() ?? feet
    if (Math.hypot(goal.x - here.x, goal.z - here.z) > WALK_M) await ctx.hands?.approach?.(goal, 3)
    if (ctx.cancelled()) return null
    try { await ctx.hands?.walk?.(goal) } catch { /* The next stand. */ }
    const after = ctx.getFeet()
    if (after && Math.floor(after.x) === stand.x && Math.floor(after.z) === stand.z && Math.abs(after.y - stand.y) < 0.6) { stood = true; break }
  }
  if (!stood) return ctx.cancelled() ? null : miss('立つ場所へ行けませんでした', 5 * 60000)

  // Opened: received air in the window, written down before.
  if (!airy(ctx.getBlock(choice.window.x, choice.window.y, choice.window.z))) {
    const block = ctx.getBlock(choice.window.x, choice.window.y, choice.window.z)
    const target = { ...choice.window, expectedName: block?.name }
    if (!ctx.hands?.canMine?.(target)) return miss(`掘れません（${ctx.hands?.reason?.(target) ?? '採掘の確認で断られました'}）`)
    memo.open.unshift({ ...choice.window, outside: choice.outside, at: now(), tries: 0 })
    await ctx.saveMine?.()
    if (!await ctx.hands.mine(target) || !airy(ctx.getBlock(choice.window.x, choice.window.y, choice.window.z))) {
      // Still the block it was: nothing was opened. Otherwise the window stays written down for its torch.
      const still = ctx.getBlock(choice.window.x, choice.window.y, choice.window.z)
      if (still?.known === true && !airy(still)) { memo.open.shift(); await ctx.saveMine?.() }
      return ctx.cancelled() ? null : miss(`開けられませんでした（${ctx.hands?.why?.() ?? '受信した空気になりません'}）`)
    }
    ctx.log?.(`プレイヤーモード: ベッドの近くの閉じた空洞に窓 ${where} を開けました（湧く場所 ${pocket?.dark?.length ?? '?'} マス・${pocket?.cells?.length ?? '?'} マスの空洞）`)
  }
  const open = memo.open.find(w => key(w) === key(choice.window)) ?? (memo.open.unshift({ ...choice.window, outside: choice.outside, at: now(), tries: 0 }), memo.open[0])

  // The torch in the window.
  if (await torchPorts().place(choice.window)) {
    memo.open = memo.open.filter(w => key(w) !== key(choice.window))
    await ctx.saveMine?.()
    state.lookAt = 0
    ctx.log?.(`プレイヤーモード: ベッドの近くの閉じた空洞を、窓 ${where} の松明で照らしました（松明 ${count(ctx.runtime.inventory(), TORCH)} 本）`)
    return { phase: 'working', reason: `ベッドの近くの閉じた空洞を松明で照らしました ${where}。` }
  }
  open.tries = (open.tries ?? 0) + 1
  if (open.tries < TRIES) { await ctx.saveMine?.(); return miss(`松明を置けませんでした（${open.tries}/${TRIES} 回目）`, 60000) }
  // Closed again: the pocket is as it was, and another window is tried.
  const filler = (ctx.runtime.inventory()?.items ?? []).find(item => FILL.includes(item?.name) && item.count > 0 && item.slot <= 8) ?? (ctx.runtime.inventory()?.items ?? []).find(item => FILL.includes(item?.name) && item.count > 0)
  let closed = false
  if (filler) {
    try {
      if (filler.slot > 8) await ctx.operations.inventory.equip(filler.slot)
      const held = (ctx.runtime.inventory()?.items ?? []).find(item => item?.name === filler.name && item.count > 0 && item.slot <= 8)
      if (held) await ctx.operations.interactions.placeBlock({ position: choice.window, slot: held.slot, face: 1 })
    } catch { /* Seen below. */ }
    const end = now() + 5000
    while (now() < end && !ctx.cancelled() && airy(ctx.getBlock(choice.window.x, choice.window.y, choice.window.z))) await new Promise(resolve => setTimeout(resolve, 200))
    closed = !airy(ctx.getBlock(choice.window.x, choice.window.y, choice.window.z))
  }
  if (closed) { memo.open = memo.open.filter(w => key(w) !== key(choice.window)); await ctx.saveMine?.() }
  return miss(closed ? `松明を ${TRIES} 回置けなかったため、窓を閉じました` : `松明を ${TRIES} 回置けず、窓も閉じられませんでした`)
}

module.exports = { lightBedPockets, cutRule, NEAR_M, LATEST }
