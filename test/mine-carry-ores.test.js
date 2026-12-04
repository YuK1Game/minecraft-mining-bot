'use strict'

// Owner 2026-12-05 07:09 JST: redstone, lapis and gold are mined too, and what the branch mine digs is put in its chests
// and taken out when needed.
const test = require('node:test')
const assert = require('node:assert/strict')
const { cargo } = require('../src/modes/mining/mine-carry')

test('the ores and cave rock the branch mine digs are banked with its cargo', () => {
  const names = ['redstone', 'lapis_lazuli', 'raw_gold', 'diamond', 'emerald', 'raw_iron', 'raw_copper', 'dripstone_block', 'pointed_dripstone', 'smooth_basalt', 'amethyst_shard', 'clay_ball']
  const inventory = { known: true, items: names.map((name, slot) => ({ slot, name: `minecraft:${name}`, count: 5 })) }
  assert.deepEqual(cargo(inventory).map(row => row.name.replace('minecraft:', '')).sort(), [...names].sort())
})
