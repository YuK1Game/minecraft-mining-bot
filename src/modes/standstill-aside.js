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
function request (shared, { reason = null, now = Date.now, leaveChunk = false } = {}) {
  const turn = shared.standstillAsideTurns = (Number(shared.standstillAsideTurns) || 0) + 1
  shared.standstillAside = { at: now(), turn, ...(leaveChunk ? { leaveChunk } : {}), reason: reason == null ? null : String(reason).slice(0, 80) }
  return true
}

// cells: the cells the Bot can walk to from where it stands (player-drops.js `walkableCells`). The one farthest
// along this turn's heading among those NEAR_M to FAR_M away, in plain air; any heading where that one has none.
function asideTarget ({ cells, feet, turn = 1, getBlock = null, leaveChunk = false }) {
  if (!cells || !feet || ![feet.x, feet.y, feet.z].every(Number.isFinite)) return null
  const dry = cell => typeof getBlock !== 'function' || [0, 1].every(up => { const b = getBlock(cell.x, cell.y + up, cell.z); return b?.known === true && AIR.test(b.name ?? '') })
  let rows = []
  for (const cell of cells.values ? cells.values() : cells) {
    const dx = cell.x + 0.5 - feet.x, dz = cell.z + 0.5 - feet.z, far = Math.hypot(dx, dz)
    if (far < NEAR_M || far > FAR_M || Math.abs(cell.y - feet.y) > STEP_Y || !dry(cell)) continue
    rows.push({ cell, dx, dz, far })
  }
  if (!rows.length) return null
  // Only rank existing safe candidates. A trip spent in the current chunk
  // cannot restart if the ordinary side step stays within that same chunk.
  if (leaveChunk) {
    rows = rows.filter(({ cell }) => Math.floor(cell.x / 16) !== Math.floor(feet.x / 16) || Math.floor(cell.z / 16) !== Math.floor(feet.z / 16))
    if (!rows.length) return null
  }
  for (let i = 0; i < HEADINGS.length; i++) {
    const [hx, hz] = HEADINGS[(turn - 1 + i) % HEADINGS.length]
    let best = null
    for (const row of rows) { const along = row.dx * hx + row.dz * hz; if (along >= NEAR_M && (!best || along > best.along)) best = { ...row, along } }
    if (best) return { x: best.cell.x, y: best.cell.y, z: best.cell.z }
  }
  const any = rows.sort((a, b) => b.far - a.far)[0].cell
  return { x: any.x, y: any.y, z: any.z }
}

// Boxed in: no cell to walk to (a pit, a pocket in the rock). The nearest received place to stand under the open sky
// that the walk does not reach, for the way that digs and stacks (player-build-walk.js). In the pocket its cobblestone
// gathering left, ten below the plot, the answer was 「歩いて移れる受信済みの足場が近くにないため、立つ場所は変えません」
// and the Bot stayed there (live 2026-11-30 01:24 JST).
const OUT_M = 12, OUT_UP = 16, SKY = 8
const LAVA_RE = /^(?:minecraft:)?(?:flowing_)?lava$/
function outTarget ({ cells, feet, getBlock }) {
  if (!feet || typeof getBlock !== 'function' || ![feet.x, feet.y, feet.z].every(Number.isFinite)) return null
  const fx = Math.floor(feet.x), fy = Math.floor(feet.y + 0.001), fz = Math.floor(feet.z)
  const air = (x, y, z) => { const b = getBlock(x, y, z); return b?.known === true && AIR.test(b.name ?? '') }
  const floor = (x, y, z) => { const b = getBlock(x, y, z); return b?.known === true && b.boundingBox === 'block' && !b.extra?.length && !/water|lava|magma|cactus|fire|leaves/.test(b.name ?? '') }
  const safeDry = (x, y, z) => { const b = getBlock(x, y, z); return b?.known === true && !LAVA_RE.test(b.name ?? '') && !(Array.isArray(b.extra) && b.extra.some(l => LAVA_RE.test(l?.name ?? ''))) }
  const lavaFree = (x, y, z) => {
    if (!safeDry(x, y - 2, z) || !safeDry(x, y - 1, z) || !safeDry(x, y, z) || !safeDry(x, y + 1, z)) return false
    for (const dy of [-1, 0, 1]) {
      for (const [dx, dz] of HEADINGS) if (!safeDry(x + dx, y + dy, z + dz)) return false
    }
    return true
  }
  const reached = new Set()
  for (const cell of cells?.values ? cells.values() : cells ?? []) reached.add(`${cell.x},${cell.y},${cell.z}`)
  let best = null, cave = null
  for (let dx = -OUT_M; dx <= OUT_M; dx++) for (let dz = -OUT_M; dz <= OUT_M; dz++) {
    const far = Math.hypot(dx, dz)
    if (far < 2 || far > OUT_M) continue
    for (let y = fy - 2; y <= fy + OUT_UP; y++) {
      const x = fx + dx, z = fz + dz
      if (reached.has(`${x},${y},${z}`) || !floor(x, y - 1, z) || !air(x, y, z) || !air(x, y + 1, z)) continue
      const cost = far + 2 * Math.abs(y - fy)
      let open = true
      for (let up = 2; up < SKY && open; up++) open = air(x, y + up, z)
      if (open) {
        if (!best || cost < best.cost) best = { x, y, z, cost }
      } else if (y <= fy + 8 && lavaFree(x, y, z)) {
        if (!cave || cost < cave.cost) cave = { x, y, z, cost }
      }
    }
  }
  const pick = best ?? cave
  return pick ? { x: pick.x, y: pick.y, z: pick.z } : null
}

async function digOut (ctx, feet) {
  const target = outTarget({ cells: ctx.cells?.(), feet, getBlock: (x, y, z) => ctx.getBlock(x, y, z) })
  if (!target || !ctx.hands?.block) { ctx.log?.('立ち止まり対応: 歩いて移れる足場も、掘る・積む道で出られる開けた足場も近くにないため、立つ場所は変えません'); return null }
  ctx.log?.(`立ち止まり対応: 歩いて移れる足場がないため、掘る・積む道で開けた足場 (${target.x}, ${target.y}, ${target.z}) へ出ます`)
  let out = null
  try {
    const walk = require('./player-build-walk').createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared?.playerHouse, log: ctx.log })
    out = await walk({ x: target.x + 0.5, y: target.y, z: target.z + 0.5 }, { done: at => at.x === target.x && at.y === target.y && at.z === target.z, aborted: () => ctx.cancelled?.() === true, limits: { rise: OUT_UP } })
  } catch { out = null }
  if (ctx.cancelled?.()) return null
  const at = ctx.getFeet?.()
  if (out?.ok || at && feet && Math.hypot(at.x - feet.x, at.y - feet.y, at.z - feet.z) >= 2) return { phase: 'working', reason: REASON }
  return null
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
  const target = asideTarget({ cells: ctx.cells?.(), feet, turn: asked.turn, leaveChunk: asked.leaveChunk, getBlock: (x, y, z) => ctx.getBlock(x, y, z) })
  // An early spent-trip request may only walk; the regular standstill
  // milestones still own the fallback for a boxed-in player.
  if (!target && asked.leaveChunk) return null
  if (!target) {
    if (typeof ctx.hands?.land === 'function') { try { await ctx.hands.land() } catch {} }
    if (typeof ctx.hands?.footing === 'function') { try { await ctx.hands.footing() } catch {} }
    if (ctx.cancelled?.()) return null
    return digOut(ctx, ctx.getFeet?.() ?? feet)
  }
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

module.exports = { request, asideTarget, outTarget, standAside, NEAR_M, FAR_M, TTL_MS, REASON }
