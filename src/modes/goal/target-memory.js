'use strict'

// What a target's failures say about it, one rule for every kind of target (a block to dig, a mine's way in, ...).
//
// Each step kept its own rest after a failure, with its own clock: five minutes for a block, ten for a mine's way in,
// up to an hour, and every record forgotten after two hours. A target that cannot work (a mine entrance with air
// under its floor, a tree whose crown is out of reach) came back when its clock ran out, failed the same way, and took
// the Bot back there each time: the dug-out mine entrance was taken up again 12 minutes after it was given up (live
// 2026-12-11 19:03 JST), the twelve trees by the house were tried in turn for 18 minutes (2026-12-08 15:57-16:15).
//
// Here the rests grow with the failures (RESTS), and from the STUCK-th failure on the target stays out until the
// blocks round it change: nothing else makes a refused target work. The blocks are read as a signature of the cells
// within RADIUS of it; a cell not received now reads as it was, so a target out of view stays out. After LONG_MS a
// target that is still out is tried once more, in case the change happened where the Bot could not see it.
const RESTS = [5 * 60000, 30 * 60000]
const STUCK = RESTS.length + 1
const LONG_MS = 2 * 60 * 60000
const RADIUS = 1
const LIMIT = 512

const keyOf = pos => `${pos.x},${pos.y},${pos.z}`

// The blocks within RADIUS of `pos` as one string; null where getBlock is not there. Unreceived cells are '?'.
function signature (getBlock, pos) {
  if (typeof getBlock !== 'function' || !pos) return null
  const parts = []
  for (let dx = -RADIUS; dx <= RADIUS; dx++) for (let dy = -RADIUS; dy <= RADIUS; dy++) for (let dz = -RADIUS; dz <= RADIUS; dz++) {
    let block = null
    try { block = getBlock(pos.x + dx, pos.y + dy, pos.z + dz) } catch { block = null }
    parts.push(block?.known === true ? String(block.name ?? '') : '?')
  }
  return parts.join('|')
}

// Two signatures differ when a cell received in both now holds another block.
function changed (before, now) {
  if (!before || !now) return false
  const a = before.split('|'), b = now.split('|')
  return a.some((name, i) => name !== '?' && b[i] !== '?' && b[i] !== name)
}

// `slot`: the record's name in `shared` (kept over a restart by goal/durable-memory.js when listed there).
// `stuck: false`: a target that is the only one of its kind (the home's one fishing spot, its water) is never held
// out until a change: its rests stay at the longest of RESTS, as a failure there may be a fight or a server
// correction and not the place.
function targetMemory (shared, slot, { getBlock = null, now = Date.now, stuck = true } = {}) {
  const held = shared[slot] ??= {}
  // A failure of `key` (any string; `pos` the block the target stands at). Returns the record.
  const fail = (key, pos = null) => record(key, pos)
  function record (key, pos, onEvict) {
    const t = now()
    const seen = held[key] ??= { fails: 0 }
    seen.fails++
    seen.at = t
    if (pos) { seen.pos = { x: pos.x, y: pos.y, z: pos.z }; seen.sign = signature(getBlock, pos) }
    seen.stuck = stuck
    seen.until = seen.fails < STUCK || !stuck ? t + RESTS[Math.min(seen.fails, RESTS.length) - 1] : null
    const keys = Object.keys(held)
    if (keys.length > LIMIT) {
      const oldest = keys.filter(other => other !== key).sort((a, b) => (held[a].at ?? 0) - (held[b].at ?? 0))[0]
      onEvict?.(oldest, held[oldest])
      delete held[oldest]
    }
    return seen
  }
  // Record at selection, while the original terrain is still available. A
  // rejected start can release this exact attempt, never a later write.
  function reserve (key, pos) {
    const before = held[key] && { ...held[key] }
    let displaced
    const note = record(key, pos, (id, entry) => { displaced = { id, entry } })
    const { fails, at, pos: where } = note
    return () => {
      if (shared[slot] !== held || held[key] !== note || note.fails !== fails || note.at !== at || note.pos !== where) return false
      if (before) held[key] = before
      else delete held[key]
      if (displaced && !held[displaced.id] && Object.keys(held).length < LIMIT) held[displaced.id] = displaced.entry
      return true
    }
  }
  // True while `key` is not to be tried.
  function out (key) {
    const seen = held[key]
    if (!seen) return false
    const t = now()
    if (seen.fails < STUCK || seen.stuck === false) return Number.isFinite(seen.until) && t < seen.until
    if (t - seen.at >= LONG_MS) return false
    if (seen.pos && changed(seen.sign, signature(getBlock, seen.pos))) {
      // The ground round it changed: one more try, as after a first failure.
      seen.fails = STUCK - 1
      seen.until = null
      return false
    }
    return true
  }
  const clear = key => { delete held[key] }
  const fails = key => held[key]?.fails ?? 0
  return { fail, reserve, out, clear, fails }
}

module.exports = { targetMemory, signature, changed, keyOf, RESTS, STUCK, LONG_MS, RADIUS }
