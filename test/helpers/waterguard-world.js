'use strict'

const model = require('../../src/modes/house/waterguard-blueprint')
const registry = require('prismarine-registry')('bedrock_1.26.60')
const key = at => `${at.x},${at.y},${at.z}`
const cache = new Map()
function received (name, properties = {}, extra = []) {
  name = name.replace(/^minecraft:/, '')
  const stamp = `${name}:${JSON.stringify(properties)}`
  if (!cache.has(stamp)) {
    const definition = registry.blocksByName[name]
    if (!definition) throw new Error(`Missing block ${name}`)
    let resolved = null
    for (let id = definition.minStateId; id <= definition.maxStateId; id++) {
      const candidate = Object.fromEntries(Object.entries(registry.blockStates[id].states).map(([k, v]) => [k, v.value]))
      if (Object.entries(properties).every(([k, v]) => candidate[k] === v)) { resolved = candidate; break }
    }
    if (!resolved) throw new Error(`Missing state ${stamp}`)
    cache.set(stamp, { known: true, name: `minecraft:${name}`, properties: resolved, boundingBox: definition.boundingBox ?? (name === 'air' ? 'empty' : 'block'), extra: [] })
  }
  return { ...cache.get(stamp), properties: { ...cache.get(stamp).properties }, extra: structuredClone(extra) }
}

function waterguardWorld ({ rotation = 0, wet = true, origin = { x: 100, y: 64, z: 100, blueprint: model.ID, rotation } } = {}) {
  const blocks = new Map(), steps = model.placements(origin)
  for (const step of steps) for (const cell of step.expectedCells) {
    const water = wet && cell.state.waterlogged === true ? [received('water', { liquid_depth: 0 })] : []
    blocks.set(key(cell.position), received(cell.nativeItem, model.propertiesFor(cell), water))
  }
  const air = received('air'), ground = received('stone')
  const getBlock = (x, y, z) => blocks.get(`${x},${y},${z}`) ?? (y < origin.y ? ground : air)
  const set = (at, block) => blocks.set(key(at), block)
  const setOpen = (step, open) => { for (const cell of step.cells) { const previous = getBlock(cell.x, cell.y, cell.z); set(cell, { ...previous, properties: { ...previous.properties, open_bit: Number(open) } }) } }
  return { origin, steps, blocks, getBlock, set, setOpen, key }
}

module.exports = { waterguardWorld, received, key }
