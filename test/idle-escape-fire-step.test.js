'use strict'

// Live 2026-12-08 04:17:55-04:18:04 JST, nether (1935, 74, 1481): a ghast's fireball lit the Bot's cell, the escape
// answered no_known_escape_origin and the Bot burned without a step. The escape now steps out of fire first.
const test = require('node:test')
const assert = require('node:assert/strict')
const { stepOutOfFire, damageStopsEscape, bodyInFire } = require('../src/runtime/idle-escape/escape-port-fire')

const B = (name, box = name === 'air' || name === 'fire' ? 'empty' : 'block') => ({ known: true, name: 'minecraft:' + name, boundingBox: box, extra: [] })
function scene (fire) {
  const getBlock = (x, y, z) => y < 74 ? B('netherrack') : y > 76 ? B('netherrack') : fire && x === 1935 && y === 74 && z === 1481 ? B('fire') : B('air')
  const started = [], logs = []
  let phase = 'idle'
  const rt = {
    host: { world: { getBlock }, log: line => logs.push(line) },
    working: () => ({}), delay: async () => {},
    generationMovement: { preview: () => ({ ready: true }), snapshot: () => ({ phase }) },
    routeMovement: { start: target => { started.push(target); phase = 'awaiting_server_confirmation' }, stop: () => {} }
  }
  const st = { ensure () {}, safetyCurrent: () => true, signal: new AbortController().signal }
  return { rt, st, started, logs }
}

test('standing in fire, the escape walks to the nearest safe cell before anything else', async () => {
  const { rt, st, started, logs } = scene(true)
  const out = await stepOutOfFire(rt, st, { position: { x: 1935.5, y: 74 + 1.62, z: 1481.5 } })
  assert.equal(out?.value?.code, 'FIRE_STEP')
  assert.equal(started.length, 1)
  assert.ok(Math.hypot(started[0].x - 1935.5, started[0].z - 1481.5) <= 2.5, JSON.stringify(started[0]))
  assert.ok(logs.some(line => /足元の火から/.test(line)))
})

test('out of fire, nothing is done', async () => {
  const { rt, st, started } = scene(false)
  assert.equal(await stepOutOfFire(rt, st, { position: { x: 1935.5, y: 74 + 1.62, z: 1481.5 } }), null)
  assert.equal(started.length, 0)
})

// Live 2026-12-11 03:10:49-03:10:50 JST: the escape that began in fire was stopped by the burn itself.
test('an escape begun in fire is not stopped by the burn; elsewhere a hit still stops it', () => {
  assert.equal(damageStopsEscape(3.9, 2.9, true), false)
  assert.equal(damageStopsEscape(13.8, 7.8, false), true)
  assert.equal(damageStopsEscape(10, 10, false), false)
  const { rt } = scene(true)
  assert.equal(bodyInFire(rt, { position: { x: 1935.5, y: 74 + 1.62, z: 1481.5 } }), true)
})
