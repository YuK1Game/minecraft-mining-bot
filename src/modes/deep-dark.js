'use strict'

// Where the obsidian work does not go: near a warden, near a sculk shrieker received, onto sculk. The three-block
// headings of the search kept to this (dragon-obsidian.js `canApproach`), the longer dug ways to a lava's stand and to
// an obsidian's did not: they led over the sculk of a deep dark and went on being dug with the warden 3 m off for
// seventeen seconds, 19.1 health to 0 in two hits and the diamond kit gone (live 2026-12-31 17:48-17:49:36 JST,
// (89, -46, -72)).
const WARDEN_M = 32, SHRIEKER_M = 16, KEPT = 64
const range = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const sculk = b => b?.known === true && /^minecraft:sculk/.test(b.name ?? '')

// The shriekers a scan came across, kept for the walks after it: no walk scans for itself.
function noteShrieker (ctx, p) {
  if (!ctx.shared) return
  const seen = ctx.shared.sculkShriekers ??= []
  if (seen.some(q => q.x === p.x && q.y === p.y && q.z === p.z)) return
  seen.push({ x: p.x, y: p.y, z: p.z })
  if (seen.length > KEPT) seen.splice(0, seen.length - KEPT)
}
// One received since as another block is gone.
const shriekers = ctx => (ctx.shared?.sculkShriekers ?? []).filter(p => {
  const b = ctx.getBlock?.(p.x, p.y, p.z)
  return b?.known !== true || b.name === 'minecraft:sculk_shrieker'
})
const wardens = ctx => (ctx.runtime?.hostiles?.() ?? []).filter(a => a.alive !== false && a.entityType === 'minecraft:warden' &&
  a.position && a.positionKnown !== false)

// Asked once for a walk. `canStep` lets a way out through; `appeared` is true once a warden not near at the start is.
function deepDark (ctx) {
  const zones = [...wardens(ctx).map(a => ({ ...a.position, radius: WARDEN_M })), ...shriekers(ctx).map(p => ({ ...p, radius: SHRIEKER_M }))]
  const near = () => {
    const feet = ctx.getFeet?.()
    return feet ? wardens(ctx).filter(a => range(a.position, feet) <= WARDEN_M).map(a => String(a.runtimeId)) : []
  }
  const known = new Set(near())
  const canStep = (from, to) => {
    for (const site of zones) {
      const next = range(site, to)
      if (next < site.radius && (!from || next < range(site, from))) return false
    }
    return !sculk(ctx.getBlock(to.x, to.y - 1, to.z)) || !!from && sculk(ctx.getBlock(from.x, from.y - 1, from.z))
  }
  return { canStep, safe: p => canStep(null, p), appeared: () => near().some(id => !known.has(id)) }
}

module.exports = { deepDark, noteShrieker, shriekers }
