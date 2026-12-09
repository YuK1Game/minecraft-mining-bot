'use strict'
// A long-travel carved step is dug with a full bag (the drop is left); an ordinary dig still refuses (live 2026-12-09 20:58 JST).
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), Module = require('node:module')
const { createMining } = require('../src/actions/mining')
const file = path.join(__dirname, 'owned-camp-return.test.js'), m = new Module(file, module); m.filename = file; m.paths = Module._nodeModulePaths(path.dirname(file)); m._compile(fs.readFileSync(file, 'utf8').split('\ntest(')[0] + '\nmodule.exports={fixture}', file)
function scene () {
  const f = m.exports.fixture()
  for (let x = 1; x <= 8; x++) for (let z = -8; z <= 8; z++) for (const [y, name] of [[65, 'minecraft:stone'], [66, 'minecraft:dirt'], [67, 'minecraft:grass_block']]) f.changes.set(`${x},${y},${z}`, { ...f.block(x, y, z, name), diggable: true, natural: true, hardness: 0.5 })
  f.state.inventory.items = Array.from({ length: 36 }, (_, slot) => ({ slot, name: 'minecraft:magma_cream', count: 64 }))
  const mining = createMining({ getState: () => f.state, world: f.world, getRawItem: () => null, getInput: () => ({ stats: () => ({ running: false, target: null }), start () { throw Error('preview') }, sendAction () { throw Error('preview') } }) })
  return mining
}
const errors = p => (p.errors ?? []).join(' ') + String(p.reason ?? '')
test('full bag: a travel step is not refused as full, an ordinary dig is', () => {
  const mining = scene()
  assert.match(errors(mining.preview([{ x: 1, y: 67, z: 0 }])), /持ち物が満杯/)
  assert.doesNotMatch(errors(mining.preview([{ x: 1, y: 67, z: 0, travelStep: true }])), /持ち物が満杯/)
})
