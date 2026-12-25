'use strict'

// The mine's small, shared receipt predicates. A bounding box alone does not
// identify a slab's upper surface, and an absent property is not 'bottom'.
const FILL_BLOCKS = Object.freeze(['minecraft:cobbled_deepslate', 'minecraft:cobblestone'])
const AIR = /^minecraft:(?:air|cave_air|void_air)$/
// The mine's floor slabs: cobblestone's, or cobbled deepslate's below y 0, made from the stone the lower layer gives.
// With cobblestone slabs only, the lower layer climbed to the surface for 24 cobblestone again and again, four times
// in fifteen minutes, with cobbled deepslate in the bag (live 2026-12-05 01:17-01:43 JST, four corridor steps).
const SLABS = Object.freeze(['minecraft:cobblestone_slab', 'minecraft:cobbled_deepslate_slab'])
const key = p => `${p.x},${p.y},${p.z}`
const point = p => p && ['x', 'y', 'z'].every(k => Number.isFinite(p[k]))
const cell = p => point(p) && ['x', 'y', 'z'].every(k => Number.isSafeInteger(p[k]))
const value = v => v?.value ?? v
const air = b => b?.known === true && AIR.test(b.name ?? '') && !b.extra?.length
const solid = b => b?.known === true && b.boundingBox === 'block' && !/water|lava/.test(b.name ?? '') && !b.extra?.length
function bottomSlab (b) {
  if (!solid(b) || !SLABS.includes(b.name)) return false
  const p = b.properties ?? {}
  return value(p['minecraft:vertical_half'] ?? p.vertical_half) === 'bottom' || value(p.top_slot_bit) === false || value(p.top_slot_bit) === 0
}
const receivedInventory = inv => inv?.known === true && inv.uncertain !== true && Array.isArray(inv.items) ? inv : null
const bare = name => String(name ?? '').replace(/^minecraft:/, '')
const full = name => 'minecraft:' + bare(name)
const held = (inv, name) => receivedInventory(inv) ? inv.items.filter(i => i.name === full(name) && i.count > 0).reduce((sum, i) => sum + i.count, 0) : null
const slabHeld = inventory => receivedInventory(inventory) ? SLABS.reduce((sum, name) => sum + held(inventory, name), 0) : null
const slabName = inventory => bare(SLABS.find(name => held(inventory, name) > 0) ?? SLABS[0])
const fillMaterial = inventory => FILL_BLOCKS.find(name => held(inventory, name) > 0)
const confirmed = out => out?.status === 'completed' && (out.serverConfirmed === true || out.evidence?.serverConfirmed === true)
function scopeOf (ctx) {
  return require('./mine-state').mineLiveScope(ctx.runtime.mineState?.() ?? ctx.runtime.raw())
}

const miningStatus = operations => operations?.mining?.snapshot?.() ?? operations?.mining?.status?.() ?? null

module.exports = { key, point, cell, value, air, solid, bottomSlab, receivedInventory, bare, full, held, FILL_BLOCKS, SLABS, slabHeld, slabName, fillMaterial, confirmed, scopeOf, miningStatus }
