'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { noteEntry, entryShut } = require('../src/modes/mining/mine-needs')

const refused = { status: 'blocked', code: 'MINE_ENTRY_UNREACHABLE' }
// Live 2026-12-10 16:48-18:03 and 21:15-21:20 JST: the entrance refused for 74 minutes, then again for the logs.
test('a mine refused twice within ten minutes is shut for ten, and an entry that works opens it', () => {
  const mine = {}
  assert.equal(noteEntry(mine, refused, 0), false, 'once is a look')
  assert.equal(entryShut(mine, 1), false)
  assert.equal(noteEntry(mine, { status: 'blocked', code: 'MINE_LADDER_SUPPLY' }, 60000), true)
  assert.equal(entryShut(mine, 60000 + 10 * 60000 - 1), true)
  assert.equal(entryShut(mine, 60000 + 10 * 60000), false, 'looked at again after ten minutes')
  // Refused again after the rest: shut at once, for longer each time (live 2026-12-10 22:47 JST).
  let t = 60000 + 10 * 60000
  assert.equal(noteEntry(mine, refused, t), true)
  assert.equal(entryShut(mine, t + 30 * 60000 - 1), true)
  t += 30 * 60000
  assert.equal(noteEntry(mine, refused, t), true)
  assert.equal(entryShut(mine, t + 60 * 60000 - 1), true)
  t += 60 * 60000
  assert.equal(noteEntry(mine, refused, t), true)
  assert.equal(entryShut(mine, t + 60 * 60000 - 1), true, 'an hour at most')
  noteEntry(mine, { status: 'completed', serverConfirmed: true }, 1e6)
  assert.equal(mine.entryShut, undefined)
  assert.equal(noteEntry(mine, refused, 2e6), false)
  assert.equal(noteEntry(mine, refused, 2e6 + 11 * 60000), false, 'two refusals far apart do not shut it')
  assert.equal(noteEntry(mine, { status: 'blocked', code: 'MINE_POSITION_UNCONFIRMED' }, 2e6 + 12 * 60000), false, 'other codes do not count')
})
