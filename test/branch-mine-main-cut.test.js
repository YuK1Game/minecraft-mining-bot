'use strict'

// A level added under the mine in hand ends its main before something across it (mine-cut.js), through the planner
// (the actual Host World, survey and evaluateMineGeometry: helpers/branch-mine-planner-world.js) and the builder (the
// actual requestMine with its controller: helpers/branch-mine-world.js). Stand-ins: the peer's block, inventory and
// position receipts.
//
// Live 2026-12-25 10:46 JST under the mine at (212, 123): the iron band was refused at every height for one column of
// the main, 「Y19 は掘る所かその脇に避けるブロック（236, 19, 123 の tuff_bricks）」, 23 blocks east of the shaft.
const test = require('node:test'), assert = require('node:assert/strict')
const { plannerWorld, state } = require('./helpers/branch-mine-planner-world')
const { createMineWorld } = require('./helpers/branch-mine-world')
const { surveyMine } = require('../src/modes/mining/mine-survey')
const { evaluateMineGeometry, withClosed } = require('../src/modes/mining/mine-plan')
const { createMineGeometry, mineSteps, stepCells, key } = require('../src/modes/mining/mine-geometry')
const { mineWorldScope } = require('../src/modes/mining/mine-state')
const { requestMine } = require('../src/modes/mining/mine-controller')
const { mainCut, MAIN_KEEP } = require('../src/modes/mining/mine-cut')

// East, 16 x 16 at (0,0): the lobby is x 2-5, the main x 6-15 at z 7-8 (steps at x 6, 9, 12, 15), branches at x 7, 10,
// 13 running to z 0 (left) and z 15 (right) in steps of three cells.
const geometry = () => createMineGeometry({ scope: mineWorldScope(state()), anchor: { x: 0, z: 0 }, direction: 'east', width: 16, length: 16, surfaceY: 64, upperY: 32, lowerY: -52 })
const branchSteps = x => ['left', 'right'].flatMap(side => [0, 3, 6].map(offset => `upper:branch-${x}-${side}:${offset}`))
const BEYOND = ['upper:main:6', 'upper:main:9', ...branchSteps(13)]

test('a main is ended at a step past its first blocks, with the branches that leave it from there on', () => {
  const plan = geometry(), steps = mineSteps(plan, { layer: 'upper' }), step = id => steps.find(item => item.id === id)
  assert.equal(MAIN_KEEP, 6)
  assert.deepEqual([...mainCut(plan, steps, step('upper:main:6'), new Set())].sort(), [...BEYOND].sort())
  assert.deepEqual([...mainCut(plan, steps, step('upper:main:9'), new Set())].sort(), ['upper:main:9'], 'no branch leaves the last step')
  // Steps closed already stay out of the answer.
  assert.deepEqual([...mainCut(plan, steps, step('upper:main:6'), new Set(branchSteps(13)))].sort(), ['upper:main:6', 'upper:main:9'])
  // The main's first blocks, and any step that is not the main's, are never cut.
  for (const id of ['upper:main:0', 'upper:main:3', 'upper:branch-13-left:3', 'upper:lobby:0']) assert.equal(mainCut(plan, steps, step(id), new Set()), null, id)
  assert.equal(mainCut({ ...plan, segments: plan.segments.filter(segment => segment.kind !== 'main') }, steps, step('upper:main:6'), new Set()), null)
})

async function evaluate (walls, options = {}, side = null) {
  const f = plannerWorld(), plan = geometry()
  if (side) {
    const read = f.world.getBlock
    f.world.getBlock = (x, y, z) => x === side.x && y === side.y && z === side.z
      ? { ...read(x, y, z), name: 'minecraft:sculk', runtimeId: 1000 } : read(x, y, z)
  }
  for (const p of walls) f.put(p, 'tuff_bricks')
  // Iron in the first step of the main, and in the main beyond the wall.
  for (const p of [{ x: 7, y: 32, z: 7 }, { x: 14, y: 32, z: 8 }]) f.put(p, 'iron_ore')
  f.put({ x: 0, y: -51, z: 0 }, 'diamond_ore')
  const survey = await surveyMine({ ...f, bounds: { min: { x: -4, y: -60, z: -4 }, max: { x: 36, y: 67, z: 36 } } })
  return { plan, result: await evaluateMineGeometry(plan, survey, { origin: plan.shaft.approach, resource: 'raw_iron', targetCount: 8, checkpoint: async () => {}, read: p => survey.at(p), ...options }) }
}
// A wall of a structure across the main: the main's two columns at this x, floor to ceiling.
const wall = x => [32, 33, 34].flatMap(y => [7, 8].map(z => ({ x, y, z })))

test('a wall across the main refuses a new site, and ends the main of a level added under the mine in hand', async () => {
  const site = await evaluate(wall(13))
  assert.equal(site.result.eligible, false)
  assert.equal(site.result.unsafe.stage, 'construction')
  assert.ok(site.result.unsafe.blocks.some(block => block.name === 'minecraft:tuff_bricks'), JSON.stringify(site.result.unsafe))
  assert.equal(site.result.closedSteps, undefined)
  const { plan, result } = await evaluate(wall(13), { cutMain: true })
  assert.equal(result.eligible, true, JSON.stringify(result.unsafe))
  assert.deepEqual([...result.closedSteps].sort(), [...BEYOND].sort())
  assert.equal(result.hazards, 0)
  assert.equal(result.availableTargetOre, 1, 'the iron beyond the wall stays in the rock')
  assert.deepEqual([...withClosed(plan, result).closed].sort(), [...BEYOND].sort())
})

test('a solid side block that the finishing pass cannot seal rules out the main before cutting through it', async () => {
  const { result } = await evaluate([], { cutMain: true }, { x: 11, y: 34, z: 6 })
  assert.equal(result.eligible, false)
  assert.ok(result.unsafe?.blocks?.some(p => p.name === 'minecraft:sculk'))
})

test('a wall across the first blocks of the main, or beside the lobby, still refuses the level', async () => {
  for (const walls of [wall(10), wall(7), [{ x: 3, y: 33, z: 4 }]]) {
    const { result } = await evaluate(walls, { cutMain: true })
    assert.equal(result.eligible, false, JSON.stringify(walls[0]))
    assert.equal(result.closedSteps, undefined)
  }
})

test('the builder digs the main up to the step the plan closed, passes the rest of it and the branches left out with it', async t => {
  const w = createMineWorld(t), steps = mineSteps(w.plan, { layer: 'upper' })
  // The fixture's 12 x 12 main has two steps (x 6-8 and 9-11) and branches at x 7 and 10: closed as mine-cut.js closes
  // a longer main, at the second step with the branches that leave it there.
  const closed = ['upper:main:3', ...steps.filter(step => step.segmentId.startsWith('upper:branch-10-')).map(step => step.id)]
  w.plan.closed = closed
  const closedCells = steps.filter(step => closed.includes(step.id)).flatMap(step => stepCells(w.plan, step).clear)
  const ore = stepCells(w.plan, steps.find(step => step.id === 'upper:branch-7-right:3')).clear.find(p => p.y === w.plan.layers[0].y)
  w.put(ore, 'iron_ore')
  let out
  for (let i = 0; i < 160; i++) {
    out = await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 1, requester: 'main-cut' })
    if (out.done) break
    assert.ok(['partial', 'completed'].includes(out.result?.status), JSON.stringify({ i, out, cursor: w.branch.progress.upper.cursor, last: w.lines.slice(-3) }))
  }
  assert.equal(out.done, true, JSON.stringify(out))
  const dug = new Set(w.digs.map(dig => key(dig.target)))
  assert.ok(stepCells(w.plan, steps.find(step => step.id === 'upper:main:0')).clear.every(p => dug.has(key(p))), 'the main up to the closed step was dug')
  assert.ok(closedCells.every(p => !dug.has(key(p)) && w.getBlock(p.x, p.y, p.z).name === 'minecraft:stone'), 'the closed main and its branches are still rock')
  assert.ok(dug.has(key(ore)))
  const spans = w.branch.progress.upper.blocked
  assert.deepEqual(spans.map(span => [span.segmentId, span.code, span.planned]), [['upper:main', 'MINE_PLANNED_HAZARD', true]])
  assert.equal(w.lines.filter(line => /採掘場の本坑 upper:main:3 から先は、掘らない建造物や水・溶岩などがあるため、その手前の支線までにします/.test(line)).length, 1, w.lines.join('\n'))
  assert.equal(w.branch.failures?.['upper:main'], undefined, 'a planned end is not a failure')
})
