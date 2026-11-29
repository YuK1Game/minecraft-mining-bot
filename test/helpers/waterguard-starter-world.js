'use strict'

const model = require('../../src/modes/house/waterguard-blueprint')
const starter = require('../../src/modes/house/waterguard-starter-blueprint')
const { received, key } = require('./waterguard-world')

function starterWorld ({ rotation = 0, origin = { x: 100, y: 64, z: 100, blueprint: model.ID, rotation, constructionStage: 'starter' } } = {}) {
  const blocks = new Map(), steps = starter.plan(origin).placements
  for (const step of steps) for (const cell of step.expectedCells) blocks.set(key(cell.position), received(cell.nativeItem, model.propertiesFor(cell)))
  const air = received('air'), ground = received('stone')
  const getBlock = (x, y, z) => blocks.get(`${x},${y},${z}`) ?? (y < origin.y ? ground : air)
  const set = (at, block) => blocks.set(key(at), block)
  const setOpen = (step, open) => {
    // Bedrock stores the moving state in the lower door half; the upper
    // half's open bit need not follow the click.
    const previous = getBlock(step.position.x, step.position.y, step.position.z)
    set(step.position, { ...previous, properties: { ...previous.properties, open_bit: Number(open) } })
  }
  return { origin, steps, blocks, getBlock, set, setOpen, key }
}

module.exports = { starterWorld }
