'use strict'

// From the gate into the tunnel: one fixed mouth, walked to at once, with the fight's turn for that walk.
//
// The stairs up to the tunnel begin 3.6 m from the gate, and the record by the gate holds four stairs side by side
// and an old one going down. Each step chose its way anew from the cell the Bot stood on; knocked about by magma
// cubes it chose 「掘ってある地下通路（1934, 73, 1463）へつなぐ道」 and 「掘ってある地下通路を進みます」 in turn,
// three turns made the tunnel dig on from where it stood (「5 分はここ（1933, 73, 1455）から先を掘って進みます」), and
// it dug new stairs beside the portal among the cubes and a ghast until it burned: in at 09:56:05, dead 09:56:34
// (live 2026-12-10 JST). 09:44 the same three metres cost 14 of 20 health.
//
// The mouth is the dug feet cell nearest the gate, on the gate's level, from which the dug way leads on; it is kept
// (`nether.gateMouth`) so every trip takes the same one. Within ZONE_M of the gate and not yet on the dug way, the
// Bot walks to it and nothing else is chosen; the fight stands down for that walk (fight-yield.js) and has its turn
// back at once when the walk is refused. Refused TRIES times, the older rules choose for REST_MS and the mouth is
// looked for again.
const { feetCells, trunkWay } = require('./tunnel-trunk')
const { key } = require('./tunnel-cells')
const turn = require('./fight-yield')

const ZONE_M = 8
const LEVELS = 2
const YIELD_MS = 3000
const TRIES = 3
const REST_MS = 60000
const CHOICES = 12
const LOOP_MS = 30000
const LOOP_WALKS = 4
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)

function mouthOf (nether, dug, left) {
  const gate = nether?.gate
  if (!gate || !(dug instanceof Set)) return null
  const kept = nether.gateMouth
  if (kept && dug.has(key(kept)) && dug.has(key({ x: kept.x, y: kept.y + 1, z: kept.z }))) return kept
  const near = [...feetCells(dug).values()]
    .filter(p => Math.abs(p.y - gate.y) <= LEVELS && flat(p, gate) <= ZONE_M)
    .sort((a, b) => flat(a, gate) - flat(b, gate)).slice(0, CHOICES)
  const found = near.find(p => trunkWay(dug, p, left).length > 0) ?? null
  if (found) nether.gateMouth = { x: found.x, y: found.y, z: found.z }; else delete nether.gateMouth
  return found
}

// → a pending result while the Bot is on its way to the mouth, or null (not by the gate, on the dug way, no mouth).
async function toMouth (ctx, nether, at, dug, left, { walk, pending, now = Date.now() } = {}) {
  const gate = nether?.gate
  if (!gate || flat(at, gate) > ZONE_M || Math.abs(at.y - gate.y) > LEVELS) return null
  const state = (ctx.shared ??= {}).netherGateMouth ??= {}
  if (now < (state.restUntil ?? 0)) return null
  const mouth = mouthOf(nether, dug, left)
  if (!mouth || key(mouth) === key(at)) return null
  if (dug.has(key(at)) && trunkWay(dug, at, left).length > 0) return null
  // Brought back to the mouth again and again, the step after it taking the Bot off it each time: the older rules
  // choose for REST_MS. Live 2026-12-11 11:17:54-11:20:07 JST the walk to the mouth and 「…岩の高い所へ上る階段を掘ります」
  // alternated every 1.6 s, 81 rounds, until a magma cube fight moved the Bot.
  state.walks = [...(state.walks ?? []).filter(t => now - t < LOOP_MS), now]
  if (state.walks.length > LOOP_WALKS) {
    delete state.walks
    state.restUntil = now + REST_MS
    ctx.log?.(`プレイヤーモード: ゲートから地下通路の入口（${mouth.x}, ${mouth.y}, ${mouth.z}）へ ${LOOP_WALKS} 回戻されたため、${Math.round(REST_MS / 1000)} 秒はこれまでの決まりで道を選びます`)
    return null
  }
  turn.give(ctx.shared, YIELD_MS, now)
  let went = false
  try { went = await walk(mouth) } finally { if (!went) turn.back(ctx.shared) }
  if (went) { delete state.tries; return pending(`ゲートから地下通路の入口（${mouth.x}, ${mouth.y}, ${mouth.z}）へ入ります`) }
  state.tries = (state.tries ?? 0) + 1
  if (state.tries < TRIES) return pending('ゲートから地下通路の入口へ向かいます')
  delete state.tries
  state.restUntil = now + REST_MS
  delete nether.gateMouth
  ctx.log?.(`プレイヤーモード: ゲートから地下通路の入口（${mouth.x}, ${mouth.y}, ${mouth.z}）へ ${TRIES} 回歩けなかったため、${Math.round(REST_MS / 1000)} 秒はこれまでの決まりで道を選びます`)
  return null
}

module.exports = { toMouth, mouthOf, ZONE_M, YIELD_MS, TRIES, REST_MS, LOOP_WALKS }
