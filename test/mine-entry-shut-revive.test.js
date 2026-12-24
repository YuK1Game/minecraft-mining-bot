'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createMineGeometry } = require('../src/modes/mining/mine-geometry')
const { createMineState } = require('../src/modes/mining/mine-state')
const { compactSite } = require('../src/modes/mining/mine-sites')
const { nearest, reviveSite } = require('../src/modes/mining/mine-revive')
const { noteEntry } = require('../src/modes/mining/mine-needs')

const scope = { profile: 'test', realmId: 'r', dimension: 'overworld' }
const plan = (x) => createMineGeometry({ scope, anchor: { x, z: 32 }, direction: 'east', surfaceY: 70, upperY: 16, lowerY: -55, width: 128, length: 128 })
const branch = (x) => { const p = plan(x); return { plan: p, progress: { upper: createMineState(p, { layer: 'upper' }) }, shaft: { confirmed: true }, storage: { pairs: { a: true } } } }
const refused = { status: 'blocked', code: 'MINE_ENTRY_UNREACHABLE' }

// Live 2026-12-11 18:33 JST: the retired upper mine at (15358, 11501) was taken up again for raw iron, its entrance floor
// gone with air under it, and 「採掘場の入口の床と頭上を再確認します」 held the Bot there.
test('a mine retired for a refused way in stays retired; a parked one shut is passed over until the shut ends', () => {
  const near = branch(-64), far = branch(400)
  assert.equal(noteEntry(near, refused, 0), false)
  assert.equal(noteEntry(near, refused, 1000), true)
  near.retiring = 'MINE_ENTRY_UNREACHABLE'
  const sites = [compactSite(near), compactSite(far)]
  assert.ok(sites[0].entryShut, 'the shut is kept with the site')
  const home = { x: -64, z: 32 }
  const during = nearest(sites, scope, home, 'raw_iron', null, 2000)
  assert.ok(!during.includes(sites[0]), 'the shut mine is not taken')
  const after = nearest(sites, scope, home, 'raw_iron', null, 1000 + 10 * 60000)
  assert.ok(!after.includes(sites[0]), 'retired for its way in, it stays retired after the shut (live 2026-12-11 19:03 JST)')
  const parked = compactSite(branch(-64))
  parked.entryShut = { at: 0, until: 5000, code: 'MINE_ENTRY_UNREACHABLE', shuts: 1 }
  assert.ok(!nearest([parked], scope, home, 'raw_iron', null, 4000).length, 'a parked mine is passed over while shut')
  assert.equal(nearest([parked], scope, home, 'raw_iron', null, 5000)[0], parked, 'and taken again after')
  const revived = reviveSite(JSON.parse(JSON.stringify(parked)))
  assert.equal(revived.entryShut.shuts, 1, 'the next refusal shuts it for longer')
})

// Live 2026-12-24 17:20 to 12-25 02:48 JST: the night counted as the entrance's stall, and every site of the new world was
// retired at nightfall with MINE_ENTRANCE_STALLED, three of them 18-23 m from the bed with nothing dug.
test('a site retired as stalled at its entrance is taken up once more, nearest the home first; a second such retirement is final', () => {
  const home = { x: -64, z: 32 }
  const near = branch(-64), far = branch(400)
  for (const one of [near, far]) Object.assign(one, { shaft: { depth: 70, landings: {}, entryStalled: 2 }, storage: { pairs: {} }, retiring: 'MINE_ENTRANCE_STALLED' })
  const sites = [compactSite(far), compactSite(near)]
  assert.deepEqual(nearest(sites, scope, home, 'raw_iron', null, 0), [sites[1], sites[0]])
  const revived = reviveSite(JSON.parse(JSON.stringify(sites[1])))
  assert.equal(revived.entryRetried, true)
  assert.equal(revived.shaft.entryStalled, undefined, 'its stall counts begin anew')
  assert.equal(revived.retiring, undefined)
  revived.retiring = 'MINE_ENTRANCE_STALLED'
  const again = compactSite(revived)
  assert.equal(again.entryRetried, true, 'the retry is kept with the site')
  assert.deepEqual(nearest([again], scope, home, 'raw_iron', null, 0), [], 'retired at its entrance again, it stays retired')
  assert.equal(reviveSite(JSON.parse(JSON.stringify({ ...again, retireReason: undefined }))).entryRetried, true, 'taken up for another reason, the retry stays spent')
  // Other reasons stay final, as before.
  const other = branch(-64)
  other.retiring = 'MINE_SHAFT_LANDING_UNSUPPORTED'
  assert.deepEqual(nearest([compactSite(other)], scope, home, 'raw_iron', null, 0), [])
})
