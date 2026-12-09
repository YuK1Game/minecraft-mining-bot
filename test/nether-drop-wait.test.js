'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { wanted, SPENT_MS, LEAVE_MS } = require('../src/modes/nether/drop-wait')

const drop = (id, x = 1934.5) => ({ runtimeId: id, name: 'minecraft:magma_cream', position: { x, y: 72.1, z: 1461.4 } })

test('a drop that never comes into the bag is left after the steps spent on it, and asked again later', () => {
  const lines = [], ctx = { shared: {}, log: line => lines.push(line) }
  let now = 1000
  assert.equal(wanted(ctx, drop('7'), now), true)
  // Live 2026-12-10 04:00:31 JST: the same answer every 1.5 s with no step and no item.
  let asked = 0
  while (wanted(ctx, drop('7'), now += 1500)) asked++
  assert.equal(asked, SPENT_MS / 1500 - 1)
  assert.match(lines.at(-1), /magma_cream（1934, 72, 1461）は 12 秒かけても持ち物に入らないため、10 分は取りに行きません/)
  assert.equal(lines.length, 1)
  assert.equal(wanted(ctx, drop('7'), now + 60000), false)
  assert.equal(lines.length, 1)
  // another drop is its own count
  assert.equal(wanted(ctx, drop('8'), now + 60000), true)
  assert.equal(wanted(ctx, drop('7'), now + LEAVE_MS + 1), true)
})

test('a fight between two steps is not counted against the drop', () => {
  const ctx = { shared: {}, log () {} }
  let now = 0
  wanted(ctx, drop('9'), now)
  for (let i = 0; i < 3; i++) assert.equal(wanted(ctx, drop('9'), now += 60000), true) // 3 s counted for each
  assert.equal(ctx.shared.netherDropWait['9'].spent, 9000)
  assert.equal(wanted(ctx, drop('9'), now += 60000), false)
})

test('the record of drops stays bounded', () => {
  const ctx = { shared: {}, log () {} }
  for (let i = 0; i < 200; i++) wanted(ctx, drop(String(i)), i)
  assert.ok(Object.keys(ctx.shared.netherDropWait).length <= 48)
})
