'use strict'

// Live 2026-12-08 02:20-02:31 JST: for flint the gathering took gravel by an open side, walked within 2.7 m of it,
// and each dig was refused 「射程内の採掘面への視線が遮られているか、未取得です」 (24 times, flint 0/5, arrows held at 15/32).
// Gravel and sand now count only with a stand whose eye sees a face, and the walk goes to that stand.
const test = require('node:test')
const assert = require('node:assert/strict')
const { collect } = require('../src/modes/dragon-supply-gather')
const { createDigWorld } = require('./helpers/dig-world')

const LEFT = /を掘れなかったため、しばらくほかを先に試します/
const key = cell => `${cell.x},${cell.y},${cell.z}`

test('gravel high in a cliff face, with no stand in reach of it, is passed over for gravel that can be reached', async () => {
  const high = { x: 4, y: 69, z: 0 }, low = { x: -7, y: 64, z: 0 }
  const outside = (x, y, z) => {
    if (key({ x, y, z }) === key(high) || key({ x, y, z }) === key(low)) return 'gravel'
    if (y < 64) return 'stone'
    if (x >= 4 && y <= 74) return 'stone'
    return 'air'
  }
  const w = createDigWorld({ x0: 0, z0: 0, feet: { x: 0.5, y: 64, z: 0.5 }, rows: {}, legend: {} }, { outside })
  const sought = []
  const approach = w.ctx.hands.approach
  w.ctx.hands.approach = async (to, ...rest) => { sought.push(key({ x: Math.floor(to.x), y: Math.floor(to.y), z: Math.floor(to.z) })); return approach(to, ...rest) }
  await collect(w.ctx, 'flint')
  assert.equal(sought.includes(key(high)), false, `walked toward the gravel out of reach: ${sought}`)
  assert.deepEqual(w.minedNames, ['gravel'])
  assert.equal(w.getBlock(low.x, low.y, low.z).name, 'minecraft:air')
  assert.equal(w.getBlock(high.x, high.y, high.z).name, 'minecraft:gravel')
  assert.equal(w.lines.some(line => LEFT.test(line)), false, w.lines.join('\n'))
})
