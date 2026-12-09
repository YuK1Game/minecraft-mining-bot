'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { barrenRest, caught, createCastRecord, REST_MS, MAX_REST_MS } = require('../src/modes/fishing/fishing-rest')

test('each session without a catch doubles the rest, up to two hours; a catch starts over', () => {
  const state = {}
  assert.equal(barrenRest(state), REST_MS)
  assert.equal(barrenRest(state), REST_MS * 2)
  assert.equal(barrenRest(state), REST_MS * 4)
  for (let i = 0; i < 20; i++) barrenRest(state)
  assert.equal(barrenRest(state), MAX_REST_MS)
  caught(state)
  assert.equal(barrenRest(state), REST_MS)
})

test('the record of a cast names the bobber heights, each event once per receipt, and the wait', () => {
  let clock = 0
  const cast = createCastRecord(() => clock)
  const hook = { position: { y: 62.9 }, lastEvent: null }
  cast.see(hook)
  hook.position.y = 62.31; hook.lastEvent = { event: 'fish_hook_position', time: 100 }
  cast.see(hook); cast.see(hook)
  hook.lastEvent = { event: 'fish_hook_position', time: 200 }
  cast.see(hook)
  hook.lastEvent = { event: 'fish_hook_tease', time: 300 }
  cast.see(hook)
  clock = 4200
  const text = cast.text({ bite: 'entity_event:fish_hook_tease' })
  assert.match(text, /当たり=entity_event:fish_hook_tease/)
  assert.match(text, /待ち 4\.2 秒/)
  assert.match(text, /62\.31〜62\.90/)
  assert.match(text, /fish_hook_position×2・fish_hook_tease×1/)
  assert.match(createCastRecord(() => 0).text({ vanished: true }), /当たり=なし.*未受信.*なし・浮きが消えました/)
})

test('the record says where the bobber ended: its cell, the cell under it and the water aimed at', () => {
  const cast = createCastRecord(() => 0)
  cast.see({ position: { x: 15311.4, y: 71.0, z: 11500.6 } })
  const getBlock = (x, y, z) => ({ name: y === 71 ? 'minecraft:air' : 'minecraft:grass_block' })
  const text = cast.text({ getBlock, water: { x: 15310, y: 70, z: 11500 } })
  assert.match(text, /浮きの位置 \(15311\.4, 71\.00, 11500\.6\) のマス air・その下 grass_block・狙った水 \(15310, 70, 11500\)/)
})
