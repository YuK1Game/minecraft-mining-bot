'use strict'

// Native Bedrock properties and collision boxes from the installed registry.
// State IDs only index this table; callers send received world runtime IDs.
const NORMAL = [{ x: 0, y: -1, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: -1 }, { x: 0, y: 0, z: 1 }, { x: -1, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }]
let registry
const definitions = new Map()
const value = v => v && typeof v === 'object' && 'value' in v ? v.value : v
const equal = (a, b) => a === b || typeof a === 'boolean' && Number(a) === b || typeof b === 'boolean' && a === Number(b)
const propertiesMatch = (expected, actual) => !!actual && Object.entries(expected ?? {}).every(([key, v]) => Object.hasOwn(actual, key) && equal(v, actual[key]))

function statesOf (fullName) {
  const name = String(fullName ?? '').replace(/^minecraft:/, '')
  if (definitions.has(name)) return definitions.get(name)
  registry ??= require('prismarine-registry')('bedrock_1.26.60')
  const definition = registry.blocksByName[name]
  const states = []
  if (definition) for (let id = definition.minStateId; id <= definition.maxStateId; id++) {
    const state = registry.blockStates[id]
    if (state?.name.replace(/^minecraft:/, '') === name) states.push({ id, properties: Object.fromEntries(Object.entries(state.states ?? {}).map(([key, v]) => [key, value(v)])) })
  }
  definitions.set(name, { name, definition, states })
  return definitions.get(name)
}

function possibleProperties (name, properties) {
  if (!properties || typeof properties !== 'object' || Array.isArray(properties) || Object.keys(properties).length > 16) return false
  return statesOf(name).states.some(state => propertiesMatch(properties, state.properties))
}

function receivedBoxes (block) {
  if (block?.known !== true || !block.properties) return null
  const { name, definition, states } = statesOf(block.name)
  const state = states.find(row => Object.keys(row.properties).length === Object.keys(block.properties).length && propertiesMatch(row.properties, block.properties))
  if (!state || !definition) return null
  // Buttons have an empty collision box but a small, solid selection face.
  if (/button$/.test(name ?? '')) {
    const face = block.properties.facing_direction, n = NORMAL[face]
    if (!n) return null
    const thickness = equal(block.properties.button_pressed_bit, true) ? 1 / 16 : 2 / 16
    const box = [5 / 16, 6 / 16, 5 / 16, 11 / 16, 10 / 16, 11 / 16]
    const axis = n.x ? 0 : n.y ? 1 : 2, sign = n.x || n.y || n.z
    box[axis] = sign > 0 ? 0 : 1 - thickness
    box[axis + 3] = sign > 0 ? thickness : 1
    return [box]
  }
  const mapping = registry.blockCollisionShapes?.blocks?.[name]
  const shapeId = Array.isArray(mapping) ? mapping[state.id - definition.minStateId] : mapping
  const boxes = registry.blockCollisionShapes?.shapes?.[shapeId]
  return Array.isArray(boxes) && boxes.every(box => Array.isArray(box) && box.length === 6 && box.every(Number.isFinite)) ? boxes : null
}

function receivedFaceContains (block, face, point) {
  const n = NORMAL[face], boxes = receivedBoxes(block)
  if (!n || !point || !boxes) return false
  const axis = n.x ? 0 : n.y ? 1 : 2, index = axis + ((n.x || n.y || n.z) > 0 ? 3 : 0)
  const values = [point.x, point.y, point.z]
  return boxes.some(box => Math.abs(box[index] - values[axis]) < 1e-6 && values.every((v, i) => i === axis || v >= box[i] - 1e-6 && v <= box[i + 3] + 1e-6))
}

module.exports = { propertiesMatch, possibleProperties, receivedBoxes, receivedFaceContains, NORMAL }
