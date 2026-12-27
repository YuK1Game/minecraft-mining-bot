'use strict'

// Approach the platform through solid material. The last opening is a
// separate operation: a one-block-high slit beside a roofed standing cell.
// Nothing in the spawner's column or supporting the return path is mined.
const { checkStep, cellIssue, key, isAir, floorOk, stepCells } = require('./tunnel-cells')
const { findPath } = require('./tunnel-path')

const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const stone = /^minecraft:(?:nether_bricks?|red_nether_bricks?|netherrack|basalt|blackstone|cobblestone|cobbled_deepslate|stone)$/
const brick = /^minecraft:nether_bricks?$/
const full = b => floorOk(b) && stone.test(b.name)
const read = (get, p, dy = 0) => get(p.x, p.y + dy, p.z)
const up = (p, dy) => ({ ...p, y: p.y + dy })
const beside = (p, [dx, dz]) => ({ x: p.x + dx, z: p.z + dz, y: p.y })
const sameColumn = (a, b) => a.x === b.x && a.z === b.z
const horizontal = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.z - b.z)
const own = (get, p, dug) => dug.has(key(p)) && isAir(read(get, p))
const support = (p, dug) => !dug.has(key(p)) && dug.has(key(up(p, 1))) && dug.has(key(up(p, 2)))
const clearable = (get, p, dug) => own(get, p, dug) || (full(read(get, p)) && !support(p, dug))

// Recheck both the lip and the cap. The one- or two-block vertical cut
// ends at a received, open part of the deck, never at the cage itself.
function validPost (get, post, spawner, dug) {
  const { stand, slot } = post
  if (!stand || !slot || stand.y !== slot.y || horizontal(stand, slot) !== 1 ||
      sameColumn(stand, spawner) || sameColumn(slot, spawner) ||
      ![2, 3].includes(spawner.y - stand.y) || horizontal(slot, spawner) > 4) return false
  const cage = read(get, spawner)
  if (!cage?.known || cage.name !== 'minecraft:mob_spawner' ||
      !full(read(get, stand, -1)) || !full(read(get, stand, 2)) || !full(read(get, slot)) ||
      !brick.test(read(get, slot).name) || !isAir(get(slot.x, spawner.y, slot.z)) ||
      !isAir(get(slot.x, spawner.y + 1, slot.z))) return false
  for (const p of [stand, up(stand, 1), ...aperture(post, spawner)]) {
    if (!clearable(get, p, dug) || cellIssue(get, p)) return false
  }
  return true
}

function aperture ({ slot }, spawner) {
  return Array.from({ length: spawner.y - slot.y - 1 }, (_, i) => up(slot, i + 1))
}

// No exposure penalty can justify a breakthrough here. Own, previously
// received tunnel air is fine. Every other side must stay closed.
function safeStep (get, from, to, open, post, spawner, dug, previous = dug) {
  if (horizontal(from, to) !== 1 || Math.abs(from.y - to.y) > 1 ||
      sameColumn(to, spawner) || sameColumn(to, post.slot) || !full(read(get, to, -1))) return false
  if (sameColumn(to, post.stand) && (to.y !== post.stand.y || from.y !== to.y)) return false
  for (const p of open) {
    if (own(get, p, dug)) continue
    if (sameColumn(p, spawner) || sameColumn(p, post.slot) ||
        (sameColumn(p, post.stand) && p.y >= post.stand.y + 2) || !clearable(get, p, previous)) return false
    if (!full(read(get, p, 1)) && !own(get, up(p, 1), dug)) return false
    for (const dir of SIDES) {
      const q = beside(p, dir)
      if (!full(read(get, q)) && !own(get, q, dug)) return false
    }
  }
  return true
}

function nextCut (get, from, to, post, spawner, dug, previous = dug) {
  if (!validPost(get, post, spawner, dug)) return null
  const check = checkStep(get, from, to)
  if (!check.ok || !safeStep(get, from, to, check.open, post, spawner, dug, previous)) return null
  return check.open.filter(p => !isAir(read(get, p))).sort((a, b) => b.y - a.y)
}

function candidates (get, at, spawner, dug) {
  const rows = []
  for (const depth of [2, 3]) for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) {
    const slot = { x: spawner.x + dx, y: spawner.y - depth, z: spawner.z + dz }
    const radius = horizontal(slot, spawner)
    if (!radius || radius > 4 || !full(read(get, slot))) continue
    for (const dir of SIDES) {
      const stand = beside(slot, dir)
      const post = { stand, slot }
      if (horizontal(stand, spawner) <= radius || !validPost(get, post, spawner, dug)) continue
      if (!safeStep(get, beside(stand, dir), stand, [stand, up(stand, 1)], post, spawner, dug)) continue
      rows.push({ post, score: horizontal(at, stand) + 2 * radius + 4 * (depth - 2) })
    }
  }
  return rows.sort((a, b) => a.score - b.score).map(r => r.post)
}

function plan (get, at, spawner, dug, post) {
  if (!validPost(get, post, spawner, dug)) return null
  const result = findPath(get, at, post.stand, {
    level: post.stand.y, dug, ahead: 90, reach: 30, budget: 1050, openCost: 0,
    minY: Math.max(34, post.stand.y - 5), maxY: Math.min(119, Math.max(at.y, post.stand.y)),
    allowStep: (read, p, q, open) => safeStep(read, p, q, open, post, spawner, dug)
  })
  if (!result.reached) return null
  const floor = new Set(), cut = new Set()
  let p = at
  for (const q of result.path) {
    floor.add(key(up(p, -1)))
    for (const cell of stepCells(p, q).open) cut.add(key(cell))
    p = q
  }
  if ([...floor].some(k => cut.has(k)) || aperture(post, spawner).some(q => floor.has(key(q)))) return null
  return result.path
}

module.exports = { plan, candidates, nextCut, validPost, aperture }
