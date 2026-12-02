'use strict'

// Limited geometry support: a source-water upper slab has a dry, full-height
// top. We model walking above that top, never swimming inside its lower gap.
const slabShape = (template, upper) => /_slab$/.test(template.name) && !/double/.test(template.name) &&
  template.shapes.length === 1 && template.shapes[0].every((n, i) => n === (upper ? [0, 0.5, 0, 1, 1, 1] : [0, 0, 0, 1, 0.5, 1])[i])
const sourceWater = extras => Array.isArray(extras) && extras.length === 1 && /^minecraft:(?:flowing_)?water$/.test(extras[0]?.name ?? '') &&
  extras[0].known !== false && (extras[0].properties?.liquid_depth?.value ?? extras[0].properties?.liquid_depth) === 0
const upperWaterSlab = (raw, template, extras) => raw?.known === true && slabShape(template, true) && sourceWater(extras)
// A received stair, wall or fence sharing its cell with source water (a waterlogged stair of the Waterguard's walls): its
// collision is kept and the whole cell is excluded from the body, as an exposed wet slab is; its water is never
// modeled. Refusing to read it at all stopped every prediction beside it: a jump past the porch's waterlogged stair
// froze in the air and nothing could let the Bot fall (「Waterlogged/secondary collision layers are unsupported」,
// live 2026-12-02 16:49-17:10 JST, feet (15334.8, 80.17, 11518.3) beside (15335, 80, 11517)).
const wetSolid = (raw, template, extras) => raw?.known === true && template.shapes.length > 0 && /_(?:stairs|wall|fence)$/.test(template.name) && sourceWater(extras)
const safeWaterloggedUpperSlab = raw => raw?.known === true && raw.name === 'minecraft:cobblestone_slab' &&
  (raw.properties?.['minecraft:vertical_half']?.value ?? raw.properties?.['minecraft:vertical_half']) === 'top' && sourceWater(raw.extra)

// The dependency scans below the supporting floor. A dry upper slab can
// separate the player from the wet lower slab one cell beneath it. This is
// only the buried collision shape, never permission to enter that fluid.
const sealedLowerSlab = (raw, template, cover, coverTemplate) => raw?.known === true && slabShape(template, false) && sourceWater(raw.extra) &&
  cover?.known === true && Array.isArray(cover.extra) && cover.extra.length === 0 && slabShape(coverTemplate, true)

function intersectsWetSlab (positions, feet) {
  return positions.some(at => feet.x + 0.3 > at.x + 1e-7 && feet.x - 0.3 < at.x + 1 - 1e-7 &&
    feet.z + 0.3 > at.z + 1e-7 && feet.z - 0.3 < at.z + 1 - 1e-7 &&
    feet.y + 1.8 > at.y + 1e-7 && feet.y < at.y + 1 - 1e-4)
}

module.exports = { upperWaterSlab, wetSolid, safeWaterloggedUpperSlab, sealedLowerSlab, slabShape, intersectsWetSlab }
