'use strict'

// What a recorded chest holds is taken before it is made, mined or gathered again.
//
// Owner rule, 2026-12-02 01:33 JST: 「必要なアイテムは基本的に作る前に全チェストにあるかどうかをまずチェックして、
// あればそこから使ってください」. The supplies made every missing thing from what was in the bag and went out for its
// materials, while the chests held it: only iron by the house was looked for (dragon-stored-iron.js) and the mine's
// own room for the mine (mine-stock.js). The chest memory (player-chest-index.js) says what every opened chest held
// when it was last read; the chest itself is opened again to take from it.
//
// Which chests: the large chests of the home from up to HOME_REACH_M away (the way home is the house's own), and
// any other recorded large chest within NEAR_M at about the Bot's height (the supplies' short approach). Inside the
// mine only the near ones: the mine's room is read by the mine, and the way out and back is not worth a stick.
// A chest must hold a quarter of what is missing, or the walk brings a part and the rest is made anyway.
// A chest that was looked into LOOKS times and gave nothing rests for REST_MS, as does one the walk did not reach in
// WALK_MS. One look is not enough: the first look beside it only opens and reads the chest (`bank` answers pending), and
// resting it then left 49-58 cobblestone in the house chest while the Bot dug stone for half an hour (live 2026-12-05
// 01:24 and 02:06 JST, 「前回そこで増えなかった … 持ち物 3、前回 3」 with no take ever tried).
const { matches, bare } = require('./dragon-supply-kit')

const HOME_M = 48, HOME_REACH_M = 128, NEAR_M = 32, NEAR_DY = 6, BESIDE_M = 5
const REST_MS = 10 * 60000, WALK_MS = 4 * 60000, LOOKS = 4
// Not a thing: the water is filled at a source.
// Food is taken as any other thing (`food`: cooked, `raw_food`: meat for the furnace; dragon-supply-kit.js `matches`).
// It was skipped until 2026-12-09: the Bot banked its raw meat with every full bag and never took any back, and stood
// at 「food 0/6 ← log 0/2」 with nothing to eat, fishing and hunting among zombies, while the home's chests held nine
// raw meat and seven coal (live 2026-12-09 10:15-10:35 JST, hunger 12; food-stock.js).
const SKIPPED = new Set(['water_bucket'])

// A chest of the home: the ones the supplies take from over the house's own way (HOME_M of its origin, on its floors).
const { homeChest } = require('./stock-count')

function storedItems (shared, name, feet, missing = 1, { inMine = false, maxHomeDistance = HOME_REACH_M, minCount = null, allowSingle = false, reserved = null } = {}) {
  const memory = shared?.playerChestMemory, item = bare(name)
  if (!memory || !feet || SKIPPED.has(item) || !(missing > 0)) return []
  try { memory.ensure?.() } catch { /* read back on the next look */ }
  const origin = shared.playerHouse?.origin ?? null, out = []
  const minNeeded = minCount == null ? Math.ceil(missing / 4) : minCount
  for (const [key, slots] of memory.seen ?? []) {
    const [x, y, z] = String(key).split(',').map(Number)
    // By default the supplies read a chest as a large one (54 slots received); single chests (27) are opt-in.
    const validSlots = Array.isArray(slots) && (slots.length === 54 || (allowSingle && slots.length === 27))
    if (![x, y, z].every(Number.isFinite) || !validSlots) continue
    const count = slots.filter(slot => matches(item, slot)).reduce((sum, slot) => sum + slot.count, 0) - (reserved?.({ x, y, z }) ?? 0)
    if (count < minNeeded) continue
    const distance = Math.hypot(x + 0.5 - feet.x, z + 0.5 - feet.z)
    const home = homeChest(origin, { x, y, z })
    const near = distance <= NEAR_M && Math.abs(y - feet.y) <= NEAR_DY
    if (!near && !(home && !inMine && distance <= maxHomeDistance)) continue
    out.push({ pos: { x, y, z }, name: item, count, home, distance, single: slots.length !== 54 })
  }
  // Enough in one chest before the nearest: one walk, not two.
  return out.sort((a, b) => (b.count >= missing) - (a.count >= missing) || a.distance - b.distance)
}

const keyOf = entry => `${entry.pos.x},${entry.pos.y},${entry.pos.z}:${entry.name}`

// The chest to take from now, or null. `have` counts the bag.
// `homeShut(pos)`: the house's door cannot be opened now and this chest stands behind it (house/door-button-need.js).
function nextStored (shared, name, feet, missing, { inMine = false, have = 0, now = Date.now(), maxHomeDistance = HOME_REACH_M, minCount = null, allowSingle = false, homeShut = null, hasRoom = false, reserved = null } = {}) {
  const tried = shared.dragonStoredTried ??= {}
  // The home's chests share one way home: when the walk to one of them did not get there, the others rest as long.
  // Live 2026-12-09 08:43-08:51 JST: after (15336, 79, 11513) was not reached, (15335, 79, 11513) beside it was walked to
  // for another four minutes from the same pond, and the furnace was never made from what the Bot carried.
  const away = shared.dragonStoredHomeAway?.[bare(name)]
  for (const entry of storedItems(shared, name, feet, missing, { inMine, maxHomeDistance, minCount, allowSingle, reserved })) {
    if (homeShut?.(entry.pos)) continue
    if (entry.home && away != null && now - away < REST_MS) continue
    const last = tried[keyOf(entry)]
    // A full bag says nothing about the chest. Grant a fresh look once
    // a free main slot is received, not on an unconfirmed deposit.
    if (last?.full && hasRoom) return entry
    if (last?.at != null && now - last.at < REST_MS && have <= last.held && (last.looks == null || last.looks >= LOOKS)) continue
    return entry
  }
  return null
}

// A look beside the chest: the count held now, to see whether the next look gained anything.
function markStored (shared, entry, have, now = Date.now(), full = false) {
  const tried = shared.dragonStoredTried ??= {}, last = tried[keyOf(entry)]
  if (last?.at == null || now - last.at >= REST_MS || have > last.held || last.looks == null || last.full === true && !full) tried[keyOf(entry)] = { at: now, held: have, looks: 1, full }
  else last.looks++
  if (full) tried[keyOf(entry)].full = true
}

// The walk to a chest that is not beside: true while it may go on, false once it took WALK_MS (the chest then rests).
// Only the time the walk was the step counts, STEP_GAP_MS at most between two looks: the clock ran on while the
// Bot did something else. Live 2026-12-09 JST: the walk for iron_leggings began at 15:00:06, the food step took
// over from 15:02 to 15:08, and the next look at 15:08:32 called the chest 20 m away not reached; the Bot then
// set out to mine seven iron for leggings that lay in that chest.
const STEP_GAP_MS = 60000
function walking (shared, entry, have, now = Date.now()) {
  const tried = shared.dragonStoredTried ??= {}, key = keyOf(entry), last = tried[key]
  if (last?.since == null || now - (last.seen ?? last.since) >= REST_MS) { tried[key] = { since: now, seen: now, spent: 0 }; return true }
  last.spent = (last.spent ?? 0) + Math.min(STEP_GAP_MS, Math.max(0, now - (last.seen ?? last.since)))
  last.seen = now
  if (last.spent < WALK_MS) return true
  tried[key] = { at: now, held: have }
  return false
}

// One step of taking `name` up to `target` from a recorded chest: a result of the supplies while a chest is being
// walked to or taken from, null when no chest has it (the supplies then make it as before).
// `held(name)` counts the bag, `bank(pos, item, amount, take)` is the supplies' own chest step.
async function takeStored (ctx, name, target, { held, bank, takeAny = null, pending, inMine = false, approachHome = null, allowFarHome = false, allowSingle = false, nearOnly = false } = {}) {
  if (ctx.runtime?.raw?.()?.dimension !== 'overworld' || ctx.cancelled?.()) return null
  const feet = ctx.getFeet?.(), have = held(name), now = (ctx.now ?? Date.now)()
  if (!feet || !(have < target)) return null
  const homeShut = require('./house/door-button-need').behindShutDoor(ctx)
  const used = ctx.shared.inventoryUncertain ? null : require('./mining/mine-carry').occupied(ctx.runtime.inventory?.())
  const hasRoom = used != null && used < 36
  const reserved = require('./dragon-reserve-seen').foodFloor(ctx, name, have)
  let entry = nextStored(ctx.shared, name, feet, target - have, { inMine, have, now, homeShut, hasRoom, reserved })
  if (!entry && (allowFarHome || allowSingle)) {
    entry = nextStored(ctx.shared, name, feet, target - have, {
      inMine, have, now, homeShut, hasRoom, reserved,
      maxHomeDistance: allowFarHome ? Infinity : HOME_REACH_M,
      minCount: allowFarHome ? 1 : null,
      allowSingle
    })
  }
  // What the bag can make in one craft is not walked for (craft-at-hand.js): only a chest near the Bot is used.
  if (nearOnly && entry && entry.distance > NEAR_M) return null
  if (!entry && homeShut) return null
  if (!entry) {
    // Why a recorded chest that holds it was passed over, once a minute: with 58 cobblestone in the house chest the Bot
    // walked the house for surface stone, and the log said nothing of the chest (live 2026-12-05 01:24-01:32 JST).
    const resting = storedItems(ctx.shared, name, feet, target - have, {
      inMine, reserved,
      maxHomeDistance: allowFarHome ? Infinity : HOME_REACH_M,
      minCount: allowFarHome ? 1 : null,
      allowSingle
    })[0]
    const tried = resting && ctx.shared.dragonStoredTried?.[keyOf(resting)]
    if (resting && now - (ctx.shared.dragonStoredRestSaid ?? 0) >= 60000) {
      ctx.shared.dragonStoredRestSaid = now
      const left = tried?.at != null ? Math.max(0, Math.ceil((REST_MS - (now - tried.at)) / 60000)) : null
      ctx.log?.(`プレイヤーモード: ${resting.name} は記録済みのチェスト (${resting.pos.x}, ${resting.pos.y}, ${resting.pos.z}) に ${resting.count} 個ありますが、前回そこで増えなかった（または着けなかった）ため${left != null ? `あと約${left}分` : ''}ほかの方法で用意します（持ち物 ${have}、前回 ${tried?.held ?? '?'}）`)
    }
    return null
  }
  const { x, y, z } = entry.pos, said = ctx.shared.dragonStoredSaid
  if (said !== keyOf(entry)) {
    ctx.shared.dragonStoredSaid = keyOf(entry)
    ctx.log?.(`プレイヤーモード: ${entry.name} は記録済みのチェスト (${x}, ${y}, ${z}) に ${entry.count} 個あるため、作る前にそこから取り出します（不足 ${target - have}）`)
  }
  const beside = at => !!at && Math.hypot(at.x - x - 0.5, at.y - y, at.z - z - 0.5) <= BESIDE_M
  if (entry.home && !beside(feet)) {
    if (!walking(ctx.shared, entry, have, now)) {
      ;(ctx.shared.dragonStoredHomeAway ??= {})[entry.name] = now
      ctx.log?.(`プレイヤーモード: チェスト (${x}, ${y}, ${z}) へ着けないため、${entry.name} はほかの方法で用意します`)
      return null
    }
    // The parent smelt may walk back to the furnace on its next look.
    // Use the reached chest in this look, still requiring its fresh contents.
    ctx.activity?.(`本拠点のチェストへ ${entry.name} を取りに戻っています（手持ち${have}個）。`)
    const reached = await (approachHome ?? require('./dragon-early-home').approachHome)(ctx, entry.pos, { open: true })
    if (!reached || ctx.cancelled?.() || ctx.shared.inventoryUncertain || !beside(ctx.getFeet()) || held(name) !== have) {
      return pending(`${entry.name} を記録済みのチェスト (${x}, ${y}, ${z}) へ取りに向かっています。`)
    }
  }
  markStored(ctx.shared, entry, have, now, used === 36)
  const takeCount = Math.min(entry.count, target - have)
  const taken = entry.single && typeof takeAny === 'function'
    ? await takeAny(entry.pos, entry.name, takeCount)
    : await bank(entry.pos, entry.name, have + takeCount, true)
  return taken?.done ? pending(`${entry.name} をチェストから取り出しました。`) : taken
}

module.exports = { storedItems, nextStored, markStored, takeStored, HOME_M, HOME_REACH_M, NEAR_M, REST_MS, WALK_MS, STEP_GAP_MS, LOOKS, homeChest }
