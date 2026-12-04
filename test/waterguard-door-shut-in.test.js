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
  // The step back to the near side is refused from the cell here, so it presses from the cell and walks on.
  assert.deepEqual(w.walks.at(-1), layout.inner.inside, 'walks on into the room')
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

test('shut in the outer door cell beside a flooded porch passes allowWater when the footprint touches adjacent water', async () => {
  const { w, options, layout } = scene()
  const outer = layout.outer.step.position
  const waterCell = { x: outer.x - 1, y: outer.y, z: outer.z }
  const waterHead = { x: outer.x - 1, y: outer.y + 1, z: outer.z }
  const baseGetBlock = options.getBlock
  const getBlock = (x, y, z) => {
    if (x === waterCell.x && y === waterCell.y && z === waterCell.z) return { known: true, name: 'minecraft:water', boundingBox: 'empty', properties: { liquid_depth: 2 }, extra: [] }
    if (x === waterHead.x && y === waterHead.y && z === waterHead.z) return { ...baseGetBlock(x, y, z), boundingBox: 'empty' }
    return baseGetBlock(x, y, z)
  }
  w.feet = { x: outer.x + 0.2, y: outer.y, z: outer.z + 0.6 }
  const walkOptions = []
  const args = {
    ...options,
    getBlock,
    direction: 'leave',
    walk: async (at, opts) => {
      walkOptions.push(opts ?? null)
      if (!opts?.allowWater) return false
      w.feet = { ...at }
      for (const step of model.plan(origin).steps) if (step.assemblyId === 'outer-door' && /door/.test(step.id)) for (const cell of step.expectedCells) baseGetBlock(cell.position.x, cell.position.y, cell.position.z).properties.open_bit = 0
      return true
    },
    useBlock: async request => {
      w.pressed.push(key(request.position))
      for (const step of model.plan(origin).steps) if (step.assemblyId === 'outer-door' && /door/.test(step.id)) for (const cell of step.expectedCells) baseGetBlock(cell.position.x, cell.position.y, cell.position.z).properties.open_bit = 1
      return true
    }
  }
  assert.equal(await crossWaterguard(args), true)
  assert.equal(w.pressed.length, 1)
  assert.equal(walkOptions[0]?.allowWater, true)
  assert.deepEqual(w.feet, layout.outer.outside)
})

// Live 2026-12-04 11:19-11:58 JST: in the outer door's cell at (0.44, 0.62) of it the opened panel lay over the Bot's
// edge and no walk out was planned. With the door shut it steps back to the near side first and crosses from there.
test('shut in the outer door cell off its centre, it steps back to the near side and crosses from there', async () => {
  const { w, options, layout } = scene()
  const outer = layout.outer.step.position
  w.feet = { x: outer.x + 0.44, y: outer.y, z: outer.z + 0.62 }
  const args = { ...options, direction: 'leave',
    walk: async at => { w.walks.push({ ...at }); w.feet = { ...at }; for (const step of model.plan(origin).steps) if (step.assemblyId === 'outer-door' && /door/.test(step.id)) for (const cell of step.expectedCells) options.getBlock(cell.position.x, cell.position.y, cell.position.z).properties.open_bit = 0; return true },
    useBlock: async request => { w.pressed.push(key(request.position)); for (const step of model.plan(origin).steps) if (step.assemblyId === 'outer-door' && /door/.test(step.id)) for (const cell of step.expectedCells) options.getBlock(cell.position.x, cell.position.y, cell.position.z).properties.open_bit = 1; return true } }
  assert.equal(await crossWaterguard(args), true)
  assert.deepEqual(w.walks[0], layout.outer.inside, 'back to the near side first')
  assert.deepEqual(w.pressed, [key(layout.outer.buttons[1].position)], 'the inside button, from the near side')
  assert.deepEqual(w.feet, layout.outer.outside)
})

// From the near side the open door is walked through along the cell's middle, clear of the swung panel.
test('the open outer door is walked through from its near side, hinged as live', () => {
  const { createNavigator } = require('../src/movement/navigation')
  const { waterguardWorld } = require('./helpers/waterguard-world')
  const f = waterguardWorld({ rotation: 0 }), layout = accessLayout(f.origin)
  // Hinged as live, so that the open panel lies along the way through.
  for (const cell of layout.outer.step.cells) { const prev = f.getBlock(cell.x, cell.y, cell.z); f.set(cell, { ...prev, properties: { ...prev.properties, door_hinge_bit: 0 } }) }
  const navigator = createNavigator({ world: { getBlock: f.getBlock } })
  const poseAt = feet => navigator.physics.fromServer({ position: { ...feet, y: feet.y + 1.62 }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' })
  const walk = (from, to) => {
    const pose = poseAt(from), route = navigator.plan(pose, to)
    assert.equal(route.ready, true, route.reason)
    const stepper = navigator.createStepper(route, pose, { maxTicks: 240, sprint: false })
    let frame
    for (let i = 0; i < 240; i++) { frame = stepper.next(); if (frame.phase !== 'moving') break }
    assert.equal(frame.phase, 'awaiting_server_confirmation', frame.reason)
    assert.ok(Math.hypot(frame.predictedState.position.x - to.x, frame.predictedState.position.z - to.z) < 0.3)
  }
  const door = layout.outer.step.position
  walk({ x: door.x + 0.44, y: door.y, z: door.z + 0.62 }, layout.outer.inside)
  f.setOpen(layout.outer.step, true)
  walk(layout.outer.inside, layout.outer.outside)
})

// Live 2026-12-04 12:29-12:46 JST: centred in the outer door cell at (15341.4-15341.5, 79, 11519.5),
// the opened panel does not overlap the body, yet stepping back into the shallow-water porch stalled
// and blocked the button press 63 times in 17 minutes. Press directly from the cell and exit outside.
test('centred in the outer door cell beside shallow porch water, leaving presses from the cell without stepping back into water', async () => {
  const { w, options, layout } = scene()
  const outer = layout.outer.step.position
  for (const cell of layout.outer.step.cells) {
    options.getBlock(cell.x, cell.y, cell.z).properties.door_hinge_bit = 0
  }
  const waterCell = { x: outer.x - 1, y: outer.y, z: outer.z }
  const waterHead = { x: outer.x - 1, y: outer.y + 1, z: outer.z }
  const baseGetBlock = options.getBlock
  const getBlock = (x, y, z) => {
    if (x === waterCell.x && y === waterCell.y && z === waterCell.z) return { known: true, name: 'minecraft:water', boundingBox: 'empty', properties: { liquid_depth: 2 }, extra: [] }
    if (x === waterHead.x && y === waterHead.y && z === waterHead.z) return { ...baseGetBlock(x, y, z), boundingBox: 'empty' }
    return baseGetBlock(x, y, z)
  }
  w.feet = { x: outer.x + 0.45, y: outer.y, z: outer.z + 0.5 }
  const args = {
    ...options,
    getBlock,
    direction: 'leave',
    walk: async at => {
      w.walks.push({ ...at })
      if (Math.floor(at.x) === waterCell.x && Math.floor(at.z) === waterCell.z) return false
      w.feet = { ...at }
      for (const step of model.plan(origin).steps) if (step.assemblyId === 'outer-door' && /door/.test(step.id)) for (const cell of step.expectedCells) baseGetBlock(cell.position.x, cell.position.y, cell.position.z).properties.open_bit = 0
      return true
    },
    useBlock: async request => {
      w.pressed.push(key(request.position))
      for (const step of model.plan(origin).steps) if (step.assemblyId === 'outer-door' && /door/.test(step.id)) for (const cell of step.expectedCells) baseGetBlock(cell.position.x, cell.position.y, cell.position.z).properties.open_bit = 1
      return true
    }
  }
  assert.equal(await crossWaterguard(args), true)
  assert.deepEqual(w.walks, [layout.outer.outside], 'walks straight out without stepping back into shallow porch water')
  assert.deepEqual(w.pressed, [key(layout.outer.buttons[1].position)])
  assert.deepEqual(w.feet, layout.outer.outside)
})

// Live 2026-12-04 12:26 JST: entering from outside stopped inside the outer door cell (15341.45, 79, 11519.5)
// after the door shut behind it; it tried to walk back through the closed east panel to outside
// (「通り抜けられず、戻れません」), and the next enter skipped the outer door as inPorch and failed at the inner door.
test('entering from outside and stopping inside the closed outer door cell continues inward instead of backing into the closed panel', async () => {
  const { w, options, layout } = scene()
  const outer = layout.outer.step.position
  w.feet = { ...layout.outer.outside }
  let outerAttempts = 0
  const setDoorState = (assemblyId, open) => {
    for (const step of model.plan(origin).steps) {
      if (step.assemblyId === assemblyId && /door/.test(step.id)) {
        for (const cell of step.expectedCells) options.getBlock(cell.position.x, cell.position.y, cell.position.z).properties.open_bit = open ? 1 : 0
      }
    }
  }
  const args = {
    ...options,
    direction: 'enter',
    walk: async at => {
      w.walks.push({ ...at })
      if (Math.floor(at.x) === Math.floor(layout.outer.inside.x) && Math.floor(at.z) === Math.floor(layout.outer.inside.z) && outerAttempts++ === 0) {
        // First crossing stops inside the outer door cell and the door closes behind the Bot.
        w.feet = { x: outer.x + 0.45, y: outer.y, z: outer.z + 0.5 }
        setDoorState('outer-door', false)
        return false
      }
      w.feet = { ...at }
      setDoorState('outer-door', false)
      setDoorState('inner-door', false)
      return true
    },
    useBlock: async request => {
      w.pressed.push(key(request.position))
      const isOuter = layout.outer.buttons.some(b => key(b.position) === key(request.position))
      setDoorState(isOuter ? 'outer-door' : 'inner-door', true)
      return true
    }
  }
  assert.equal(await crossWaterguard(args), true)
  assert.equal(w.walks.some(at => Math.floor(at.x) === Math.floor(layout.outer.outside.x) && Math.floor(at.z) === Math.floor(layout.outer.outside.z)), false, 'does not try to step back through the closed outer panel')
  assert.deepEqual(w.feet, layout.inner.inside)
})

test('starting an enter from inside the closed outer door cell exits the outer doorway before crossing the inner door', async () => {
  const { w, options, layout } = scene()
  const outer = layout.outer.step.position
  w.feet = { x: outer.x + 0.45, y: outer.y, z: outer.z + 0.5 }
  const setDoorState = (assemblyId, open) => {
    for (const step of model.plan(origin).steps) {
      if (step.assemblyId === assemblyId && /door/.test(step.id)) {
        for (const cell of step.expectedCells) options.getBlock(cell.position.x, cell.position.y, cell.position.z).properties.open_bit = open ? 1 : 0
      }
    }
  }
  const args = {
    ...options,
    direction: 'enter',
    walk: async at => {
      w.walks.push({ ...at })
      // Stepping directly from the outer door cell to the inner door's near side would fail; stepping to outer.inside succeeds.
      if (Math.floor(w.feet.x) === outer.x && Math.floor(w.feet.z) === outer.z && (Math.floor(at.x) !== Math.floor(layout.outer.inside.x) || Math.floor(at.z) !== Math.floor(layout.outer.inside.z))) return false
      w.feet = { ...at }
      setDoorState('outer-door', false)
      setDoorState('inner-door', false)
      return true
    },
    useBlock: async request => {
      w.pressed.push(key(request.position))
      const isOuter = layout.outer.buttons.some(b => key(b.position) === key(request.position))
      setDoorState(isOuter ? 'outer-door' : 'inner-door', true)
      return true
    }
  }
  assert.equal(await crossWaterguard(args), true)
  assert.deepEqual(w.walks[0], layout.outer.inside, 'leaves the outer door cell inward first without needing the outer button')
  assert.deepEqual(w.pressed, [key(layout.inner.buttons[1].position)], 'only presses the inner door button')
  assert.deepEqual(w.feet, layout.inner.inside)
})

// Live 2026-12-04 13:44-13:48 JST: the prediction stood in the outer door's cell while the Bot was outside. The crossing
// first puts its origin to the server, and crosses from the position that holds.
test('a crossing reconciles its origin before it starts and crosses from the corrected position', async () => {
  const { w, options, layout } = scene()
  const outer = layout.outer.step.position
  w.feet = { x: outer.x + 0.44, y: outer.y, z: outer.z + 0.5 }
  let reconciled = 0
  const args = { ...options, direction: 'enter', reconcileOrigin: async () => { reconciled++; w.feet = { ...layout.outer.outside } },
    walk: async at => { w.walks.push({ ...at }); w.feet = { ...at }; return true },
    useBlock: async request => { w.pressed.push(key(request.position)); for (const step of model.plan(origin).steps) if (/door/.test(step.assemblyId ?? '') && /door/.test(step.id)) for (const cell of step.expectedCells) options.getBlock(cell.position.x, cell.position.y, cell.position.z).properties.open_bit = 0; return true } }
  await crossWaterguard(args)
  assert.equal(reconciled, 1)
  assert.equal(w.pressed[0], key(layout.outer.buttons[0].position), 'the outside button, pressed from outside')
})

test('pressed against the closed outer east panel within float32 wall skin, entering walks inward without opening the outer door', async () => {
  const { w, options, layout } = scene()
  const outer = layout.outer.step.position
  // East panel sits at outer.x + 1 - 3/16 = outer.x + 0.8125; feet flush against it with float32 rounding.
  w.feet = { x: outer.x + 1 - 3 / 16 - 0.3 + 0.0005, y: outer.y, z: outer.z + 0.5 }
  const setDoorState = (assemblyId, open) => {
    for (const step of model.plan(origin).steps) {
      if (step.assemblyId === assemblyId && /door/.test(step.id)) {
        for (const cell of step.expectedCells) options.getBlock(cell.position.x, cell.position.y, cell.position.z).properties.open_bit = open ? 1 : 0
      }
    }
  }
  const args = {
    ...options,
    direction: 'enter',
    walk: async at => {
      w.walks.push({ ...at })
      w.feet = { ...at }
      setDoorState('outer-door', false)
      setDoorState('inner-door', false)
      return true
    },
    useBlock: async request => {
      w.pressed.push(key(request.position))
      const isOuter = layout.outer.buttons.some(b => key(b.position) === key(request.position))
      setDoorState(isOuter ? 'outer-door' : 'inner-door', true)
      return true
    }
  }
  assert.equal(await crossWaterguard(args), true)
  assert.deepEqual(w.walks[0], layout.outer.inside, 'walks straight into the porch past the closed east panel')
  assert.deepEqual(w.pressed, [key(layout.inner.buttons[1].position)], 'does not press the outer button')
  assert.deepEqual(w.feet, layout.inner.inside)
})

// Live 2026-12-04 14:22-14:32 JST: floating in y=79 porch water lifted feet up to y=80.08 (eye 81.7),
// exceeding near()'s 0.85 vertical tolerance so reaching inner.outside failed with 「手前まで歩けません」.
test('entering the inner door from flooded porch water accepts bobbing feet above y=79 at inner.outside', async () => {
  const { w, options, layout } = scene()
  const baseGetBlock = options.getBlock
  const porchWater = { x: Math.floor(layout.inner.outside.x), y: layout.inner.outside.y, z: Math.floor(layout.inner.outside.z) }
  const porchHead = { x: porchWater.x, y: porchWater.y + 1, z: porchWater.z }
  const getBlock = (x, y, z) => {
    if (x === porchWater.x && y === porchWater.y && z === porchWater.z) {
      return { known: true, name: 'minecraft:water', boundingBox: 'empty', properties: { liquid_depth: 2 }, extra: [] }
    }
    if (x === porchHead.x && y === porchHead.y && z === porchHead.z) {
      return { ...baseGetBlock(x, y, z), boundingBox: 'empty' }
    }
    return baseGetBlock(x, y, z)
  }
  w.feet = { x: layout.inner.outside.x - 1, y: layout.inner.outside.y + 1.05, z: layout.inner.outside.z + 1 }
  const args = {
    ...options,
    getBlock,
    direction: 'enter',
    walk: async (at, opts) => {
      w.walks.push({ at: { ...at }, opts: opts ?? null })
      if (at.x === layout.inner.outside.x && at.z === layout.inner.outside.z) {
        w.feet = { x: at.x, y: at.y + 1.08, z: at.z }
        return true
      }
      w.feet = { ...at }
      for (const step of model.plan(origin).steps) if (step.assemblyId === 'inner-door' && /door/.test(step.id)) for (const cell of step.expectedCells) baseGetBlock(cell.position.x, cell.position.y, cell.position.z).properties.open_bit = 0
      return true
    },
    useBlock: async request => {
      w.pressed.push(key(request.position))
      for (const step of model.plan(origin).steps) if (step.assemblyId === 'inner-door' && /door/.test(step.id)) for (const cell of step.expectedCells) baseGetBlock(cell.position.x, cell.position.y, cell.position.z).properties.open_bit = 1
      return true
    }
  }
  assert.equal(await crossWaterguard(args), true)
  assert.equal(w.walks[0].opts?.allowWater, true)
  assert.deepEqual(w.feet, layout.inner.inside)
})

// Live 2026-12-04 15:43 JST: leaving for fishing stopped inside the outer iron door cell at (15341.6, 79, 11519.6)
// (local +0.6, +0.6). With door_hinge_bit = 0 (open panel on south [0.8125, 1]) and closed_plane_side = east
// ([0.8125, 1]), the body overlapped BOTH the closed east panel and the open south panel by 0.0875 m, so
// navigation.plan rejected every walk in both states. originDoorEscape allows stepping away from the overlapped
// door panel without ever crossing through a closed panel.
test('at outer door (+0.6, +0.6) overlapping both closed east and open south panels, navigation plans away from the panel and never through the closed panel', () => {
  const { createNavigator } = require('../src/movement/navigation')
  const { waterguardWorld } = require('./helpers/waterguard-world')
  const f = waterguardWorld({ rotation: 0 }), layout = accessLayout(f.origin)
  for (const cell of layout.outer.step.cells) {
    const prev = f.getBlock(cell.x, cell.y, cell.z)
    f.set(cell, { ...prev, properties: { ...prev.properties, door_hinge_bit: 0 } })
  }
  const navigator = createNavigator({ world: { getBlock: f.getBlock } })
  const door = layout.outer.step.position
  const stuck = { x: door.x + 0.6, y: door.y, z: door.z + 0.6 }
  const pose = navigator.physics.fromServer({ position: { ...stuck, y: stuck.y + 1.62 }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' })

  // Closed: stepping west away from the closed east panel is planned; stepping east through it is refused.
  const backRoute = navigator.plan(pose, layout.outer.inside)
  assert.equal(backRoute.ready, true, backRoute.reason)
  const throughClosed = navigator.plan(pose, layout.outer.outside)
  assert.equal(throughClosed.ready, false, 'must never walk through the closed east panel')

  // Open (hinge 0 -> south panel): stepping east/north out of the open south panel to outside is planned.
  f.setOpen(layout.outer.step, true)
  const outRoute = navigator.plan(pose, layout.outer.outside)
  assert.equal(outRoute.ready, true, outRoute.reason)
})

test('leaving from outer door (+0.6, +0.6) steps back to the near side when closed panel does not separate center from inside, then exits cleanly', async () => {
  const { w, options, layout } = scene()
  const outer = layout.outer.step.position
  for (const cell of layout.outer.step.cells) {
    options.getBlock(cell.x, cell.y, cell.z).properties.door_hinge_bit = 0
  }
  w.feet = { x: outer.x + 0.6, y: outer.y, z: outer.z + 0.6 }
  const args = {
    ...options,
    direction: 'leave',
    walk: async at => {
      w.walks.push({ ...at })
      w.feet = { ...at }
      for (const step of model.plan(origin).steps) {
        if (step.assemblyId === 'outer-door' && /door/.test(step.id)) {
          for (const cell of step.expectedCells) options.getBlock(cell.position.x, cell.position.y, cell.position.z).properties.open_bit = 0
        }
      }
      return true
    },
    useBlock: async request => {
      w.pressed.push(key(request.position))
      for (const step of model.plan(origin).steps) {
        if (step.assemblyId === 'outer-door' && /door/.test(step.id)) {
          for (const cell of step.expectedCells) options.getBlock(cell.position.x, cell.position.y, cell.position.z).properties.open_bit = 1
        }
      }
      return true
    }
  }
  assert.equal(await crossWaterguard(args), true)
  assert.deepEqual(w.walks[0], layout.outer.inside, 'steps back to outer.inside away from the closed east panel')
  assert.deepEqual(w.feet, layout.outer.outside)
})

test('openDoor forwards reconcileOrigin to crossWaterguard for Waterguard origins', async () => {
  const { openDoor } = require('../src/modes/house/house-door')
  const { w, options, layout } = scene()
  const outer = layout.outer.step.position
  w.feet = { x: outer.x + 0.6, y: outer.y, z: outer.z + 0.6 }
  let reconciled = 0
  const ok = await openDoor({
    ...options,
    direction: 'leave',
    useDoor: async () => true,
    reconcileOrigin: async () => { reconciled++; w.feet = { ...layout.outer.outside } }
  })
  assert.equal(ok, true)
  assert.equal(reconciled, 1)
})

// Live 2026-12-04 16:39 JST: standing in the cell immediately east of the closed outer door
// at (15342.2, 79, 11519.5) (door.x + 1.2, door.z + 0.5) overlaps the closed east panel
// [door.x + 0.8125, door.x + 1.0] in the adjacent cell by 0.1 m (x - 0.3 = door.x + 0.9).
// originDoorEscape must detect overlapped door panels across the footprint's adjacent cells,
// plan away from the panel without crossing it, and step without failing nearDryPulse.
test('just outside the closed outer door (+1.2, +0.5) overlapping the adjacent door panel, navigation plans and steps east away from the panel', () => {
  const { createNavigator } = require('../src/movement/navigation')
  const { waterguardWorld } = require('./helpers/waterguard-world')
  const f = waterguardWorld({ rotation: 0 }), layout = accessLayout(f.origin)
  const navigator = createNavigator({ world: { getBlock: f.getBlock } })
  const door = layout.outer.step.position
  // Extend dry floor east of the outer bridge so stepping east has full support.
  for (let dx = 1; dx <= 3; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      f.set({ x: door.x + dx, y: door.y - 1, z: door.z + dz }, { known: true, name: 'minecraft:cobblestone', properties: {}, boundingBox: 'block', extra: [] })
      f.set({ x: door.x + dx, y: door.y, z: door.z + dz }, { known: true, name: 'minecraft:air', properties: {}, boundingBox: 'empty', extra: [] })
      f.set({ x: door.x + dx, y: door.y + 1, z: door.z + dz }, { known: true, name: 'minecraft:air', properties: {}, boundingBox: 'empty', extra: [] })
    }
  }
  const outsideStuck = { x: door.x + 1.2, y: door.y, z: door.z + 0.5 }
  const pose = navigator.physics.fromServer({ position: { ...outsideStuck, y: outsideStuck.y + 1.62 }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' })

  const eastTarget = { x: door.x + 2.5, y: door.y, z: door.z + 0.5 }
  const eastRoute = navigator.plan(pose, eastTarget)
  assert.equal(eastRoute.ready, true, eastRoute.reason)
  assert.equal(eastRoute.doorEscape, true)

  // Stepping the first tick must not fail with 'No safe one-tick prediction is available'.
  const stepper = navigator.createStepper(eastRoute, pose, { maxTicks: 40, sprint: false })
  const tick1 = stepper.next()
  assert.notEqual(tick1.phase, 'failed', tick1.reason)

  // Stepping west through the closed east panel must remain refused.
  const throughClosed = navigator.plan(pose, layout.outer.inside)
  assert.equal(throughClosed.ready, false, 'must never cross back through the closed east panel')
})
