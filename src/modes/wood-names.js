'use strict'

// Bedrock names the column of a giant mushroom mushroom_stem. Only the
// two Nether tree stems produce planks alongside the ordinary log types.
const TRUNK = /^(?:minecraft:)?(?:(?!stripped_)[a-z_]+_log|(?:crimson|warped)_stem)$/
const LOG = /^(?:minecraft:)?(?:[a-z_]+_log|(?:stripped_)?(?:crimson|warped)_stem)$/
const WOOD = /^(?:minecraft:)?(?:[a-z_]+_(?:log|wood|hyphae)|(?:stripped_)?(?:crimson|warped)_stem)$/
module.exports = { TRUNK, LOG, WOOD }
