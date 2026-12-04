'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { crossingOriginGap, reconcileCrossingOrigin } = require('../src/modes/house/crossing-origin')

const eye = (x, y, z) => ({ x, y: y + 1.62, z })
// Live 2026-12-04 13:44-13:48 JST: prediction in the outer door's cell, the server's last word outside.
const live = () => ({ position: eye(15341.4, 79, 11519.5), rawServerPosition: eye(15343.6, 79, 11522.0), rawServerPositionUpdatedAt: '2026-12-04T04:44:49.000Z', positionServerConfirmed: false })

test('a prediction a block or more from the received position is put to the server, and dropped when only the received one is confirmed', async () => {
  const asked = [], dropped = []
  const runtime = { mineState: live, mineConfirmPosition: async at => { asked.push(at); return { serverConfirmed: Math.abs(at.x - 15343.6) < 0.01 } }, discardPrediction: reason => { dropped.push(reason); return true } }
  const result = await reconcileCrossingOrigin(runtime, { now: Date.parse('2026-12-04T04:48:00.000Z') })
  assert.equal(result.checked, true)
  assert.equal(result.action, 'discarded_prediction')
  assert.equal(asked.length, 2)
  assert.equal(dropped.length, 1)
})

test('a confirmed prediction is kept, and a small or confirmed gap asks nothing', async () => {
  const dropped = []
  const runtime = { mineState: live, mineConfirmPosition: async at => ({ serverConfirmed: Math.abs(at.x - 15341.4) < 0.01 }), discardPrediction: reason => { dropped.push(reason); return true } }
  assert.equal((await reconcileCrossingOrigin(runtime)).action, 'none')
  assert.equal(dropped.length, 0)
  assert.equal(crossingOriginGap({ ...live(), rawServerPosition: eye(15341.9, 79, 11519.5) }), null)
  assert.equal(crossingOriginGap({ ...live(), positionServerConfirmed: true }), null)
  let asked = 0
  const quiet = { mineState: () => ({ ...live(), rawServerPosition: eye(15341.6, 79, 11519.5) }), mineConfirmPosition: async () => { asked++; return { serverConfirmed: true } }, discardPrediction: () => true }
  assert.equal((await reconcileCrossingOrigin(quiet)).checked, false)
  assert.equal(asked, 0)
  assert.equal((await reconcileCrossingOrigin({})).checked, false)
})
