'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createScaffoldPorts } = require('../src/modes/player-scaffold-ports')

// Flat ground at y=63 (feet stand at y=64). The fake movement arrives at once.
function scene ({ busy = 0, error = '前の操作の終了処理を待ってください。' } = {}) {
  const feet = { x: 0.5, y: 64, z: 0.5 }, starts = []
  let clock = 0, refusals = busy
  const getBlock = (x, y, z) => ({ known: true, name: y <= 63 ? 'minecraft:grass_block' : 'minecraft:air', boundingBox: y <= 63 ? 'block' : 'empty' })
  const operations = {
    movement: { start: (target, options) => { if (refusals-- > 0) throw new Error(error); if (Math.hypot(target.x - feet.x, target.z - feet.z) > options.maxDistance) throw new Error('Target lies outside the bounded search area'); starts.push({ ...target }); Object.assign(feet, target) } },
    mining: { preview: () => ({ ready: true }), start: () => {} }
  }
  const ports = createScaffoldPorts({ operations, getBlock, getFeet: () => ({ ...feet }), getInventory: () => ({ known: true, items: [] }), getMotion: () => ({ phase: 'idle' }), pillarStep: async () => ({}), sleep: async ms => { clock += ms }, now: () => clock })
  return { ports, feet, starts }
}

test('the lighting pass uses the intermediate stop of a long approach without adding a walk', async () => {
  const baseline = scene(), lit = scene(), visits = []
  const target = { x: 20.5, y: 64, z: 0.5 }
  assert.equal(await baseline.ports.approach(target, 1), true)
  assert.equal(await lit.ports.approach(target, 1, { onHop: () => visits.push(lit.feet.x) }), true)
  assert.deepEqual(lit.starts, baseline.starts)
  assert.deepEqual(visits, [10.5])
  const blocked = scene({ busy: 20, error: 'No safe route found' })
  await blocked.ports.approach(target, 1, { onHop: () => assert.fail('no progress') })
})

test('a side step requires both the received block and material consumption and never replaces a protected cell', async () => {
  for (const issue of ['ok', 'protected', 'unknown', 'notConsumed', 'noBlock', 'otherBlock']) {
    let time = 0, uses = 0, notes = 0
    const item = { name: 'minecraft:dirt', count: 3, slot: 0 }
    let block = { known: issue !== 'unknown', protected: issue === 'protected', name: 'minecraft:air', boundingBox: 'empty' }
    const operations = { interactions: { placeBlock: async () => {
      uses++
      if (issue !== 'notConsumed') item.count--
      if (issue !== 'noBlock') block = { known: true, name: issue === 'otherBlock' ? 'minecraft:stone' : item.name, boundingBox: 'block' }
    } } }
    const ports = createScaffoldPorts({ operations, getBlock: () => block, getInventory: () => ({ known: true, items: [item] }),
      noteScaffold: () => notes++, sleep: async ms => { time += ms }, now: () => time })
    assert.equal(await ports.placeStep({ x: 1, y: 64, z: 0 }), issue === 'ok', issue)
    assert.equal(notes, issue === 'ok' ? 1 : 0)
    assert.equal(uses, ['unknown', 'protected'].includes(issue) ? 0 : 1)
  }
})

test('a start refused because the previous operation is still ending is tried again', async () => {
  const f = scene({ busy: 3 })
  assert.equal(await f.ports.walk({ x: 3.5, y: 64, z: 0.5 }), true)
  assert.equal(f.starts.length, 1)
  const miningSettling = scene({ busy: 2, error: '採掘を停止してから操作してください。' })
  assert.equal(await miningSettling.ports.walk({ x: 3.5, y: 64, z: 0.5 }), true)
  assert.equal(miningSettling.starts.length, 1)
  const other = scene({ busy: 1, error: 'No safe route found' })
  assert.equal(await other.ports.walk({ x: 3.5, y: 64, z: 0.5 }), false)
  assert.equal(other.ports.why(), 'No safe route found')
  assert.equal(other.starts.length, 0)
})

test('a walk that began and ended short says how the motion ended (live 2026-11-23 17:38 and 18:20 JST: no reason at the door)', async () => {
  const feet = { x: 0.5, y: 64, z: 0.5 }
  let clock = 0, motion = { phase: 'idle', reason: null }
  const operations = { movement: { start: () => { feet.z = 1.1; motion = { phase: 'failed', reason: 'サーバーから速度の変更を受信したため再計画します。' } } } }
  const ports = createScaffoldPorts({ operations, getBlock: (x, y) => ({ known: true, name: y <= 63 ? 'minecraft:stone' : 'minecraft:air', boundingBox: y <= 63 ? 'block' : 'empty' }), getFeet: () => ({ ...feet }), getInventory: () => ({ known: true, items: [] }), getMotion: () => motion, pillarStep: async () => ({}), sleep: async ms => { clock += ms }, now: () => clock })
  assert.equal(await ports.walk({ x: 0.5, y: 64, z: 2.5 }), false)
  assert.equal(ports.why(), 'WALK_SHORT:サーバーから速度の変更を受信したため再計画します。')
  // A walk that arrives leaves the earlier reason alone (callers read it only after a failure).
  operations.movement.start = target => { Object.assign(feet, target); motion = { phase: 'completed', reason: null } }
  assert.equal(await ports.walk({ x: 0.5, y: 64, z: 2.5 }), true)
})

test('a tree farther than one walk is approached in hops over received ground', async () => {
  const f = scene()
  assert.equal(await f.ports.walk({ x: 40.5, y: 64, z: 0.5 }), false, 'one walk does not reach 40 blocks')
  assert.equal(await f.ports.approach({ x: 40.5, y: 64, z: 0.5 }), true)
  assert.ok(Math.hypot(40.5 - f.feet.x, 0.5 - f.feet.z) <= 12)
  assert.ok(f.starts.length >= 3 && f.starts.every(target => target.y === 64))
})

test('a walk refused while hanging above the floor lands first and is planned again', async () => {
  const settles = []
  const feet = { x: 0.5, y: 64.02, z: 0.5 }, starts = []
  let clock = 0, hanging = true
  const operations = {
    movement: {
      start: target => { if (hanging) { const error = new Error('Wait for a supported landing before planning'); error.code = 'NO_ROUTE'; throw error } starts.push({ ...target }); Object.assign(feet, target) },
      settle: options => { settles.push(options); hanging = false; feet.y = 64 }
    }
  }
  const ports = createScaffoldPorts({ operations, getBlock: (x, y) => ({ known: true, name: y <= 63 ? 'minecraft:stone' : 'minecraft:air', boundingBox: y <= 63 ? 'block' : 'empty' }), getFeet: () => ({ ...feet }), getInventory: () => ({ known: true, items: [] }), getMotion: () => ({ phase: 'idle' }), pillarStep: async () => ({}), sleep: async ms => { clock += ms }, now: () => clock })
  assert.equal(await ports.walk({ x: 2.5, y: 64, z: 0.5 }), true)
  assert.equal(settles.length, 1)
  assert.deepEqual(settles[0], { maxTicks: 40, maxDrop: 1, maxHorizontal: 1 })
  assert.equal(starts.length, 1)
  // Any other refusal does not settle.
  const other = scene({ busy: 1, error: 'No safe route found' })
  assert.equal(await other.ports.walk({ x: 3.5, y: 64, z: 0.5 }), false)
})

test('hops toward a lower target step down toward its height and count the height (live 2026-11-17 11:46 JST)', async () => {
  // Ground at y=63 and a slab everywhere at y=69: each column has a stand at 64 and one at 70.
  const feet = { x: 0.5, y: 70, z: 0.5 }, starts = []
  const solid = y => y <= 63 || y === 69
  const getBlock = (x, y) => ({ known: true, name: solid(y) ? 'minecraft:stone' : 'minecraft:air', boundingBox: solid(y) ? 'block' : 'empty' })
  const operations = { movement: { start: (target, options) => { if (Math.hypot(target.x - feet.x, target.z - feet.z) > options.maxDistance) throw new Error('Target lies outside the bounded search area'); starts.push({ ...target }); Object.assign(feet, target) } } }
  const ports = createScaffoldPorts({ operations, getBlock, getFeet: () => ({ ...feet }), getInventory: () => ({ known: true, items: [] }), getMotion: () => ({ phase: 'idle' }), pillarStep: async () => ({}), sleep: async () => {}, now: () => 0 })
  assert.equal(await ports.approach({ x: 30.5, y: 64, z: 0.5 }, 6), true)
  assert.ok(Math.hypot(30.5 - feet.x, 64 - feet.y, 0.5 - feet.z) <= 6)
  assert.equal(feet.y, 64)
})

test('standing on a chest, a walk refused for the landing first steps down beside it', async () => {
  const feet = { x: 0.5, y: 64.95, z: 0.5 }, starts = []
  const getBlock = (x, y, z) => y <= 63 ? { known: true, name: 'minecraft:stone', boundingBox: 'block' } : x === 0 && y === 64 && z === 0 ? { known: true, name: 'minecraft:chest', boundingBox: 'block' } : { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  const operations = {
    movement: {
      start: (target, options) => {
        if (Math.abs(feet.y * 2 - Math.round(feet.y * 2)) > 0.02 && options.lowStepDown !== true) throw new Error('Wait for a supported landing before planning')
        starts.push({ target: { ...target }, lowStepDown: options.lowStepDown === true }); Object.assign(feet, target)
      },
      settle: () => {}
    }
  }
  let clock = 0
  const ports = createScaffoldPorts({ operations, getBlock, getFeet: () => ({ ...feet }), getInventory: () => ({ known: true, items: [] }), getMotion: () => ({ phase: 'idle' }), pillarStep: async () => ({}), sleep: async ms => { clock += ms }, now: () => clock })
  assert.equal(await ports.walk({ x: 3.5, y: 64, z: 0.5 }), true)
  assert.equal(starts[0].lowStepDown, true)
  assert.equal(starts[0].target.y, 64)
  assert.deepEqual(starts.at(-1).target, { x: 3.5, y: 64, z: 0.5 })
})

test('off the grid mid-stair, a refused step-down still lets the ordinary landing run', async () => {
  const feet = { x: 0.5, y: 64.4, z: 0.5 }, starts = []
  let settled = 0
  const getBlock = (x, y, z) => y <= 63 ? { known: true, name: 'minecraft:stone', boundingBox: 'block' } : { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  const operations = {
    movement: {
      start: (target, options) => {
        if (options.lowStepDown) throw new Error('Low block step-down lacks bounded known support')
        if (Math.abs(feet.y * 2 - Math.round(feet.y * 2)) > 0.02) throw new Error('Wait for a supported landing before planning')
        starts.push({ ...target }); Object.assign(feet, target)
      },
      settle: () => { settled++; feet.y = 64 }
    }
  }
  let clock = 0
  const ports = createScaffoldPorts({ operations, getBlock, getFeet: () => ({ ...feet }), getInventory: () => ({ known: true, items: [] }), getMotion: () => ({ phase: 'idle' }), pillarStep: async () => ({}), sleep: async ms => { clock += ms }, now: () => clock })
  assert.equal(await ports.walk({ x: 3.5, y: 64, z: 0.5 }), true)
  assert.equal(settled, 1)
})

test('frozen in the air after a failed jump, a walk refused as a low step-down lets the Bot fall first (live 2026-12-02 16:49 JST)', async () => {
  // Feet 0.17 over the floor, off the grid, nothing moving them: every start is refused as a low step-down until it lands.
  const feet = { x: 0.79, y: 64.17, z: 0.33 }, starts = []
  let settled = 0
  const getBlock = (x, y) => y <= 63 ? { known: true, name: 'minecraft:dirt', boundingBox: 'block' } : { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  const operations = {
    movement: {
      start: target => { if (Math.abs(feet.y * 2 - Math.round(feet.y * 2)) > 0.02) throw new Error('Low block step-down lacks bounded known support'); starts.push({ ...target }); Object.assign(feet, target) },
      settle: () => { settled++; feet.y = 64 }
    }
  }
  let clock = 0
  const ports = createScaffoldPorts({ operations, getBlock, getFeet: () => ({ ...feet }), getInventory: () => ({ known: true, items: [] }), getMotion: () => ({ phase: 'idle' }), pillarStep: async () => ({}), sleep: async ms => { clock += ms }, now: () => clock })
  assert.equal(await ports.walk({ x: 3.5, y: 64, z: 0.5 }), true)
  assert.equal(settled, 1)
  assert.deepEqual(starts.at(-1), { x: 3.5, y: 64, z: 0.5 })
})

for (const read of ['status', 'snapshot']) test(`mine reads ${read} and returns promptly when mining fails instead of waiting 35s`, async () => {
  let clock = 0
  let miningStatus = { phase: 'idle', reason: null }
  const operations = {
    movement: { start: () => {} },
    mining: {
      preview: () => ({ ready: true }),
      start: () => { miningStatus = { phase: 'mining', reason: null } },
      [read]: () => miningStatus
    }
  }
  const ports = createScaffoldPorts({
    operations,
    getBlock: (x, y, z) => x === 1 && y === 65 && z === 0
      ? { known: true, name: 'minecraft:oak_log', boundingBox: 'block' }
      : { known: true, name: y <= 63 ? 'minecraft:stone' : 'minecraft:air', boundingBox: y <= 63 ? 'block' : 'empty' },
    getFeet: () => ({ x: 0.5, y: 64, z: 0.5 }),
    getInventory: () => ({ known: true, items: [] }),
    getMotion: () => ({ phase: 'idle' }),
    pillarStep: async () => ({}),
    sleep: async ms => {
      clock += ms
      if (clock >= 200) miningStatus = { phase: 'failed', reason: '採掘対象への視線が遮られました。' }
    },
    now: () => clock
  })
  assert.equal(await ports.mine({ x: 1, y: 65, z: 0 }), false)
  assert.ok(clock < 1000, `expected early return on failed mining, elapsed=${clock}ms`)
  assert.equal(ports.why(), 'MINE_FAILED:採掘対象への視線が遮られました。')
})

test('a lost mining input handoff accepts a late air update only on the original life and never resends', async () => {
  for (const result of ['late', 'stone', 'unknown', 'respawn']) {
    let clock = 0, starts = 0
    const ports = createScaffoldPorts({
      operations: { mining: { start: () => { starts++ }, snapshot: () => clock < 150
        ? { phase: 'mining' } : { phase: 'failed', reason: 'Too many queued input handoff ticks were missed' } } },
      getBlock: () => clock < 650 || result === 'stone' ? { known: true, name: 'minecraft:deepslate', boundingBox: 'block' }
        : { known: result !== 'unknown', name: 'minecraft:air', boundingBox: 'empty' },
      getFeet: () => ({ x: 0.5, y: 64, z: 0.5 }),
      getInventory: () => ({ known: true, items: [] }),
      getMotion: () => ({ phase: 'idle' }),
      getScope: () => clock >= 650 && result === 'respawn' ? 'next' : 'first',
      sleep: async ms => { clock += ms },
      now: () => clock
    })
    assert.equal(await ports.mine({ x: 1, y: 65, z: 0 }), result === 'late', result)
    assert.equal(starts, 1)
    assert.ok(clock < 2000)
  }
})

test('an air update releases the next placement after the preceding mining input has cleared', async () => {
  let clock = 0
  const ports = createScaffoldPorts({
    operations: { mining: { start: () => {}, snapshot: () => ({ phase: clock < 250 ? 'mining' : 'completed' }) } },
    getBlock: () => clock < 100 ? { known: true, name: 'minecraft:oak_log', boundingBox: 'block' }
      : { known: true, name: 'minecraft:air', boundingBox: 'empty' },
    getFeet: () => ({ x: 0.5, y: 64, z: 0.5 }), getInventory: () => ({ known: true, items: [] }),
    sleep: async ms => { clock += ms }, now: () => clock
  })
  assert.equal(await ports.mine({ x: 1, y: 65, z: 0 }), true)
  assert.ok(clock >= 250 && clock < 1000, String(clock))
})

test('allowWater walk from water skips dry-only settle and keeps its real refusal (live 2026-12-04 10:12 JST)', async () => {
  let settled = 0
  const getBlock = (x, y) => y <= 78
    ? { known: true, name: 'minecraft:cobblestone', boundingBox: 'block' }
    : y === 79
      ? { known: true, name: 'minecraft:water', properties: { liquid_depth: 2 }, boundingBox: 'empty', extra: [] }
      : { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  const operations = {
    movement: {
      start: (target, options) => {
        if (options.allowWater !== true) throw new Error('Water prediction is experimental and disabled')
        throw new Error('Wait for a supported landing before planning')
      },
      settle: () => { settled++; throw new Error('Water prediction is experimental and disabled') }
    }
  }
  let clock = 0
  const ports = createScaffoldPorts({ operations, getBlock, getFeet: () => ({ x: 0.51, y: 79.2, z: 0.495 }), getInventory: () => ({ known: true, items: [] }), getMotion: () => ({ phase: 'idle' }), pillarStep: async () => ({}), sleep: async ms => { clock += ms }, now: () => clock })
  assert.equal(await ports.walk({ x: 0.5, y: 79, z: 1.5 }, { allowWater: true }), false)
  assert.equal(settled, 0)
  assert.equal(ports.why(), 'Wait for a supported landing before planning')
})

test('allowWater walk floating above shallow water (feet at y=80.15 over water at y=79) skips dry-only settle (live 2026-12-04 10:48 JST)', async () => {
  let settled = 0
  const getBlock = (x, y) => y <= 78
    ? { known: true, name: 'minecraft:cobblestone', boundingBox: 'block' }
    : y === 79
      ? { known: true, name: 'minecraft:water', properties: { liquid_depth: 3 }, boundingBox: 'empty', extra: [] }
      : y === 80
        ? { known: true, name: 'minecraft:torch', boundingBox: 'empty', extra: [] }
        : { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
  const operations = {
    movement: {
      start: (target, options) => {
        if (options.allowWater !== true) throw new Error('Water prediction is experimental and disabled')
        throw new Error('Wait for a supported landing before planning')
      },
      settle: () => { settled++; throw new Error('Water prediction is experimental and disabled') }
    }
  }
  let clock = 0
  const ports = createScaffoldPorts({ operations, getBlock, getFeet: () => ({ x: 15337.5, y: 80.15, z: 11519.6 }), getInventory: () => ({ known: true, items: [] }), getMotion: () => ({ phase: 'idle' }), pillarStep: async () => ({}), sleep: async ms => { clock += ms }, now: () => clock })
  assert.equal(await ports.walk({ x: 15340.5, y: 79, z: 11519.5 }, { allowWater: true }), false)
  assert.equal(settled, 0)
  assert.equal(ports.why(), 'Wait for a supported landing before planning')
})

test('walk stops an active movement when the 12s wait times out so subsequent interactions are not blocked by requireIdle', async () => {
  let clock = 0
  let phase = 'idle'
  const stopped = []
  const getBlock = (x, y) => y <= 78
    ? { known: true, name: 'minecraft:cobblestone', boundingBox: 'block' }
    : { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  const operations = {
    movement: {
      start: () => { phase = 'moving' },
      stop: reason => { stopped.push(reason); phase = 'stopped' }
    }
  }
  const ports = createScaffoldPorts({
    operations,
    getBlock,
    getFeet: () => ({ x: 15341.45, y: 79, z: 11519.5 }),
    getInventory: () => ({ known: true, items: [] }),
    getMotion: () => ({ phase, reason: phase === 'stopped' ? '歩行待機が時間切れになりました。' : null }),
    pillarStep: async () => ({}),
    sleep: async ms => { clock += ms },
    now: () => clock
  })
  assert.equal(await ports.walk({ x: 15340.5, y: 79, z: 11519.5 }, { allowWater: true }), false)
  assert.equal(stopped.length, 1, 'timed-out movement is stopped instead of staying moving')
  assert.equal(phase, 'stopped')
})

test('house-ports useBlock retries synchronous requireIdle busy errors before giving up, while never retrying sent failures', async () => {
  const { createHousePorts } = require('../src/modes/house/house-ports')
  let clock = 0
  let calls = 0
  const operations = {
    interactions: {
      previewWaterguardUse: () => ({ ready: true }),
      useWaterguardBlock: () => {
        calls++
        if (calls < 3) throw new Error('前の操作が完了するまで待ってください。')
        return Promise.resolve({ phase: 'completed', serverConfirmed: true })
      }
    },
    crafting: { closeContainer: () => {} },
    inventory: { equip: async () => {} }
  }
  const ports = createHousePorts({
    operations,
    getBlock: () => ({ known: true, name: 'minecraft:stone_button', properties: { button_pressed_bit: 0 }, extra: [] }),
    getInventory: () => ({ known: true, items: [] }),
    sleep: async ms => { clock += ms },
    now: () => clock
  })
  assert.equal(await ports.useBlock({ action: 'toggle', position: { x: 15340, y: 80, z: 11519 }, open: true }), true)
  assert.equal(calls, 3, 'retried synchronous requireIdle refusal until idle')

  let sentCalls = 0
  const sentPorts = createHousePorts({
    operations: {
      ...operations,
      interactions: {
        previewWaterguardUse: () => ({ ready: true }),
        useWaterguardBlock: () => {
          sentCalls++
          return Promise.reject(Object.assign(new Error('前の操作が完了するまで待ってください。'), { details: { interactionFailure: { notSent: false, transactionQueued: true, wireSent: true } } }))
        }
      }
    },
    getBlock: () => ({ known: true, name: 'minecraft:stone_button', properties: { button_pressed_bit: 0 }, extra: [] }),
    getInventory: () => ({ known: true, items: [] }),
    sleep: async ms => { clock += ms },
    now: () => clock
  })
  assert.equal(await sentPorts.useBlock({ action: 'toggle', position: { x: 15340, y: 80, z: 11519 }, open: true }), false)
  assert.equal(sentCalls, 1, 'never retries an interaction that may already have been sent')
})

// Live 2026-12-10 07:20-07:57 JST: every step up or down in the warped forest ended the dry walk with an accepted server
// correction; returned as a refusal, the way back chose another cell each time and went to and fro for 37 minutes.
test('a dry walk cut by a server correction is walked on while it comes nearer, and still ends when it does not', async () => {
  const ground = (x, y) => ({ known: true, name: y <= 63 ? 'minecraft:stone' : 'minecraft:air', boundingBox: y <= 63 ? 'block' : 'empty' })
  const cut = { phase: 'replan_required', reason: 'Server correction replayed through sent input; replan from the corrected present prediction' }
  {
    const feet = { x: 0.5, y: 64, z: 0.5 }; let clock = 0, motion = { phase: 'idle' }, starts = 0
    const operations = { movement: { start: target => { starts++; if (starts < 3) { feet.z += 1; motion = cut } else { Object.assign(feet, target); motion = { phase: 'completed' } } } } }
    const ports = createScaffoldPorts({ operations, getBlock: ground, getFeet: () => ({ ...feet }), getInventory: () => ({ known: true, items: [] }), getMotion: () => motion, pillarStep: async () => ({}), sleep: async ms => { clock += ms }, now: () => clock })
    assert.equal(await ports.walk({ x: 0.5, y: 64, z: 4.5 }), true)
    assert.equal(starts, 3)
  }
  {
    const feet = { x: 0.5, y: 64, z: 0.5 }; let clock = 0, motion = { phase: 'idle' }, starts = 0
    const operations = { movement: { start: () => { starts++; motion = cut } } }
    const ports = createScaffoldPorts({ operations, getBlock: ground, getFeet: () => ({ ...feet }), getInventory: () => ({ known: true, items: [] }), getMotion: () => motion, pillarStep: async () => ({}), sleep: async ms => { clock += ms }, now: () => clock })
    assert.equal(await ports.walk({ x: 0.5, y: 64, z: 4.5 }), false)
    assert.ok(starts <= 2, String(starts))
    assert.match(ports.why(), /^WALK_SHORT:Server correction/)
  }
})
