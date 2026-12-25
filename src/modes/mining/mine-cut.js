'use strict'

// The main of a level added under the mine in hand may end early. A new site whose main meets something is refused, and
// the search goes on to other layouts and centres (mine-sites.js); a level added under the mine in hand has only its
// site, its shaft and its rooms, so one block across its main refused the whole level. Live 2026-12-25 10:46 JST under
// the mine at (212, 123): the iron band was refused at every height, 「Y19 は掘る所かその脇に避けるブロック（236, 19, 123
// の tuff_bricks）」, the west wall of a trial chamber (a vault and copper bulbs behind it) 23 blocks east of the shaft.
// Such a main is closed from the step that meets the refusal, with every branch that leaves the main from there on (no
// way would reach them), while its first MAIN_KEEP blocks stay open: two pairs of branches leave them. The steps left
// open are judged again as they are (mine-plan.js evaluateMineGeometry): a refusal beside them closes more, or refuses
// the level. The lobby, the storage rooms, the shaft and the main's first MAIN_KEEP blocks are never closed.
const MAIN_KEEP = 6

// The ids of the steps to close for a refusal at this main step, or null when the main is too short to cut there.
function mainCut (plan, steps, step, closed) {
  if (step?.kind !== 'main' || !(step.offset >= MAIN_KEEP)) return null
  const main = plan?.segments?.find(segment => segment.id === step.segmentId)
  if (!main?.forward) return null
  const along = p => (p.x - main.from.x) * main.forward.x + (p.z - main.from.z) * main.forward.z
  const close = new Set()
  for (const later of steps) {
    if (closed.has(later.id)) continue
    if (later.segmentId === main.id) { if (later.offset >= step.offset) close.add(later.id); continue }
    if (later.kind !== 'branch' || later.layer !== main.layer) continue
    const branch = plan.segments.find(segment => segment.id === later.segmentId)
    if (branch && along(branch.from) >= step.offset) close.add(later.id)
  }
  return close
}

module.exports = { mainCut, MAIN_KEEP }
