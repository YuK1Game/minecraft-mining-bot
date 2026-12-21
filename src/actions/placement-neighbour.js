'use strict'

const { waterloggedSupport } = require('./house-placement')
const HAZARD = /(?:water|lava|sand$|gravel$|concrete_powder$|anvil$|scaffolding)/
const RESTING = /(?:sand$|gravel$|concrete_powder$)/

// Placing a block does not remove support from neighbouring sand or gravel.
// Both the route and the final click must reject unobserved or exposed fluids.
function placementNeighbourOk (block) {
  return block?.known === true && (!HAZARD.test(block.name) || RESTING.test(block.name)) &&
    (!block.extra?.length || waterloggedSupport(block))
}

module.exports = { placementNeighbourOk }
