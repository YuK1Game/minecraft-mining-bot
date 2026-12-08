'use strict'

// Limited geometry support: a source-water upper slab has a dry, full-height
// top. We model walking above that top, never swimming inside its lower gap.
const slabShape = (template, upper) => /_slab$/.test(template.name) && !/double/.test(template.name) &&
  template.shapes.length === 1 && template.shapes[0].every((n, i) => n === (upper ? [0, 0.5, 0, 1, 1, 1] : [0, 0, 0, 1, 0.5, 1])[i])
const sourceWater = extras => Array.isArray(extras) && extras.length === 1 && /^minecraft:(?:flowing_)?water$/.test(extras[0]?.name ?? '') &&
  extras[0].known !== false && (extras[0].properties?.liquid_depth?.value ?? extras[0].properties?.liquid_depth) === 0
const upperWaterSlab = (raw, template, extras) => raw?.known === true && slabShape(template, true) && sourceWater(extras)
// A received stair, wall, fence or lower slab sharing its cell with source water (a waterlogged stair of the
// Waterguard's walls, or a waterlogged lower slab of its defensive roof before the dry deck covers it): its collision
// is kept and the whole cell is excluded from the body, as an exposed wet upper slab is; its water is never modeled.
// Refusing to read it at all stopped every prediction beside/above it:
// - live 2026-12-02 16:49-17:10 JST: feet (15334.8, 80.17, 11518.3) beside waterlogged stair (15335, 80, 11517);
// - live 2026-12-03 22:18 JST: feet (15339.1, 84.0, 11515.5) overhanging uncovered waterlogged lower slab at y=82
//   during roof watering (count 528), stopping every walk/roof-down/build-walk with
//   「Waterlogged/secondary collision layers are unsupported」.
const wetSolid = (raw, template, extras) => raw?.known === true && template.shapes.length > 0 && (/_(?:stairs|wall|fence)$/.test(template.name) || slabShape(template, false)) && sourceWater(extras)
const safeWaterloggedUpperSlab = raw => raw?.known === true && raw.name === 'minecraft:cobblestone_slab' &&
  (raw.properties?.['minecraft:vertical_half']?.value ?? raw.properties?.['minecraft:vertical_half']) === 'top' && sourceWater(raw.extra)

// The dependency scans below the supporting floor. A dry upper slab can
// separate the player from the wet lower slab one cell beneath it. This is
// only the buried collision shape, never permission to enter that fluid.
const sealedLowerSlab = (raw, template, cover, coverTemplate) => raw?.known === true && slabShape(template, false) && sourceWater(raw.extra) &&
  cover?.known === true && Array.isArray(cover.extra) && cover.extra.length === 0 && slabShape(coverTemplate, true)

// A watered lower slab of the Waterguard's defensive roof: the Bot walks on its top. Its water is still not modeled; only
// the body below the slab's top (inside the slab) is refused. Keeping the whole cell out made every watered roof slab a
// wall: live 2026-12-03 23:28 JST the Bot stood on a dry strip at (15328..15330, 82, 11511) with every slab round it
// watered, 「No safe route found」 to every stand and NO_BUILD_ROUTE for leave-roof (count frozen at 940/545).
const wetLowerSlab = (raw, template, extras) => raw?.known === true && slabShape(template, false) && sourceWater(extras)

// An entry may carry `dryFrom`: the height in its cell from which the body may be (0.5 above a watered lower slab).
// Sideways the body touches a wet cell only past WET_SKIN, the margin the game's own water test shrinks the body by: the
// server put the Bot at x 15342.2998 (float32) against a watered wall and stairs at x 15341, 0.0002 into their column,
// and every idle frame threw here, so no input was sent and the server stopped ticking the player: no fall, no natural
// regeneration and no fight for over 25 minutes at health 3.9 (live 2026-12-09 00:03-00:28 JST, (15342.3, 80.2, 11520.7)).
const WET_SKIN = 1e-3
function intersectsWetSlab (positions, feet) {
  return positions.some(at => feet.x + 0.3 > at.x + WET_SKIN && feet.x - 0.3 < at.x + 1 - WET_SKIN &&
    feet.z + 0.3 > at.z + WET_SKIN && feet.z - 0.3 < at.z + 1 - WET_SKIN &&
    feet.y + 1.8 > at.y + 1e-4 && feet.y < at.y + (at.dryFrom ?? 1) - 1e-4)
}

module.exports = { upperWaterSlab, wetSolid, safeWaterloggedUpperSlab, sealedLowerSlab, slabShape, intersectsWetSlab, wetLowerSlab }
