'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { rehearsalWorld, rehearse } = require('./helpers/waterguard-rehearsal-world')
const { runWaterguard, progressOf } = require('../src/modes/house/waterguard-runtime')
const starter = require('../src/modes/house/waterguard-starter-blueprint')

const describe = (w, state) => () => ({ feet: w.feet(), stage: state.stage, failures: state.failures, pending: state.pending ?? null, verified: state.verifiedPairs, lastVerify: state.lastVerifyFailure ?? null,
  refusals: [...new Set(w.refusals ?? [])].slice(-6), lines: w.lines.slice(-8) })

// The whole starter, to its registration. Not in the strict lanes yet: run with REHEARSAL_FULL=1.
// Findings of the first rehearsals (2026-11-30), on the Realm's own plot:
// 1. the first chest pair was opened on every look and the second never reached (fixed, house-large-chests.js);
// 2. acacia leaves at +5 and +6 over the starter's roof left nowhere to stand on it; the last roof slabs answered
//    「No safe route found」 without end after 206 placements (fixed, waterguard-runtime.js `canopyOver`);
// 3. after 241 placements the last roof corner slab's stands lay on the roof behind leaves at +5/+6 over its west half;
//    nothing hung right over that slab and every dig-and-build way ended at its limit (fixed, waterguard-runtime.js
//    `canopyOverRoof`: the nearest tree part over the built roof is cut from the roof);
// 4. then every cell stood but the door the Bot had walked through stayed open, and the starter has no toggle step: the
//    check waited on it without end (fixed, waterguard-runtime.js: an open starter door is closed).
if (process.env.REHEARSAL_FULL === '1') {
  for (const start of ['plot', 'pit']) {
    test(`dress rehearsal: the starter base is built on the Realm's received plot, starting ${start === 'pit' ? 'in the pocket ten below it' : 'beside it'}, without a standstill`, async t => {
      const w = rehearsalWorld(t, { start }), state = progressOf(w.ctx)
      const selected = await runWaterguard(w.ctx, { findSite: async () => ({ ...w.origin }) })
      assert.equal(selected.code, 'WATERGUARD_SITE_SELECTED')
      const out = await rehearse({ step: () => runWaterguard(w.ctx), done: () => state.starter?.ready === true, describe: describe(w, state) })
      assert.equal(starter.inspect(w.getBlock, state.origin).geometryComplete, true)
      assert.equal(state.verifiedPairs.length, 2, 'both chest pairs proved without a named partner')
      assert.ok(out.ticks > 0)
    })
  }
}

// What the rehearsal already holds: everything up to the roof, with the strict mining check and unnamed chests.
test('dress rehearsal: on the received plot the build reaches its roof and proves both unnamed chest pairs', async t => {
  const w = rehearsalWorld(t, { start: 'pit' }), state = progressOf(w.ctx)
  await runWaterguard(w.ctx, { findSite: async () => ({ ...w.origin }) })
  await rehearse({ step: () => runWaterguard(w.ctx), done: () => state.verifiedPairs.length === 2 && w.places.length >= 200, describe: describe(w, state) })
  assert.equal(state.verifiedPairs.length, 2)
  assert.ok(w.feet().y >= w.origin.y, 'out of the pocket by the dig-and-build walk')
  assert.deepEqual([...new Set(w.refusals)], [], 'the real mining check refused nothing the build asked for')
})
