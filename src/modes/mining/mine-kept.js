'use strict'

// What a mine site that was left (retired, or put by for a nearer one) keeps from the next plan: what it dug, with the
// cells round it (owner 2026-12-02 22:57 JST, 「両方ゆるめる」: a retired site keeps what it dug, not its whole box).
// - Its shaft from the entrance down to the lowest block dug (`dugDepth`, or the depth reached: mine-shaft.js), with
//   SHAFT_MARGIN round its columns, ladder backing, approach and entrance. An entrance made and nothing dug under it
//   keeps the entrance. A shaft never begun keeps nothing.
// - Each level it opened (the shaft reached its landing, a chest pair of its room was set, or a step of it was taken):
//   every corridor and room of that level, with WORKING_MARGIN round them. A level never reached keeps nothing.
// The air a left site made is read as it is received: a shaft or a storage floor over it is refused, a corridor beside it
// seals it (mine-plan.js). Until 2026-12-25 every planned corridor of a left site was kept whether dug or not, and a lower
// level of the mine in hand kept off the whole 128-block box of every left site, from its planned bottom to the surface.
// Six sites of the new world had been left at nightfall with nothing dug (goal/stall-release.js; live 2026-12-24 17:20 to
// 12-25 02:48 JST). The box of one of them, 8356c3a2c69617e610dd (shaft at (217, 144), planned bottom Y16, entrance never
// made), held the iron band under the mine in hand at (212, 123) from Y13 up: the solid floor of every storage room from
// Y14 to Y24 was refused as kept, and the way down to Y8-13 through it (live 2026-12-25 08:44 and 09:45 JST,
// MINE_NO_SAFE_RESOURCE_PLAN, 「Y19 は収納室の床（214, 18, 121 の andesite）」).
const { DIRECTIONS, segmentPoint, lineLength } = require('./mine-geometry')
const { sameWorld } = require('./mine-state')

const WORKING_MARGIN = 1, SHAFT_MARGIN = 3

// The whole box of a site, from its planned bottom to over its surface: the record's `bounds`.
function footprint (plan) {
  const f = DIRECTIONS[plan.site.direction], r = { x: -f.z, z: f.x }, corners = []
  for (const u of [0, plan.site.length - 1]) for (const v of [0, plan.site.width - 1]) corners.push({ x: plan.site.anchor.x + f.x * u + r.x * v, z: plan.site.anchor.z + f.z * u + r.z * v })
  corners.push(...plan.shaft.columns, plan.shaft.ladder.support)
  const margin = Math.min(3, plan.vein?.radius ?? 3) + 1
  return { min: { x: Math.min(...corners.map(p => p.x)) - margin, y: plan.shaft.bottomY - 3, z: Math.min(...corners.map(p => p.z)) - margin }, max: { x: Math.max(...corners.map(p => p.x)) + margin, y: plan.shaft.topY + 2, z: Math.max(...corners.map(p => p.z)) + margin } }
}

// The lowest y the site's shaft was dug to; its top for an entrance made (or a landing reached) with no depth saved;
// null for a shaft never begun.
function shaftDug (site) {
  const topY = site?.plan?.shaft?.topY, record = site?.shaft
  if (!Number.isInteger(topY)) return null
  const reached = [record?.depth, record?.dugDepth].filter(y => Number.isSafeInteger(y) && y < topY)
  if (reached.length) return Math.min(...reached)
  return record?.entry === true || Object.keys(record?.landings ?? {}).length ? topY : null
}

// The ids of the levels the site opened.
function openedLayers (site) {
  const plan = site?.plan, pairs = site?.storage?.pairs ?? {}, landings = site?.shaft?.landings ?? {}
  const taken = id => { const progress = site?.progress?.[id]; return (Number(progress?.cursor) || 0) > 0 || (Number(progress?.confirmedSteps) || 0) > 0 }
  const stocked = id => (plan?.storage ?? []).some(room => room.layer === id && (room.pairs ?? []).some(pair => pairs[pair.id]))
  return new Set((plan?.layers ?? []).map(layer => layer.id).filter(id => landings[id] || stocked(id) || taken(id)))
}

// The boxes a left site keeps. A record without its corridors or shaft keeps its whole box, as before.
function keptBoxes (site) {
  const plan = site?.plan
  if (!Array.isArray(plan?.segments) || !plan.segments.length || !plan.shaft?.columns?.length) return site?.bounds ? [site.bounds] : plan?.shaft?.columns?.length ? [footprint(plan)] : []
  const boxes = [], opened = openedLayers(site)
  for (const segment of plan.segments) {
    if (!opened.has(segment.layer)) continue
    const corners = [0, lineLength(segment) - 1].flatMap(i => [0, segment.width - 1].map(w => segmentPoint(segment, i, w, 0)))
    boxes.push({ min: { x: Math.min(...corners.map(p => p.x)) - WORKING_MARGIN, y: segment.from.y - 1 - WORKING_MARGIN, z: Math.min(...corners.map(p => p.z)) - WORKING_MARGIN },
      max: { x: Math.max(...corners.map(p => p.x)) + WORKING_MARGIN, y: segment.from.y + segment.height + WORKING_MARGIN, z: Math.max(...corners.map(p => p.z)) + WORKING_MARGIN } })
  }
  const dug = shaftDug(site)
  if (dug != null) {
    const shaft = plan.shaft
    const columns = [...shaft.columns, shaft.ladder?.support, shaft.approach, shaft.topLanding, shaft.entryTorch?.position ?? shaft.entryTorch]
      .filter(p => Number.isFinite(p?.x) && Number.isFinite(p?.z)).map(p => ({ x: Math.floor(p.x), z: Math.floor(p.z) }))
    boxes.push({ min: { x: Math.min(...columns.map(p => p.x)) - SHAFT_MARGIN, y: Math.max(shaft.bottomY, dug) - 3, z: Math.min(...columns.map(p => p.z)) - SHAFT_MARGIN },
      max: { x: Math.max(...columns.map(p => p.x)) + SHAFT_MARGIN, y: shaft.topY + 2, z: Math.max(...columns.map(p => p.z)) + SHAFT_MARGIN } })
  }
  return boxes
}

// p => true where a left site of this world keeps the cell from the next plan or level.
function protectedByWorkings (sites, world) {
  const boxes = (sites ?? []).filter(site => sameWorld(site?.plan?.scope, world)).flatMap(keptBoxes)
  return p => boxes.some(b => p.x >= b.min.x && p.x <= b.max.x && p.y >= b.min.y && p.y <= b.max.y && p.z >= b.min.z && p.z <= b.max.z)
}

module.exports = { footprint, shaftDug, openedLayers, keptBoxes, protectedByWorkings, WORKING_MARGIN, SHAFT_MARGIN }
