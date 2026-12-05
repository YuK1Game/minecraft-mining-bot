'use strict'

// Share the fire-like material classification across navigation, coarse travel
// and hostile reachability. A name match alone cannot prove the harmless plant:
// retain the received identity, empty bounds, secondary-layer and native-shape
// checks. Callers keep their different web/dripstone traversal policies.
const BASE_HAZARD = /lava|fire|magma|cactus|campfire|powder_snow|wither_rose|sweet_berry/
const nameOf = block => String(block?.name ?? '').replace(/^minecraft:/, '')

function knownEmptyFirefly (block, shapes = null) {
  return block?.known === true && nameOf(block) === 'firefly_bush' && block.boundingBox === 'empty' &&
    (block.extra == null || Array.isArray(block.extra) && block.extra.length === 0) &&
    (shapes === null || Array.isArray(shapes) && shapes.length === 0)
}

function terrainHazard (block, { cobweb = false, dripstone = false, shapes = null } = {}) {
  const name = nameOf(block)
  if (BASE_HAZARD.test(name)) return !knownEmptyFirefly(block, shapes)
  return cobweb && /cobweb/.test(name) || dripstone && (dripstone === 'pointed' ? /pointed_dripstone/ : /dripstone/).test(name)
}

module.exports = { terrainHazard, knownEmptyFirefly }
