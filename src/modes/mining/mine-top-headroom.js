'use strict'

// The shaft's way out, three cells high over the ladder's top rung and over the top landing.
//
// The entrance is dug two cells high (mine-plan.js `entranceDig`), the height of a standing body. A climb out pushes the
// body up over the top rung and onto the landing sneaking (actions/ladder.js), and the server holds a sneaking body 1.5
// high (Bedrock since 1.20.10, "short sneaking") where the prediction and the ladder's checks hold it 1.8
// (movement/physics.js HEIGHT, ladder-geometry.js `safeBody`). Under a block two cells over the landing the two differ:
// the server lets the body up to the block, and the ladder cannot take the pose it is given. Every climb out of the
// mine at (212, 123) ended 「はしご補正 {"refusal":"unsafe_body_or_physics","phase":"dismount","feet":[212.4875,112.484,
// 123.1682]}」 and LADDER_SERVER_CORRECTION, eleven times in 80 minutes, and from that pose on the top rung the next
// climb was refused LADDER_ORIGIN_UNSUPPORTED five times in seven minutes (live 2026-12-25 03:15-04:31 JST, grass over
// the landing (212, 112, 122) and dirt over the top rung (212, 112, 123), both at Y114). The way in had the same shape
// once, a block over the head on the top rung (mine-route.js `enterMine`, live 2026-12-07 10:04 JST).
// With the third cell open over both, nothing over the way out touches either body. Dug once, from the landing or the
// top rung, with the mine's own dig checks (mine-excavate.js `inspectDig`: natural ground only, nothing falling from
// above, no liquid beside); a cell that cannot be dug so is left, and the way out stays as it was.
const { at, key, live, received, stopped } = require('./mine-common')
const { digCell } = require('./mine-excavate')

const TRIES = 3
// Answers that will not change by trying again: the cell is not the mine's to dig.
const FINAL = /^MINE_(?:PROTECTED_OR_UNSAFE|HAZARD|OWN_FLOOR)$/
const blocks = b => b?.known === true && b.boundingBox === 'block'

// The cells two over the top rung and two over the top landing.
function headroomCells (plan, top) {
  const shaft = plan?.shaft
  if (!shaft?.ladder || !Number.isSafeInteger(shaft.topY) || !top || !Number.isFinite(top.x) || !Number.isFinite(top.z)) return []
  const y = shaft.topY + 2
  const cells = [{ x: shaft.ladder.x, y, z: shaft.ladder.z }, { x: Math.floor(top.x), y, z: Math.floor(top.z) }]
  return cells.filter((p, i) => cells.findIndex(q => key(q) === key(p)) === i)
}

// Null when nothing is dug: the cells are open, the work was done or given up, the terrain is not received yet, or the
// Bot is not at the top. A stop is returned as it is; any other answer counts a try and lets the caller go on.
async function clearTopHeadroom (ctx, branch, top) {
  const shaft = branch?.plan?.shaft, state = branch?.shaft
  if (!shaft || !state || typeof state !== 'object' || !Object.isExtensible(state)) return null
  if (state.headroom === true || (state.headroomTries ?? 0) >= TRIES) return null
  const cells = headroomCells(branch.plan, top), feet = ctx.getFeet?.()
  if (!cells.length || !feet || cells.some(p => at(ctx, p)?.known !== true)) return null
  // From the landing or the top rung: within a step of the ladder's column, about the shaft's top.
  if (Math.hypot(feet.x - (shaft.ladder.x + 0.5), feet.z - (shaft.ladder.z + 0.5)) > 2.5 || Math.abs(feet.y - shaft.topY) > 1.5) return null
  const left = cells.filter(p => blocks(at(ctx, p)))
    .sort((a, b) => Math.hypot(a.x + 0.5 - feet.x, a.z + 0.5 - feet.z) - Math.hypot(b.x + 0.5 - feet.x, b.z + 0.5 - feet.z))
  if (!left.length) { state.headroom = true; return null }
  const names = left.map(p => `(${p.x}, ${p.y}, ${p.z}) ${String(at(ctx, p)?.name ?? '').replace('minecraft:', '')}`)
  for (const p of left) {
    const out = await digCell(ctx, branch, p, 'shaft_head')
    if (!live(ctx)) return stopped()
    if (received(out)) continue
    state.headroomTries = FINAL.test(out?.code ?? '') ? TRIES : (state.headroomTries ?? 0) + 1
    if (state.headroomTries >= TRIES) ctx.log?.(`採掘場: 縦坑の出口の頭上 (${p.x}, ${p.y}, ${p.z}) を掘れません（${out?.code ?? '不明'}）。このマスは掘らずに残します`)
    return out?.status === 'interrupted' ? out : null
  }
  state.headroom = true
  ctx.log?.(`採掘場: 縦坑の出口の頭上 ${names.join('・')} を掘り、はしごの出口を 3 マスの高さにしました`)
  return null
}

module.exports = { clearTopHeadroom, headroomCells }
