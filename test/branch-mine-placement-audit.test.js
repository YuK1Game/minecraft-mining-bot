'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { plannerWorld } = require('./helpers/branch-mine-planner-world')
const { createMinePlacementAudit } = require('../src/modes/mining/mine-placement-audit')

const position = { x: 19, y: -53, z: -15 }
function fixture () {
  const w = plannerWorld()
  w.put(position, 'air')
  const shared = { playerWanted: true }, sent = []
  const rt = {
    inputStream: { stats: () => ({ actionRevision: 9, queuedActions: 0, queuedTransaction: false }) },
    host: { shared, world: w.world, client: { queue: (name, request) => sent.push({ name, request }) } },
    quarryState: w.getState, requireIdle () {},
    requestInventoryResyncWithReceipt: async source => {
      const request = { requestedAt: new Date().toISOString(), source, scope: { id: 1 } }
      shared.inventoryResync = { lastRequest: { ...request, requestSent: true, freshMainObserved: true,
        status: 'FRESH_MAIN_OBSERVED', observedAt: request.requestedAt } }
      return request
    }
  }
  return { ...w, rt, sent, audit: createMinePlacementAudit(rt) }
}

test('mine placement audit asks only for the native section and waits for fresh matching air and inventory', async () => {
  const f = fixture()
  const pending = f.audit(position)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.sent, [{ name: 'subchunk_request', request: {
    dimension: 0, origin: { x: 1, y: -4, z: -1 }, requests: [{ x: 0, y: 0, z: 0 }]
  } }])
  f.section(0, -4, -1, 'air')
  f.section(1, -4, -1, 'air')
  const out = await pending
  assert.equal(out.target.serverConfirmed, true)
  assert.equal(out.target.kind, 'received_mine_air')
  assert.ok(out.inventoryObservedAt)
})

test('an automatic full refresh from the same life after the intent suffices, but cannot replace fresh terrain', async () => {
  for (const mode of ['same', 'old', 'death', 'noCount']) {
    const f = fixture(), s = f.getState(), now = Date.now()
    const prior = await f.rt.requestInventoryResyncWithReceipt('automatic')
    const ledger = f.rt.host.shared.inventoryResync
    const scope = { ...s, realmId: s.realm.id, deathId: mode === 'death' ? 1 : 0 }
    Object.assign(ledger.lastRequest, { scope, fullCountAtSend: 3 })
    ledger.actualFullCount = mode === 'noCount' ? 3 : 4
    let requests = 0
    f.rt.requestInventoryResyncWithReceipt = async () => { requests++; throw Error('missing') }
    const pending = f.audit(position, { after: mode === 'old' ? Date.parse(prior.requestedAt) : now - 500 })
    await new Promise(resolve => setImmediate(resolve))
    f.section(1, -4, -1, 'air')
    const result = await pending
    assert.equal(!!result?.target.serverConfirmed, mode === 'same')
    assert.equal(requests, mode === 'same' ? 0 : 1)
  }
})

test('stale air, changed lives, solid terrain, and a cancelled observation cannot settle a mine placement', async () => {
  for (const mode of ['stale', 'life', 'solid', 'cancel']) {
    const f = fixture(), controller = new AbortController()
    const pending = f.audit(position, { signal: controller.signal })
    await new Promise(resolve => setImmediate(resolve))
    if (mode === 'life') f.current.lifecycle.deathId++
    if (mode === 'stale') f.section(1, -3, -1, 'air')
    if (mode === 'cancel' || mode === 'stale') controller.abort()
    else f.section(1, -4, -1, mode === 'life' ? 'air' : 'stone')
    assert.equal(await pending, null)
    assert.equal(f.sent.length, 1)
  }
})
