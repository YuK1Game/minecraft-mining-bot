'use strict'

// The last answer to a standstill (standstill-response.js): stand somewhere else.
//
// A step that answers the same thing from the same spot reads the same footing, the same lines of sight and the
// same received terrain every time (「整地する地面への足場と視線を確認します」 at (15318, 73, 11507) and
// 「17×17の拠点と外周を置ける、受信済みの空いた地盤を確認します」 at (15319, 79, 11495), live 2026-11-29 19:38-22:38 JST:
// nine and four minutes, the answer and the feet unchanged). A player who cannot reach something steps to the side
// and looks again. The watcher asks for that (`request`), and the expedition's next step does it before its work
// (`standAside`): one ordinary walk, over received ground it can already stand on, a few blocks away, in a
// heading that turns with every request.
//
// It is never done where standing is the point or the walk is the danger: while health is waited for, under an
// enemy's eyes, inside the branch mine (its own shaft is the way there, dragon-mine-exit.js) or outside the overworld.
const NEAR_M = 4, FAR_M = 10, STEP_Y = 2, TTL_MS = 90000
const HEADINGS = [[1, 0], [0, 1], [-1, 0], [0, -1]]
const AIR = /^minecraft:(?:air|cave_air)$/
const REASON = '同じ場所で進まないため、立つ場所を変えて確認し直します。'

// The heading turns with every request ever made, not with the requests of one standstill: a Bot that walked aside,
// came back and stood again would otherwise be sent the same way each time (live 2026-11-29 23:01 and 23:03 JST:
// twice 「1 回目」 to (15337, 78, 11518)).
function request (shared, { reason = null, now = Date.now } = {}) {
  const turn = shared.standstillAsideTurns = (Number(shared.standstillAsideTurns) || 0) + 1
  shared.standstillAside = { at: now(), turn, reason: reason == null ? null : String(reason).slice(0, 80) }
  return true
}

// cells: the cells the Bot can walk to from where it stands (player-drops.js `walkableCells`). The one farthest
// along this turn's heading among those NEAR_M to FAR_M away, in plain air; any heading where that one has none.
function asideTarget ({ cells, feet, turn = 1, getBlock = null }) {
  if (!cells || !feet || ![feet.x, feet.y, feet.z].every(Number.isFinite)) return null
  const dry = cell => typeof getBlock !== 'function' || [0, 1].every(up => { const b = getBlock(cell.x, cell.y + up, cell.z); return b?.known === true && AIR.test(b.name ?? '') })
  const rows = []
  for (const cell of cells.values ? cells.values() : cells) {
    const dx = cell.x + 0.5 - feet.x, dz = cell.z + 0.5 - feet.z, far = Math.hypot(dx, dz)
    if (far < NEAR_M || far > FAR_M || Math.abs(cell.y - feet.y) > STEP_Y || !dry(cell)) continue
    rows.push({ cell, dx, dz, far })
  }
  if (!rows.length) return null
  for (let i = 0; i < HEADINGS.length; i++) {
    const [hx, hz] = HEADINGS[(turn - 1 + i) % HEADINGS.length]
    let best = null
    for (const row of rows) { const along = row.dx * hx + row.dz * hz; if (along >= NEAR_M && (!best || along > best.along)) best = { ...row, along } }
    if (best) return { x: best.cell.x, y: best.cell.y, z: best.cell.z }
  }
  const any = rows.sort((a, b) => b.far - a.far)[0].cell
  return { x: any.x, y: any.y, z: any.z }
}

// One look by the expedition's step. allowed: false where the walk must not be made now (the request then stays
// until it is too old). Returns the step's answer when the Bot walked, null otherwise.
async function standAside (ctx, { allowed = true, now = Date.now } = {}) {
  const asked = ctx.shared?.standstillAside
  if (!asked) return null
  if (now() - Number(asked.at) > TTL_MS) { delete ctx.shared.standstillAside; return null }
  if (!allowed || ctx.cancelled?.()) return null
  delete ctx.shared.standstillAside
  const feet = ctx.getFeet?.()
  const target = asideTarget({ cells: ctx.cells?.(), feet, turn: asked.turn, getBlock: (x, y, z) => ctx.getBlock(x, y, z) })
  if (!target) { ctx.log?.('立ち止まり対応: 歩いて移れる受信済みの足場が近くにないため、立つ場所は変えません'); return null }
  ctx.log?.(`立ち止まり対応: 同じ場所で進まないため、(${target.x}, ${target.y}, ${target.z}) へ立つ場所を変えます（${asked.turn} 回目${asked.reason ? '・' + asked.reason : ''}）`)
  let walked = false
  try { walked = await ctx.walk({ x: target.x + 0.5, y: target.y, z: target.z + 0.5 }) !== false } catch { walked = false }
  if (ctx.cancelled?.()) return null
  // A walk that ended short of its cell has still left the spot.
  const at = ctx.getFeet?.()
  if (!walked && at && feet && Math.hypot(at.x - feet.x, at.z - feet.z) >= 2) walked = true
  if (!walked) { ctx.log?.('立ち止まり対応: 立つ場所を変える歩行は成立しませんでした'); return null }
  return { phase: 'working', reason: REASON }
}

module.exports = { request, asideTarget, standAside, NEAR_M, FAR_M, TTL_MS, REASON }
