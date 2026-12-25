'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createDaylightRuntime } = require('../src/runtime/daylight-runtime')

test('survival player and commands-off worlds never send time or game rule requests', t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const sent = []
  for (const [botMode, enable] of [['player', true], ['quarry', false]]) {
    const shared = { botMode, worldClocks: { day: { name: 'minecraft:overworld', time: 15000 } } }
    const host = { shared, meta: { startGame: { enable_commands: enable } }, log () {}, client: { queue: (_, p) => sent.push(p) } }
    createDaylightRuntime({ host, require, raw: () => ({ phase: 'spawned' }), initialization: { onFailure: fn => t.after(fn) } })
    t.mock.timers.tick(660000)
  }
  assert.deepEqual(sent, [])
})

test('daylight monitoring reports a request and binds disabled commands to the matching reply only', t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const sent = [], logs = []
  const shared = { worldClocks: { day: { name: 'minecraft:overworld', time: 15000 } } }
  const host = { shared, log: line => logs.push(line), client: { queue: (_, p) => sent.push(p) } }
  createDaylightRuntime({ host, require, raw: () => ({ phase: 'spawned' }), initialization: { onFailure: fn => t.after(fn) } })
  t.mock.timers.tick(30000)
  assert.equal(sent.length, 2)
  assert.match(logs.at(-1), /要求しました/)
  const reply = { output: [{ message_id: 'commands.generic.disabled' }] }
  shared.diagCommandOutputs.set('other', { output: reply })
  t.mock.timers.tick(30000)
  assert.equal(logs.some(s => s.includes('無効')), false)
  shared.daylightWatch.lastFixAt = 0
  t.mock.timers.tick(30000)
  shared.diagCommandOutputs.get(sent.at(-1).origin.uuid).output = reply
  t.mock.timers.tick(60000)
  assert.equal(logs.filter(s => s.includes('無効')).length, 1)
  assert.equal(sent.length, 4)
})
