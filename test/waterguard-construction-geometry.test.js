'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const model = require('../src/modes/house/waterguard-blueprint')
const { placementClicks, nearbyStands, canPlaceFrom, standable } = require('../src/modes/house/waterguard-placement-plan')
const { useVisible } = require('../src/modes/house/waterguard-place')
const { received, key } = require('./helpers/waterguard-world')

// This checks reach, physical support and real selection rays for the whole
// production order, separately from movement-controller and packet tests.
// It deliberately closes each next wall only after inspecting that step.
test('every ordered construction operation retains a received standing floor and an actual visible click face', () => {
  const origin = { x: 0, y: 64, z: 0, rotation: 0, blueprint: model.ID }, prepared = model.plan(origin)
  const blocks = new Map(), air = received('air'), ground = received('stone')
  const read = (x, y, z) => blocks.get(`${x},${y},${z}`) ?? (y < origin.y ? ground : air)
  const put = (at, block) => blocks.set(key(at), { ...block, runtimeId: 190000 })
  // Real B0 preparation: solid subfloor and a retained full-height outside
  // rim. No hypothetical scaffold is inserted into the finished blueprint.
  for (let x = -1; x <= 18; x++) for (let z = -1; z <= 17; z++) if (x === -1 || x === 18 || z === -1 || z === 17) put({ x, y: origin.y, z }, ground)
  const failures = [], counts = { place: 0, waterlog: 0, toggle: 0 }, from = { x: 13.5, y: 65, z: 14.5 }
  const hatch = prepared.byId.get('roof-hatch'), roof = { x: 13.5, y: 70, z: 9.5 }
  for (const step of prepared.steps) {
    // The real construction approach opens/closes this received mechanism
    // around the collar trip; emulate its received result in this geometry
    // fixture. The interaction/ladder suites verify those actual operations.
    if (step.position.y >= origin.y + 5 && model.standing(hatch, read) && !standable(read, roof)) {
      const block = read(hatch.position.x, hatch.position.y, hatch.position.z)
      put(hatch.position, { ...block, properties: { ...block.properties, open_bit: 1 } })
    }
    const already = model.standing(step, read)
    if (!already) {
      const stands = nearbyStands(read, step.position, from), clicks = step.kind === 'place' ? placementClicks(step, read) : []
      const accessible = step.kind === 'place' ? clicks.some(click => stands.some(feet => canPlaceFrom(step, click, feet, read))) : stands.some(feet => useVisible(step.kind, step.position, feet, read))
      if (!accessible) failures.push({ id: step.id, kind: step.kind, position: step.local, look: step.look, faces: clicks.map(click => click.face), standCount: stands.length })
    }
    for (const cell of step.expectedCells) {
      if (step.kind === 'place') {
        const properties = model.propertiesFor(cell, { open: false })
        // The server's corner wall posts have a physical centre column.
        // Its neighbours may alter arms; no arm is used as invented footing.
        if (cell.shape === 'wall') properties.wall_post_bit = 1
        put(cell.position, received(cell.nativeItem, properties))
      } else {
        const block = read(cell.position.x, cell.position.y, cell.position.z)
        put(cell.position, step.kind === 'waterlog' ? { ...block, extra: [received('water', { liquid_depth: 0 })] } : { ...block, properties: { ...block.properties, open_bit: Number(step.open) } })
      }
    }
    if (model.standing(hatch, read)) {
      const block = read(hatch.position.x, hatch.position.y, hatch.position.z)
      put(hatch.position, { ...block, properties: { ...block.properties, open_bit: 0 } })
    }
    counts[step.kind]++
  }
  assert.equal(counts.place, 1376); assert.equal(counts.waterlog, 626); assert.equal(counts.toggle, 11)
  assert.deepEqual(failures, [], `${failures.length} construction operations are inaccessible: ${JSON.stringify(failures.slice(0, 14))}`)
  assert.equal(model.inspect(read, origin).geometryComplete, true)
})
