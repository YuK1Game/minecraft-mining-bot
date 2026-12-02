'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { panel } = require('./helpers/dashboard-log-panel')
const { modeState, playerActivity } = require('../scripts/lib/player-activity')

test('dashboard-decision-view: passes decision summary through playerActivity and classifies decision log lines', () => {
  const state = modeState({
    mode: 'player',
    player: {
      running: true,
      phase: 'working',
      reason: null,
      decision: '遠征［early.home_reserve#1］ 採掘場を進めます',
      current: 'iron',
      stages: [{ id: 'iron', label: '鉄装備', shortLabel: '鉄', reached: false, checks: [] }]
    }
  })
  const activity = playerActivity(state)
  assert.equal(activity.detail, '遠征［early.home_reserve#1］ 採掘場を進めます')

  const rows = panel().push('[20:10:00.100 JST] 判断: 遠征 採掘場を進めます')
  assert.equal(rows[0].kind, '判断')
  assert.match(rows[0].cls, /\bcategory-planning\b/)
})
