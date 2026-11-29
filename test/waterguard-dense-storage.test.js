'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { pairedChest } = require('../src/modes/chest-pair')
const { createWaterguardChestEvidence } = require('../src/modes/house/waterguard-chest-evidence')

test('dense row storage requires reciprocal received pair entities and a received 54-slot container', () => {
  let scope = 'connection-a', unknown = -1, facing = 'south', slotCount = 54
  const at = x => ({ x, y: 64, z: 0 })
  const getBlock = (x, y, z) => x === unknown ? { known: false } : y === 64 && z === 0 && x >= 8 && x <= 11
    ? { known: true, name: 'minecraft:chest', properties: { 'minecraft:cardinal_direction': x === 11 ? facing : 'south' } }
    : { known: true, name: 'minecraft:air' }
  const evidence = createWaterguardChestEvidence({ getScope: () => scope, getBlock })
  const receive = (x, mate) => evidence.applyPacket('block_entity_data', { position: at(x), nbt: { id: 'Chest', x, y: 64, z: 0, pairx: mate, pairz: 0 } })
  const contents = p => p.x === 10 ? Array.from({ length: slotCount }, (_, slot) => ({ known: true, slot, count: 0 })) : null
  assert.equal(pairedChest(getBlock, at(10), contents), null, 'an ambiguous row cannot borrow 54-slot contents to invent a pair')
  assert.equal(pairedChest(getBlock, at(10), contents, evidence.pairAt), null)
  receive(10, 11)
  assert.equal(pairedChest(getBlock, at(10), contents, evidence.pairAt), null, 'one entity is insufficient')
  receive(11, 10)
  assert.deepEqual(pairedChest(getBlock, at(10), contents, evidence.pairAt), at(11))
  assert.deepEqual(pairedChest(getBlock, at(11), contents, evidence.pairAt), at(10))
  slotCount = 27
  assert.equal(pairedChest(getBlock, at(10), contents, evidence.pairAt), null)
  slotCount = 54; unknown = 11
  assert.equal(pairedChest(getBlock, at(10), contents, evidence.pairAt), null)
  unknown = -1; facing = 'north'
  assert.equal(pairedChest(getBlock, at(10), contents, evidence.pairAt), null)
  facing = 'south'; receive(11, 9)
  assert.equal(pairedChest(getBlock, at(10), contents, evidence.pairAt), null, 'contradictory entity evidence invalidates the old mate')
  receive(10, 11); receive(11, 10); scope = 'connection-b'
  assert.equal(pairedChest(getBlock, at(10), contents, evidence.pairAt), null, 'a new connection must receive both entities again')
})
