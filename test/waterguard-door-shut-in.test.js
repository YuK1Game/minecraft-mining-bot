'use strict'

// A crossing cut short leaves the Bot in the door's own cell, the door shut beside it (src/modes/house/waterguard-access.js).
// Live 2026-12-02 09:12-09:20 JST: the behaviour code was reloaded half way through the inner door; the Bot stood at
// (15338.49, 79, 11516.71), no walk was planned from the cell, the crossing began by walking to its near side and so
// never began, and every approach of the build ended there.
const test = require('node:test')
const assert = require('node:assert/strict')
const model = require('../src/modes/house/waterguard-blueprint')
const { crossWaterguard, accessLayout, doorState } = require('../src/modes/house/waterguard-access')
const { propertiesFor, nativeName } = require('../src/modes/house/waterguard-state')

const origin = { x: 0, y: 64, z: 0, blueprint: model.ID, rotation: 0 }
const key = p => `${p.x},${p.y},${p.z}`

function scene () {
  const plan = model.plan(origin), layout = accessLayout(origin), cells = new Map()
  const put = (cell, open = false) => cells.set(key(cell.position), { known: true, name: cell.nativeItem ?? nativeName(cell.item), boundingBox: 'block', properties: propertiesFor(cell, { open }), extra: [] })
  for (const step of plan.steps) if (/door|button/.test(step.id)) for (const cell of step.expectedCells) put(cell)
  const getBlock = (x, y, z) => cells.get(`${x},${y},${z}`) ?? { known: true, name: y < origin.y + 1 ? 'minecraft:stone' : 'minecraft:air', boundingBox: y < origin.y + 1 ? 'block' : 'empty', properties: {}, extra: [] }
  const door = layout.inner.step.position
  const w = { feet: { x: door.x + 0.49, y: door.y, z: door.z + 0.71 }, pressed: [], walks: [], refuse: new Set() }
  const setDoor = (which, open) => { for (const step of plan.steps) if (step.assemblyId === which && /door/.test(step.id)) for (const cell of step.expectedCells) put(cell, open) }
  const options = { origin, getBlock, getFeet: () => w.feet, aborted: () => false, sleep: async () => {}, now: () => 0,
    walk: async at => { w.walks.push({ ...at }); const cell = `${Math.floor(w.feet.x)},${Math.floor(w.feet.z)}`; if (cell === `${door.x},${door.z}` && doorState(getBlock, layout.inner.step) !== 'open') return false; w.feet = { ...at }; setDoor('inner-door', false); return true },
    useBlock: async request => { w.pressed.push(key(request.position)); if (w.refuse.has(key(request.position))) return false; setDoor('inner-door', true); return true } }
  return { w, options, layout }
}

test('shut in the inner door\'s cell, the crossing presses a button it reaches and walks on into the room', async () => {
  const { w, options, layout } = scene()
  assert.equal(await crossWaterguard({ ...options, direction: 'enter' }), true)
  assert.equal(w.pressed.length, 1)
  assert.deepEqual(w.walks[0], layout.inner.inside, 'no walk to the near side first')
})

test('when this side\'s button is not reached the other one is pressed', async () => {
  const { w, options, layout } = scene()
  w.refuse.add(key(layout.inner.buttons[1].position))
  assert.equal(await crossWaterguard({ ...options, direction: 'enter' }), true)
  assert.deepEqual(w.pressed, [key(layout.inner.buttons[1].position), key(layout.inner.buttons[0].position)])
})
