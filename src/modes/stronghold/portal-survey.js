'use strict'

// Look for a complete frame ring in received terrain near a candidate.
// A section request only prompts another look. Neither a guess nor a
// single frame is a portal, and no scan is carried across a new life.
const { flat, portalFromFrame } = require('../dragon-stronghold-navigation')
const { observedScope } = require('../../movement/server-position-verifier')
const surveys = new WeakMap()
const BATCH = 24
const FRAME = 'minecraft:end_portal_frame'

function sectionsNear (at) {
  const out = []
  const x0 = Math.floor(at.x / 16), z0 = Math.floor(at.z / 16)
  for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) {
    const x = (x0 + dx) * 16, z = (z0 + dz) * 16
    for (let y = -64; y <= 80; y += 16) out.push({ x, y, z })
  }
  const weight = p => Math.hypot(p.x + 8 - at.x, p.z + 8 - at.z) + Math.abs(p.y - 16) / 6
  return out.sort((a, b) => weight(a) - weight(b))
}

// Every ring has two rows of three consecutive X values. Checking each
// third column finds one even when the frames straddle section boundaries.
// The final check always reads all twelve blocks, including the other side.
function inspect (read, section) {
  const { x, y, z } = section
  const start = Math.ceil(x / 3) * 3
  for (let i = start; i < x + 16; i += 3) for (let j = z; j < z + 16; j++) for (let h = y; h < y + 16; h++) {
    const b = read(i, h, j)
    if (b?.known !== true || b.name !== FRAME) continue
    const centre = portalFromFrame(read, { x: i, y: h, z: j })
    if (centre) return centre
  }
  return null
}

async function survey (ctx, fix, range = 24) {
  if (!fix || !ctx.shared || typeof ctx.runtime.mineState !== 'function' ||
      typeof ctx.runtime.mineObserve !== 'function' || ctx.cancelled()) return null
  const origin = ctx.getFeet()
  if (!origin || !(flat(origin, fix) <= range)) return null
  const scope = observedScope(ctx.runtime.mineState())
  if (!scope || ctx.runtime.raw()?.dimension !== 'overworld') return null
  const current = () => !ctx.cancelled() && scope === observedScope(ctx.runtime.mineState())
  const key = JSON.stringify([scope, Math.floor(fix.x), Math.floor(fix.z)])
  let search = surveys.get(ctx.shared)
  const close = flat(origin, fix) <= 20
  // A request at the outer edge may have preceded the chunk announcement.
  // Reopen only once after the bot has actually approached the same point.
  if (search?.key !== key || (!search.queue.length && search.missing && !search.close && close)) {
    search = { key, close, queue: sectionsNear(fix), missing: false, second: false }
    surveys.set(ctx.shared, search)
  }
  if (!search.queue.length) return { exhausted: true }
  const ask = []
  let slice = performance.now()
  for (let n = 0; n < BATCH && search.queue.length; n++) {
    if (performance.now() - slice > 5) {
      await new Promise(resolve => setImmediate(resolve))
      if (!current()) return null
      slice = performance.now()
    }
    const p = search.queue.shift()
    if (ctx.getBlock(p.x, p.y, p.z)?.known !== true) {
      if (!search.second) { search.missing = true; ask.push(p) }
      continue
    }
    const portal = inspect(ctx.getBlock, p)
    if (portal && current()) return { portal }
  }
  if (ask.length && current()) {
    try { await ctx.runtime.mineObserve({ cells: ask, reason: 'stronghold_frames' }, { signal: ctx.signal }) } catch { /* continue with received blocks only */ }
  }
  if (!current()) return null
  if (!search.queue.length && !search.second && search.missing) {
    // Include boundary sections again after the other half of a ring arrives.
    search.queue = sectionsNear(fix)
    search.second = true
  }
  return search.queue.length ? { pending: true } : { exhausted: true }
}

module.exports = { survey, inspect }
