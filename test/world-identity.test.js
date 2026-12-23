'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createWorldIdentityGuard, inspectWorldIdentity, seedKey } = require('../src/host/world-identity')

const OLD = '2554692787878617770'
const NEW = '-1234567890123'
function workspace () {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'world-identity-'))
  fs.mkdirSync(path.join(root, '.local'))
  return root
}
const put = (root, rel, value) => { const file = path.join(root, '.local', rel); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)) }
const exists = (root, rel) => fs.existsSync(path.join(root, '.local', rel))
const checkpoint = seed => ({ version: 2, scope: JSON.stringify(['main', '12345', seed]), value: {} })

test('seeds compare the same whether signed, unsigned or BigInt', () => {
  assert.equal(seedKey(-1n), seedKey('18446744073709551615'))
  assert.equal(seedKey(BigInt(OLD)), seedKey(OLD))
  assert.equal(seedKey(null), null)
})

test('a first start with no records adopts the world', () => {
  const root = workspace()
  const guard = createWorldIdentityGuard({ root })
  assert.equal(guard.observe({ seed: BigInt(NEW) }), false)
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, '.local', 'world-identity.json'), 'utf8')).seed, seedKey(NEW))
})

test('legacy records of another world are archived at exit, kept records stay', () => {
  const root = workspace()
  put(root, 'player-base.json', { chest: { x: 1, y: 2, z: 3 } })
  put(root, 'chest-index/realm-12345.json', {})
  put(root, 'dragon-expedition/a.json', checkpoint(OLD))
  put(root, 'depot-main-12345-overworld.json', {})
  put(root, 'mode.json', { mode: 'player' })
  put(root, 'player-play.json', { playing: true })
  put(root, 'bot.log', 'x')
  const logs = []
  const guard = createWorldIdentityGuard({ root, log: text => logs.push(text), now: () => new Date('2026-12-24T04:00:00Z') })
  assert.equal(guard.observe({ seed: BigInt(NEW) }), true)
  assert.equal(guard.pending(), true)
  assert.ok(exists(root, 'player-base.json'), 'nothing moves before exit')
  put(root, 'world-map/realm.json', {}) // written during cleanup
  const result = guard.finish()
  assert.deepEqual(result.failed, [])
  assert.match(result.target, /world-2554692787878617770-20261224T040000Z$/)
  for (const rel of ['player-base.json', 'chest-index', 'dragon-expedition', 'depot-main-12345-overworld.json', 'world-map']) {
    assert.equal(exists(root, rel), false, rel)
    assert.ok(fs.existsSync(path.join(result.target, rel)), rel)
  }
  for (const rel of ['mode.json', 'player-play.json', 'bot.log']) assert.ok(exists(root, rel), rel)
  assert.match(logs[0], /別のワールド/)
  // The next process starts clean in the new world.
  assert.equal(createWorldIdentityGuard({ root }).observe({ seed: BigInt(NEW) }), false)
})

test('records of the same world stay where they are', () => {
  const root = workspace()
  put(root, 'player-base.json', {})
  put(root, 'dragon-expedition/a.json', checkpoint(NEW))
  assert.equal(createWorldIdentityGuard({ root }).observe({ seed: BigInt(NEW) }), false)
  assert.ok(exists(root, 'player-base.json'))
  // Once recorded, the identity file decides.
  assert.equal(inspectWorldIdentity({ root, startGame: { seed: BigInt(OLD) } }).changed, true)
})

test('legacy records with no expedition checkpoint are adopted, not moved', () => {
  const root = workspace()
  put(root, 'player-base.json', {})
  assert.equal(createWorldIdentityGuard({ root }).observe({ seed: 7n }), false)
  assert.ok(exists(root, 'player-base.json'))
})
