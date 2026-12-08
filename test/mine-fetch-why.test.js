'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { sayWhy } = require('../src/modes/mining/mine-fetch-why')

test('an ore banked in a parked mine and mined again says once which guard held the trip', () => {
  const pos = { x: 15358, y: 16, z: 11503 }
  const site = { plan: { id: 'p6', scope: null, shaft: { approach: { x: 15358.5, z: 11501.5 } }, storage: [{ layer: 'upper', pairs: [{ id: 'upper:cargo-0', positions: [pos] }] }] },
    shaft: { depth: -55 }, storage: { pairs: { 'upper:cargo-0': { slots: 54 } } } }
  const lines = []
  const ctx = {
    memory: { early: { mine: { sites: [site], branch: { segmentTask: { stepId: 's' } } } } },
    shared: { playerChestMemory: { seen: new Map([['15358,16,11503', [{ name: 'minecraft:raw_gold', count: 4, slot: 0 }]]]) } },
    runtime: { raw: () => ({ dimension: 'overworld' }) },
    getFeet: () => ({ x: 15300, y: -15, z: 11450 }),
    log: line => lines.push(line)
  }
  sayWhy(ctx, 'raw_gold', 4, { held: 0, stockFirst: true })
  sayWhy(ctx, 'raw_gold', 4, { held: 0, stockFirst: true })
  assert.equal(lines.length, 1)
  assert.match(lines[0], /raw_gold は採掘場のチェストに 4 個/)
  assert.match(lines[0], /site:upper:4/)
  assert.match(lines[0], /stockFirst/)
  assert.match(lines[0], /segmentTask/)
})

// Live 2026-12-09 02:19-02:29 JST: raw_iron 9 banked (upper 5, lower 4) was passed by for 10 to mine, five times.
test('half or more of what is missing banked is fetched before mining', () => {
  const { bankedEnough } = require('../src/modes/mining/mine-fetch')
  assert.equal(bankedEnough(9, 10), true)
  assert.equal(bankedEnough(5, 10), true)
  assert.equal(bankedEnough(4, 10), false)
  assert.equal(bankedEnough(0, 1), false)
  assert.equal(bankedEnough(3, 0), true)
})
