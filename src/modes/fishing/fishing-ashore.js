'use strict'

// A bobber that came to rest out of the water.
//
// A thrown bobber does not always land on the water aimed at: live 2026-12-09 15:08 JST the Bot stood beside the
// water (15317, 72, 11514) and the bobber lay two cells beyond it, 「浮きの位置 (15317.5, 72.00, 11516.1) のマス air・
// その下 stone」; from the same water it had caught a cod two minutes before. Nothing bites a bobber on the shore,
// and the cast waited its whole 45 seconds. The watch says so once the bobber has lain still for SETTLE_MS in a
// cell that is received and is not water, over a cell that is not water either; the cast is then reeled in at
// once and thrown again. A cell not yet received is never called shore.
const SETTLE_MS = 1500
const STILL_M = 0.05

function createAshoreWatch (getBlock, now = Date.now) {
  let at = null, since = 0
  const dry = (x, y, z) => {
    let block = null
    try { block = getBlock(Math.floor(x), Math.floor(y), Math.floor(z)) } catch { return false }
    return block?.known === true && !/^minecraft:(?:flowing_)?water$/.test(block.name ?? '')
  }
  return hook => {
    const p = hook?.position
    if (!p || ![p.x, p.y, p.z].every(Number.isFinite)) return false
    if (!at || Math.hypot(p.x - at.x, p.y - at.y, p.z - at.z) > STILL_M) { at = { x: p.x, y: p.y, z: p.z }; since = now(); return false }
    return now() - since >= SETTLE_MS && dry(p.x, p.y, p.z) && dry(p.x, p.y - 0.5, p.z)
  }
}

// The same aim does not always land the same way, so one bobber on the shore does not rest a stand: the second in
// a row from the same stand does. A catch clears the count (fishing-step.js).
function restAfterAshore (state, stand) {
  const key = `${stand.x},${stand.y},${stand.z}`
  const seen = state.ashore?.key === key ? state.ashore : (state.ashore = { key, n: 0 })
  seen.n++
  if (seen.n < 2) return false
  delete state.ashore
  return true
}

module.exports = { createAshoreWatch, restAfterAshore, SETTLE_MS }
