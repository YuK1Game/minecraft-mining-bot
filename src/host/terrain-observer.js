'use strict'

// A synchronous slice can read through Physics, support probes and the planner.
// Record all of those reads, including unknown sections. Unrelated packets do
// not invalidate the slice, while replacement, eviction or a lifecycle reset do.
// received(id): the section is held whole (World's `complete`), so its blocks read as known.
function createTerrainObservers ({ epoch, version, received = () => false }) {
  let reading = null
  function read (x, y, z) { if (reading) reading(`${x},${y},${z}`) }
  function observe () {
    const generation = epoch(), sections = new Map(), held = new Map()
    let valid = true, sound = true
    const note = id => {
      const current = version(id)
      if (sections.has(id)) {
        if (sections.get(id) === current) return
        valid = false
        // The version a section was first read at while held whole: the reads that took blocks from it.
        if (held.has(id)) { if (held.get(id) !== current) sound = false } else if (received(id)) held.set(id, current)
      } else if (sections.size < 4096) { sections.set(id, current); if (received(id)) held.set(id, current) } else { valid = false; sound = false }
    }
    return {
      run (fn) {
        const previous = reading
        reading = id => { previous?.(id); note(id) }
        try { return fn() } finally { reading = previous }
      },
      current () {
        if (!valid || epoch() !== generation) return false
        for (const [id, value] of sections) if (version(id) !== value) return false
        return true
      },
      // current() without the sections that came after they were read unknown: such a read took nothing from the
      // section (unknown is never safe, open or ore to its reader), so the reads still hold. A long computation over a
      // wide box (mine-survey.js) is not voided by terrain still arriving around the Bot; a block changed in a section
      // it read whole, an eviction or a new life still void it. A cache keyed on what was read keeps current().
      settled () {
        if (!sound || epoch() !== generation) return false
        for (const [id, value] of held) if (version(id) !== value) return false
        return true
      },
      // A cached calculation still depends on its original reads. Replaying
      // that witness into an enclosing observation keeps cache hits visible
      // without decoding every block again. Validation and replay are one
      // synchronous operation, so a packet cannot intervene between them.
      reuse () {
        if (!this.current()) return false
        for (const id of sections.keys()) reading?.(id)
        return true
      }
    }
  }
  return { read, observe }
}

module.exports = { createTerrainObservers }
