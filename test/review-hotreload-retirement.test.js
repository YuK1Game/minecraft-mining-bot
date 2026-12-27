'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createHotReloader } = require('../src/host/hotreload')

test('a connection callback from a retired entry cannot keep later generations linked after a swap', async t => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'reload-links-')))
  const entry = path.join(root, 'entry.js'), child = path.join(root, 'gear.js')
  fs.writeFileSync(entry, `const gear = require('./gear')
    exports.createRuntime = () => ({ ready: gear.ready, read: () => require('./gear').ready, dispose () {} })`)
  fs.writeFileSync(child, 'exports.ready = 1')
  const manager = createHotReloader({ entry, createContext: () => ({}), maxWaitMs: 2000 })
  t.after(async () => {
    manager.stop()
    await manager.current?.dispose('cleanup')
    for (const file of [entry, child]) { delete require.cache[file]; fs.unlinkSync(file) }
    fs.rmdirSync(root)
  })
  await manager.loadInitial()
  const original = require.cache[entry], read = manager.current.read
  const active = () => assert.ok(require.cache[entry].children.includes(require.cache[child]))
  active()
  fs.writeFileSync(child, 'exports.ready = 2')
  await manager.reload()
  assert.equal(manager.current.ready, 2)
  active()
  // A callback can invoke its original require after its owner was
  // removed from require.cache. This edge is invisible to a cache scan.
  assert.equal(read(), 2)
  const second = require.cache[child]
  assert.ok(original.children.includes(second))
  fs.writeFileSync(child, "throw Error('activation rejected')")
  await assert.rejects(manager.reload(), /activation rejected/)
  assert.equal(read(), 2)
  assert.equal(manager.current.ready, 2)
  assert.equal(require.cache[child], second)
  active()
  fs.writeFileSync(child, 'exports.ready = 3')
  await manager.reload()
  active()
  assert.equal(manager.current.ready, 3)
  assert.ok(!original.children.includes(second), 'an older entry must let go of its late dependency')
  assert.equal(read(), 3)
  const third = require.cache[child]
  await manager.reload()
  assert.ok(!original.children.includes(third))
  active()
})
