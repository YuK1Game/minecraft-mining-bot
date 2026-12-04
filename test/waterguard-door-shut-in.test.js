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

// Live 2026-12-02 09:22 JST: from inside the doorway the button beside it was out of sight, the eye being in the door's
// upper cell.
test('from inside a door\'s cell the ray passes beside its panel; a door further along still blocks', () => {
  const { interactionSightFailure } = require('../src/actions/interaction-sight')
  const door = { known: true, name: 'minecraft:iron_door', boundingBox: 'block', properties: { door_hinge_bit: 0, 'minecraft:cardinal_direction': 'south', open_bit: 0, upper_block_bit: 1 }, extra: [] }
  // Closed, this door's panel is on the cell's west face (iron-door-shape.js), so the ray to the button misses it.
  const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', properties: {}, extra: [] }, stone = { known: true, name: 'minecraft:stone', boundingBox: 'block', properties: {}, extra: [] }
  const lower = { ...door, properties: { ...door.properties, upper_block_bit: 0 } }
  // Both halves are received in the world; the sight check reads the actual door shape from them.
  const read = cells => p => ({ '0,0,0': lower, ...cells })[`${p.x},${p.y},${p.z}`] ?? air
  const eye = { x: 0.49, y: 1.62, z: 0.71 }, button = { x: 0, y: 1, z: 1 }, point = { x: 0.1, y: 1.5, z: 1.5 }
  assert.equal(interactionSightFailure(read({ '0,1,0': door, '0,1,1': stone }), eye, point, button), null, 'beside the panel of the own cell')
  const through = { x: 0.05, y: 1.62, z: 0.3 }, behind = { x: -1, y: 1, z: 0 }
  assert.equal(interactionSightFailure(read({ '0,1,0': door, '-1,1,0': stone }), eye, { x: -0.05, y: 1.5, z: 0.5 }, behind)?.code, 'SIGHT_BLOCKED', 'through the panel it is blocked')
  void through
  const far = { x: 0.5, y: 1.62, z: -1.5 }
  assert.equal(interactionSightFailure(read({ '0,1,0': door, '0,1,2': stone }), far, { x: 0.5, y: 1.5, z: 2 }, { x: 0, y: 1, z: 2 })?.code, 'SIGHT_BLOCKED', 'a door on the way, not the eye\'s own')
})

// Live 2026-12-02 19:07-19:14 JST: shut in a pit of the Bot's own scaffold dirt in the porch (dug round a stair it
// waterlogged), the plain walk to the outer door's near side was 「手前まで歩けません」 1,700 times in five minutes.
test('when the plain walk cannot reach the door\'s near side, the dig-and-stack way gets there and the crossing goes on', async () => {
  const { w, options, layout } = scene()
  const pit = { x: layout.outer.inside.x - 4, y: layout.outer.inside.y + 1, z: layout.outer.inside.z - 1 }
  w.feet = { ...pit }
  const dug = []
  const args = { ...options, direction: 'leave',
    buildWalk: async at => { dug.push({ ...at }); w.feet = { ...at }; return true },
    useBlock: async request => { w.pressed.push(key(request.position)); for (const step of model.plan(origin).steps) if (step.assemblyId === 'outer-door' && /door/.test(step.id)) for (const cell of step.expectedCells) options.getBlock(cell.position.x, cell.position.y, cell.position.z).properties.open_bit = 1; return true } }
  args.walk = async at => {
    if (!dug.length) { w.walks.push({ ...at }); return false }
    w.feet = { ...at }
    for (const step of model.plan(origin).steps) if (step.assemblyId === 'outer-door' && /door/.test(step.id)) for (const cell of step.expectedCells) options.getBlock(cell.position.x, cell.position.y, cell.position.z).properties.open_bit = 0
    return true
  }
  assert.equal(await crossWaterguard(args), true)
  assert.deepEqual(dug, [layout.outer.inside], 'the dig-and-stack way to the outer door\'s near side')
  assert.deepEqual(w.feet, layout.outer.outside)
})
