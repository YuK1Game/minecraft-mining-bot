'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createChest } = require('../src/actions/chest')
const { currentLifeId } = require('../src/common/life-identity')

// Live 2026-12-24 18:24-18:39 JST: after a restart, with no death seen yet, the chest named its life by the food's own
// receipt (foodKnownLife: a /status receipt the resume path prepares), and that stayed unknown for fifteen minutes.
// Every open of the house's chest ended 「予備のラージチェストの54枠を受信できません（CONTAINER_LIFE_UNCONFIRMED）」,
// the death's recovery stood at the chest and the night was spent beside it, not in the bed. After the next restart
// the same chest opened six seconds after the login. The chest now names its life as the armour does: by the one life
// identity of the runtime (common/life-identity.js), the Host's own counter of the current connection.
const source = fs.readFileSync(process.env.RUNTIME_TEST_SOURCE ?? path.join(__dirname, '../src/runtime.js'), 'utf8')

test('the runtime gives the chest the one life identity, not the food receipt', () => {
  const line = source.split('\n').find(row => row.includes('const chest = createChest({'))
  assert.ok(line, 'the chest is created in the runtime')
  assert.match(line, /deathId: actualLifeId\(\)/)
  assert.doesNotMatch(line, /foodKnownLife/)
})

function chestWith (deathId) {
  const state = { phase: 'spawned', profile: 'bot', realm: { id: '21225335' }, connectionId: 'c-1', startedAt: '2026-12-24T09:24:32.000Z', runtimeEntityId: '14000', dimension: 'overworld', lifecycle: { deathId, dead: false }, gameMode: 'survival', health: 12.1, position: { x: 230.5, y: 119.62, z: 129.5 }, inventory: { known: true, items: [] } }
  const empty = () => ({ network_id: 0, count: 0, metadata: 0, has_stack_id: false, block_runtime_id: 0, extra: { has_nbt: false, can_place_on: [], can_destroy: [] } })
  const crafting = { snapshot: () => ({ authority: true, inventoryKnown: true, pendingRequestId: null, openContainer: null }), rawItem: empty, applyPacket: () => {} }
  const block = { x: 230, y: 118, z: 128, known: true, name: 'minecraft:chest', runtimeId: 7, extra: [] }
  const chest = createChest({ client: { queue: () => {} }, getState: () => state, world: { getBlock: () => ({ ...block }) }, crafting,
    interactions: { openChest: () => new Promise(() => {}), cancel: () => {} }, timeoutMs: 100, allocateRequestId: () => -1, onInventory: () => {} })
  // A refusal may come before the first await: both shapes end as a rejection here.
  return { open: position => { try { return Promise.resolve(chest.open(position)) } catch (error) { return Promise.reject(error) } } }
}

test('a first life after a restart, named by the Host counter of this connection, may open a chest', async () => {
  const life = currentLifeId({ hostLife: { connectionId: 'c-1', deathId: 0, dead: false }, connectionId: 'c-1', respawnRecord: null })
  assert.equal(life, 0)
  const opened = chestWith(life).open({ x: 230, y: 118, z: 128 })
  // Whatever the window does next, the open is not refused for an unknown life.
  const outcome = await Promise.race([opened.then(() => 'opened', error => error.message), new Promise(resolve => setTimeout(() => resolve('waiting'), 50))])
  assert.doesNotMatch(String(outcome), /lifeの確認が必要|接続・Realm・自己ID/)
  // An unknown life (what the food receipt gave) is still refused by the chest itself.
  await assert.rejects(chestWith(null).open({ x: 230, y: 118, z: 128 }), /lifeの確認が必要/)
})
