'use strict'

// Live 2026-12-25 08:22 JST, twenty seconds after a join at the mine's shaft: the band survey under the mine ended
// MINE_TERRAIN_CHANGED while the sections around the Bot were still arriving. A section that comes while the survey reads
// was read unknown and stays unknown in it; a block changed in a section it read whole still voids it.
const test = require('node:test'), assert = require('node:assert/strict')
const { surveyMine } = require('../src/modes/mining/mine-survey')
const { surveyMineRegions } = require('../src/modes/mining/mine-survey-regions')
const { plannerWorld } = require('./helpers/branch-mine-planner-world')

const bounds = { min: { x: 0, y: 15, z: 0 }, max: { x: 2, y: 32, z: 2 } }
function arriving () {
  const f = plannerWorld({ minSection: 5 })
  f.section(0, 1, 0, 'stone'); f.section(0, 2, 0, 'stone')
  return f
}

test('a section that arrives while the survey reads does not void it, and the survey still waits on it', async () => {
  const f = arriving()
  let turns = 0
  const survey = await surveyMine({ ...f, bounds, batchSize: 9, yieldNow: async () => { if (++turns === 2) f.section(0, 0, 0, 'stone') } })
  assert.equal(survey.status, 'partial', JSON.stringify(survey))
  // Read before it came, Y15 stays unknown in the survey and is named for observation.
  assert.equal(survey.unknown, 9)
  assert.deepEqual(survey.needsObservation, [{ x: 0, y: 0, z: 0, unknown: 9 }])
  assert.equal(survey.at({ x: 1, y: 15, z: 1 }).known, false)
  assert.equal(survey.current(), true)
  // The receipt kept for a waiting plan ends at the arrival, so the plan is made again.
  assert.equal(survey.terrainReceipt.current(), false)
  const regions = await surveyMineRegions({ ...arriving(), bounds, maxCells: 1000 })
  assert.equal(regions.status, 'partial')
})

test('a block changed in a section the survey read whole still voids it', async () => {
  const f = arriving()
  let turns = 0
  const changed = await surveyMine({ ...f, bounds, batchSize: 9, yieldNow: async () => { if (++turns === 4) f.put({ x: 1, y: 16, z: 1 }, 'air') } })
  assert.equal(changed.code, 'MINE_TERRAIN_CHANGED')
  // And after it ends: a finished survey is no longer current once a block it read whole changes.
  const g = arriving()
  const survey = await surveyMine({ ...g, bounds, batchSize: 9 })
  assert.equal(survey.status, 'partial')
  assert.equal(survey.current(), true)
  g.put({ x: 1, y: 30, z: 1 }, 'air')
  assert.equal(survey.current(), false)
})
