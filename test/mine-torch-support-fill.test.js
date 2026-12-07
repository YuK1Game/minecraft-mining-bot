'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createMineLighting } = require('../src/modes/mining/mine-lighting')

// Live 2026-12-07 21:04-21:12 JST: the entry torch support (15338,87,11467) lay in a grass hollow one block below
// the planned surface (y88) and was received as air; the shaft waited on MINE_TORCH_SUPPORT_UNKNOWN for eight minutes.
test('an entry torch support received as air is filled before the torch', async () => {
  const solid = name => ({ known: true, name: 'minecraft:' + name, boundingBox: 'block', extra: [], runtimeId: 1 })
  const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
  const blocks = new Map()
  const get = (x, y, z) => blocks.get(`${x},${y},${z}`) ?? (y <= 86 ? solid('grass_block') : y <= 87 && !(x === 15338 && z === 11467) ? solid('grass_block') : air)
  const placed = []
  const feet = { x: 15339.5, y: 88, z: 11467.6 }
  const ctx = { cancelled: () => false, getFeet: () => feet, getBlock: get, shared: {}, memory: { early: { mine: { branch: {} } } }, log () {} }
  const actions = {
    block: p => get(p.x, p.y, p.z),
    inventory: () => ({ known: true, items: [{ slot: 0, name: 'minecraft:cobblestone', count: 32 }] }),
    done: code => ({ status: 'completed', code, serverConfirmed: true }),
    walk: async () => ({ status: 'completed', code: 'MINE_POSITION_RECEIVED', serverConfirmed: true }),
    observe: async () => ({ status: 'completed' }),
    place: async plan => { placed.push(plan); blocks.set(`${plan.position.x},${plan.position.y},${plan.position.z}`, solid('cobblestone')); return { status: 'completed', code: 'PLACED', serverConfirmed: true } },
    save: async () => true
  }
  const lighting = createMineLighting(ctx, actions)
  const p = { x: 15339, y: 88, z: 11467 }
  const torch = { position: { x: 15338, y: 88, z: 11467 }, support: { x: 15338, y: 87, z: 11467 }, face: 1, name: 'minecraft:torch' }
  const plan = { shaft: { columns: [], topY: 88, bottomY: -15 }, finish: { lightTarget: 8 } }
  const out = await lighting.finish(plan, { id: 'shaft:entry', shaft: true, clear: [p, { ...p, y: 89 }], floor: [], torch: [torch], lightTargets: [p] })
  assert.notEqual(out.code, 'MINE_TORCH_SUPPORT_UNKNOWN', JSON.stringify(out))
  assert.equal(placed[0]?.position && `${placed[0].position.x},${placed[0].position.y},${placed[0].position.z}`, '15338,87,11467', JSON.stringify(out))
  assert.equal(get(15338, 87, 11467).name, 'minecraft:cobblestone')
})
