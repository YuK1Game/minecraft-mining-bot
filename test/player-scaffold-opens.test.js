'use strict'

// A scaffold block is not placed by clicking a block that opens (src/modes/player-scaffold-ports.js `bridge`).
// Live 2026-12-02 07:24-07:31 JST: standing on the base's furnace, the floor block beside it was sent against the
// furnace's side; the click opened nothing the Bot waited for and placed nothing, eighteen times in seven minutes
// (「t=minecraft:air exp=dirt held=33->33」).
const test = require('node:test')
const assert = require('node:assert/strict')
const { createScaffoldPorts } = require('../src/modes/player-scaffold-ports')

const block = name => ({ known: true, name: `minecraft:${name}`, boundingBox: name === 'air' ? 'empty' : 'block', properties: {}, extra: [] })

function scene (support) {
  // The feet on `support` at (0, 64, 0), top at y 65; the gap to fill is (0, 64, 1), a stone block beyond it at (0, 64, 2).
  const cells = new Map([['0,64,0', block(support)], ['0,64,2', block('stone')], ['0,63,1', block('stone')]])
  const getBlock = (x, y, z) => cells.get(`${x},${y},${z}`) ?? (y < 63 ? block('stone') : block('air'))
  const asked = []
  const operations = {
    inventory: { equip: async () => {} },
    interactions: {
      // As the real preview: only a solid block can be clicked.
      previewPlaceAgainst: options => { asked.push(options.clicked); const at = options.clicked; return getBlock(at.x, at.y, at.z).boundingBox === 'block' ? { ready: true } : { ready: false, errors: ['no support'] } },
      placeAgainst: async options => { cells.set(`${options.position.x},${options.position.y},${options.position.z}`, block('dirt')) }
    }
  }
  const ports = createScaffoldPorts({ operations, getBlock, getFeet: () => ({ x: 0.5, y: 65, z: 0.5 }), getInventory: () => ({ known: true, items: [{ slot: 0, name: 'minecraft:dirt', count: 8 }] }),
    getMotion: () => ({ phase: 'idle' }), pillarStep: async () => ({ ok: false }), sleep: async () => {} })
  return { ports, asked, getBlock }
}

test('the floor block beside a furnace is placed against another block, never against the furnace', async () => {
  const w = scene('furnace')
  const placed = await w.ports.bridge({ x: 0, y: 64, z: 1 }, { x: 0, y: 65, z: 0 })
  assert.ok(w.asked.every(at => !(at.x === 0 && at.y === 64 && at.z === 0)), 'the furnace is never clicked')
  assert.deepEqual(w.asked.at(-1), { x: 0, y: 64, z: 2 }, 'the stone beyond the gap is')
  assert.equal(placed, true)
  assert.equal(w.getBlock(0, 64, 1).name, 'minecraft:dirt')
})

test('on ordinary ground the block under the feet is clicked first, as before', async () => {
  const w = scene('cobblestone')
  await w.ports.bridge({ x: 0, y: 64, z: 1 }, { x: 0, y: 65, z: 0 })
  assert.deepEqual(w.asked[0], { x: 0, y: 64, z: 0 })
})
