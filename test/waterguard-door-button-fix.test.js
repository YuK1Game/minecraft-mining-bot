'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { waterguardWorld, received } = require('./helpers/waterguard-world')
const { accessLayout, crossWaterguard, doorState, waterguardInside } = require('../src/modes/house/waterguard-access')
const { createButtonFix, setButtonFixer } = require('../src/modes/house/door-button-fix')

test('the runtime releases its door repair operation on shutdown and failed activation without clearing a successor', async () => {
  const { buttonFixer } = require('../src/modes/house/door-button-fix')
  const { constructRuntime } = require('../src/runtime/runtime-activation')
  const { createDragonRuntimePorts } = require('../src/modes/dragon-ports')
  const create = (fix, fail = false) => constructRuntime((host, initialization) => {
    const ports = createDragonRuntimePorts({ host, initialization })
    setButtonFixer(fix, ports.onDispose)
    if (fail) throw Error('activation failed')
    return { dispose () {} }
  }, {})
  const a = () => 'first', b = () => 'second'
  try {
    const first = create(a), second = create(b)
    await first.dispose('hot_reload')
    assert.equal(buttonFixer(), b)
    await second.dispose('shutdown')
    assert.equal(buttonFixer(), null)
    assert.throws(() => create(a, true), /activation failed/)
    assert.equal(buttonFixer(), null)
  } finally { setButtonFixer(null) }
})

// Live 2026-12-07 22:50 JST: the outer door's outside button (button-3) was knocked off its cobblestone, and the Bot
// stood outside 「外扉を入る向きに通れません（ボタンがありません）」 with oak planks 2 and no stone button.
function fixture ({ items = [{ slot: 12, name: 'minecraft:oak_planks', count: 2 }], craftOk = true } = {}) {
  const world = waterguardWorld({ rotation: 0 }), layout = accessLayout(world.origin), button = layout.outer.buttons[0]
  world.set(button.position, received('air'))
  const pack = { items: items.map(stack => ({ ...stack })) }
  const placed = [], crafted = []
  const operations = {
    inventory: { equip: async slot => { const stack = pack.items.find(s => s.slot === slot); stack.slot = 3 } },
    interactions: {
      previewHouseBlock: () => ({ ready: true }),
      placeHouseBlock: async options => {
        placed.push(options)
        const stack = pack.items.find(s => s.slot === options.slot)
        world.set(options.position, received(stack.name.replace('minecraft:', ''), { facing_direction: options.face }))
        stack.count--
      }
    }
  }
  const craftSmall = async output => {
    if (!craftOk) return false
    crafted.push(output)
    const plank = pack.items.find(s => /_planks$/.test(s.name)); plank.count--
    pack.items.push({ slot: 20, name: output, count: 1 })
    return true
  }
  let clock = 0
  const fix = createButtonFix({ operations, getBlock: world.getBlock, getInventory: () => ({ items: pack.items.filter(s => s.count > 0) }), craftSmall, sleep: async ms => { clock += ms }, now: () => clock })
  return { world, layout, button, fix, placed, crafted }
}

test('a knocked-off outside button is put back as a wooden one made from a plank, clicked on its drawn support', async () => {
  const f = fixture()
  assert.equal(await f.fix(f.button), true)
  assert.deepEqual(f.crafted, ['minecraft:wooden_button'])
  assert.equal(f.placed.length, 1)
  assert.deepEqual(f.placed[0].clicked, f.button.support.position)
  assert.equal(f.placed[0].face, 5)
  assert.equal(f.world.getBlock(f.button.position.x, f.button.position.y, f.button.position.z).name, 'minecraft:wooden_button')
})

test('a held stone button is used before any crafting', async () => {
  const f = fixture({ items: [{ slot: 2, name: 'minecraft:stone_button', count: 1 }, { slot: 12, name: 'minecraft:oak_planks', count: 2 }] })
  assert.equal(await f.fix(f.button), true)
  assert.deepEqual(f.crafted, [])
  assert.equal(f.world.getBlock(f.button.position.x, f.button.position.y, f.button.position.z).name, 'minecraft:stone_button')
})

test('with no button and no plank nothing is placed', async () => {
  const { buttonWantsPlank, clearButtonWant } = require('../src/modes/house/door-button-fix')
  clearButtonWant()
  const f = fixture({ items: [] })
  assert.equal(await f.fix(f.button), false)
  assert.equal(f.placed.length, 0)
  // Live 2026-12-09 04:01-04:09 JST: the want is kept for the furnace station to get a plank first.
  assert.equal(buttonWantsPlank(0), true)
  assert.equal(buttonWantsPlank(600000), false, 'kept ten minutes')
  const g = fixture()
  assert.equal(await g.fix(g.button), true)
  assert.equal(buttonWantsPlank(0), false, 'a button put back clears it')
})

test('entering with the outside button gone: the crossing puts one back, presses it and goes in', async () => {
  const f = fixture()
  const { world, layout } = f
  let feet = layout.outer.outside, clock = 1000
  const pending = []
  const clicks = []
  const args = {
    origin: world.origin, getBlock: world.getBlock, getFeet: () => feet, aborted: () => false, now: () => clock,
    sleep: async ms => { clock += ms; for (const action of pending.splice(0)) { if (action.until <= clock) world.setOpen(action.door.step, false); else pending.push(action) } },
    walk: async to => { feet = { ...to }; return true },
    useBlock: async options => {
      clicks.push(options.position)
      const door = [layout.inner, layout.outer].find(d => d.buttons.some(b => world.key(b.position) === world.key(options.position)))
      world.setOpen(door.step, true); pending.push({ door, until: clock + 1000 })
      return { status: 'completed' }
    }
  }
  // No fixer passed in: the crossings to the furnace and the chests call crossWaterguard directly (live 23:33 JST).
  setButtonFixer(step => f.fix(step))
  try { assert.equal(await crossWaterguard(args), true) } finally { setButtonFixer(null) }
  assert.ok(waterguardInside(world.origin, feet))
  assert.deepEqual(clicks[0], f.button.position)
  assert.equal(doorState(world.getBlock, layout.outer.step), 'closed')
})

test('the base counts a wooden button in a stone button cell as standing', () => {
  const model = require('../src/modes/house/waterguard-blueprint')
  const f = fixture()
  f.world.set(f.button.position, received('wooden_button', { facing_direction: 5 }))
  assert.equal(model.standing(f.button, f.world.getBlock), true)
})
