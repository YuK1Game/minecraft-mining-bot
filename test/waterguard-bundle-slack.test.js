'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { bundleAmount, SLACK } = require('../src/modes/house/bundle-slack')

// Live 2026-12-02 00:06-01:31 JST: 308 fetched, 295-306 held a minute later, six trips to the mine.
test('a short cobblestone part of the closing bundle is fetched with room to spare; other parts at their count', () => {
  assert.equal(bundleAmount({ nativeItem: 'minecraft:cobblestone' }, 308), 308 + SLACK.cobblestone)
  assert.equal(bundleAmount({ item: 'cobblestone' }, 10), 10 + SLACK.cobblestone)
  assert.equal(bundleAmount({ nativeItem: 'minecraft:stone_stairs' }, 177), 177)
  assert.equal(bundleAmount({ nativeItem: 'minecraft:iron_door' }, 2), 2)
})
