'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createMineActions } = require('../src/modes/mining/mine-actions')

// Live 2026-12-07 22:07-23:10 JST: the walk ended 0.21 m from the shaft top's middle (15339.50, 88, 11467.71), the
// confirmation wanted 0.2 m, and the Bot waited 14 minutes for a move no one made.
function makeCtx ({ walkTo }) {
  const rawState = { phase: 'spawned', dimension: 'overworld', health: 20, dead: false, profile: 'bot', realm: { id: '42' }, connectionId: 'c1', startedAt: '2026-12-07T00:00:00.000Z', runtimeEntityId: '1', lifecycle: { deathId: 0 }, position: { x: 15339.5, y: 89.62, z: 11467.71 } }
  let feet = { x: 15339.5, y: 88, z: 11467.71 }
  const walks = []
  const ctx = {
    shared: {},
    memory: { early: { mine: { branch: { plan: {}, shaft: {} } } } },
    cancelled: () => false,
    signal: new AbortController().signal,
    getBlock: (x, y, z) => y < 88 ? { known: true, name: 'minecraft:stone', boundingBox: 'block' } : { known: true, name: 'minecraft:air', boundingBox: 'empty' },
    getFeet: () => ({ ...feet }),
    hands: { walk: async to => { walks.push({ ...to }); feet = walkTo(to, walks.length); return true } },
    operations: {},
    runtime: {
      raw: () => rawState,
      mineState: () => rawState,
      inventory: () => ({ known: true, uncertain: false, items: [] }),
      mineConfirmPosition: async () => ({ serverConfirmed: true })
    }
  }
  return { ctx, walks }
}

test('a walk that stops 0.21 m off the middle steps off and back, then confirms', async () => {
  const to = { x: 15339.5, y: 88, z: 11467.5 }
  // The first two walks to the cell end short; after a step off, the walk back lands on the middle.
  const { ctx, walks } = makeCtx({ walkTo: (target, n) => n <= 2 ? { x: 15339.5, y: 88, z: 11467.71 } : { ...target } })
  const result = await createMineActions(ctx).walk(to)
  assert.equal(result.status, 'completed', JSON.stringify(result))
  assert.equal(walks.length, 4)
  assert.notDeepEqual(walks[2], to)
  assert.deepEqual(walks[3], to)
})

test('still off the middle after the settle, the Bot looks again in a few seconds instead of waiting for a move', async () => {
  const to = { x: 15339.5, y: 88, z: 11467.5 }
  const { ctx } = makeCtx({ walkTo: (target, n) => n === 3 ? { ...target } : { x: 15339.5, y: 88, z: 11467.71 } })
  const result = await createMineActions(ctx).walk(to)
  assert.equal(result.status, 'blocked')
  assert.equal(result.code, 'MINE_POSITION_UNCONFIRMED')
  assert.equal(result.retry?.kind, 'time')
})

test('a walk that lands on the middle confirms without any extra walk', async () => {
  const to = { x: 15339.5, y: 88, z: 11467.5 }
  const { ctx, walks } = makeCtx({ walkTo: target => ({ ...target }) })
  const result = await createMineActions(ctx).walk(to)
  assert.equal(result.status, 'completed')
  assert.equal(walks.length, 1)
})
