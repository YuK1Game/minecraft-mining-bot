'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createPlayerCover, coverCells, exposedTo } = require('../src/modes/player-cover')
const { walkableCells } = require('../src/modes/player-drops')
const { createCombatExposure } = require('../src/combat/combat-exposure')
const { createControlOwner } = require('../src/modes/control-owner')

// Flat stone floor at y=63, air above, and a wall two high along x=3 for z=-1..1.
function terrain ({ wall = true, known = () => true } = {}) {
  return (x, y, z) => {
    if (!known(x, y, z)) return { known: false }
    if (y <= 63) return { known: true, name: 'minecraft:stone', boundingBox: 'block' }
    if (wall && x === 3 && z >= -1 && z <= 1 && y <= 65) return { known: true, name: 'minecraft:stone', boundingBox: 'block' }
    return { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  }
}
const real = getBlock => ({
  sight: createCombatExposure({ world: { getBlock }, entities: {}, scopeOf: () => null }).sight,
  cells: position => walkableCells(position, getBlock).values()
})
const skeleton = (x, z = 0) => ({ entityType: 'minecraft:skeleton', hostile: true, position: { x, y: 64, z } })
const eye = { x: 0.5, y: 65.62, z: 0.5 }
// Combat's snapshot while a fight holds the input.
const FIGHT = { busy: true, claim: { claimId: 7 }, lastResult: null }

function setup ({ getBlock = terrain(), hostiles = [skeleton(-10.5, 0.5)], inventory = { items: [{ name: 'minecraft:stone_sword', count: 1 }] }, hitAgo = 1000, walk, fight = null, dimension = undefined } = {}) {
  let time = 100000, running = true
  const logs = [], walks = [], stops = [], at = { ...eye }
  const shared = { playerWanted: true, recentDamageNoPrimary: { at: time - hitAgo } }
  const sleep = async ms => { time += ms }
  const cover = createPlayerCover({
    getMode: () => 'player', shared, log: text => logs.push(text), now: () => time, sleep, owner: createControlOwner({ shared, now: () => time, fight: () => fight, sleep }),
    // The work stops when it is told to; a walk that arrives stands at its target.
    agent: { running: () => running, stop: reason => { running = false; stops.push(reason) } },
    getState: () => ({ health: 12, position: at, inventory, dimension }), hostiles: () => hostiles, ...real(getBlock),
    walk: walk ?? (async target => { walks.push({ target, flee: shared.playerFlee }); Object.assign(at, { x: target.x, y: target.y + 1.62, z: target.z }); return true })
  })
  return { cover, shared, logs, walks, stops, at, advance: ms => { time += ms }, now: () => time }
}

test('the wall hides the body: cells behind it are cover, open cells are not', () => {
  const getBlock = terrain(), { sight, cells } = real(getBlock), archers = [skeleton(-10.5, 0.5)]
  assert.equal(exposedTo({ x: 0.5, y: 64, z: 0.5 }, archers, sight).length, 1)
  assert.equal(exposedTo({ x: 4.5, y: 64, z: 0.5 }, archers, sight).length, 0)
  const found = coverCells({ feet: { x: 0.5, y: 64, z: 0.5 }, cells: cells(eye), archers, sight })
  assert.ok(found.length >= 1)
  for (const cell of found) assert.equal(exposedTo({ x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }, archers, sight).length, 0)
  assert.equal(found[0].x, 4)
})

test('unreceived blocks are not cover', () => {
  const getBlock = terrain({ known: (x, y, z) => !(x === 3 && y >= 64) }), { sight, cells } = real(getBlock)
  assert.deepEqual(coverCells({ feet: { x: 0.5, y: 64, z: 0.5 }, cells: cells(eye), archers: [skeleton(-10.5, 0.5)], sight }), [])
})

test('shot by an archer it cannot walk to: stops the work, stands combat down and walks behind the wall', async () => {
  const { cover, shared, logs, walks, stops } = setup()
  assert.equal(await cover.tick(), true)
  assert.equal(walks[0].target.x, 4.5)
  assert.ok(walks[0].flee.until > 100000)
  assert.equal(stops.length, 1)
  assert.equal(shared.playerFlee, null)
  assert.match(logs[0], /skeleton（11\.0m）に撃たれているため、射線から外れます/)
  assert.match(logs[1], /射線から外れました/)
})

test('it does not move without a recent hit, with a bow and arrows, while an armed fight is on, or for a zombie', async () => {
  assert.equal(await setup({ hitAgo: 6000 }).cover.tick(), false)
  assert.equal(await setup({ inventory: { items: [{ name: 'minecraft:bow', count: 1 }, { name: 'minecraft:arrow', count: 8 }] } }).cover.tick(), false)
  assert.equal(await setup({ inventory: null }).cover.tick(), false)
  assert.equal(await setup({ fight: FIGHT }).cover.tick(), false)
  assert.equal(await setup({ hostiles: [{ ...skeleton(-10.5, 0.5), entityType: 'minecraft:zombie' }] }).cover.tick(), false)
  assert.equal(await setup({ hostiles: [skeleton(-2.5, 0.5)] }).cover.tick(), false)
  const hidden = setup({ hostiles: [skeleton(10.5, 0.5)] })
  assert.equal(await hidden.cover.tick(), false)
  assert.equal(hidden.walks.length, 0)
})

test('without a weapon an archer cannot be fought, whatever combat holds: it takes cover (live 2026-11-18 11:49 JST)', async () => {
  const witch = { entityType: 'minecraft:witch', hostile: true, position: { x: -8.5, y: 64, z: 0.5 } }
  const bare = { items: [{ name: 'minecraft:wooden_pickaxe', count: 1 }, { name: 'minecraft:oak_planks', count: 4 }] }
  const { cover, walks, logs, stops } = setup({ hostiles: [witch], inventory: bare, fight: FIGHT })
  assert.equal(await cover.tick(), true)
  assert.equal(walks.length, 1)
  assert.equal(stops.length, 1)
  assert.match(logs[0], /武器がなく戦えない witch（9\.0m）に撃たれているため、射線から外れます/)
  // The same witch with a sword in the inventory and a fight that is on is combat's.
  const armed = setup({ hostiles: [witch], fight: FIGHT })
  assert.equal(await armed.cover.tick(), false)
  assert.equal(armed.cover.status().skip, 'fighting')
  assert.equal(armed.walks.length, 0)
})

test('no cover near: said once, then it rests ten seconds', async () => {
  const { cover, logs, stops, advance } = setup({ getBlock: terrain({ wall: false }) })
  assert.equal(await cover.tick(), false)
  assert.equal(await cover.tick(), false)
  assert.equal(logs.length, 1)
  assert.match(logs[0], /射線から外れられる場所が近くにありません/)
  assert.equal(stops.length, 0)
  advance(3000)
  assert.equal(await cover.tick(), false)
  assert.equal(logs.length, 1)
})

test('a walk that does not arrive tries the next place, and combat is released afterwards', async () => {
  const tried = []
  const { cover, shared, logs } = setup({ walk: async target => { tried.push(target); return false } })
  assert.equal(await cover.tick(), false)
  assert.equal(tried.length, 3)
  assert.equal(shared.playerFlee, null)
  assert.match(logs.at(-1), /歩けませんでした/)
})

test('a witch that cannot be reached is treated like an archer from 3 m', async () => {
  const witch = (x) => ({ ...skeleton(x, 0.5), entityType: 'minecraft:witch' })
  const { cover, logs } = setup({ hostiles: [witch(-10.5)] })
  assert.equal(await cover.tick(), true)
  assert.match(logs[0], /witch（11\.0m）に撃たれているため/)
  assert.equal(await setup({ hostiles: [witch(-2.5)] }).cover.tick(), false)
})

// Live 2026-12-01 18:40:11 JST: 「近づけない witch（3.7m）に撃たれているため、射線から外れます」 with a sword in the hand.
test('armed, an archer within the sword\'s few steps is not walked away from; unarmed it is; the walk away is a run', async () => {
  const witch = x => ({ ...skeleton(x, 0.5), entityType: 'minecraft:witch' })
  assert.equal(await setup({ hostiles: [witch(-3.2)] }).cover.tick(), false, 'a witch 3.7 m off, sword carried')
  assert.equal(await setup({ hostiles: [skeleton(-4.5, 0.5)] }).cover.tick(), false, 'a skeleton 5 m off, sword carried')
  assert.equal(await setup({ hostiles: [witch(-3.2)], inventory: { items: [] } }).cover.tick(), true, 'no weapon: cover as before')
  const asked = []
  const far = setup({ hostiles: [skeleton(-10.5, 0.5)], walk: async (target, lease, options) => { asked.push(options); return true } })
  await far.cover.tick()
  assert.ok(asked.length >= 1 && asked.every(options => options?.sprint === true), JSON.stringify(asked))
})

// Live 2026-12-08 17:53:54-17:54:24 JST: a skeleton 6 m off, out of reach, nowhere to step behind; the Bot stood and
// was shot from 7 health to none. With no cover to walk to, two blocks are laid on the archer's side.
test('no cover near: two blocks are laid toward the archer and the line of fire is cut', async () => {
  const laid = new Set()
  const flat = terrain({ wall: false })
  const getBlock = (x, y, z) => laid.has(`${x},${y},${z}`) ? { known: true, name: 'minecraft:cobblestone', boundingBox: 'block' } : flat(x, y, z)
  let time = 100000
  const logs = [], placed = []
  const shared = { playerWanted: true, recentDamageNoPrimary: { at: time - 1000 } }
  const sleep = async ms => { time += ms }
  const cover = createPlayerCover({
    getMode: () => 'player', shared, log: text => logs.push(text), now: () => time, sleep, owner: createControlOwner({ shared, now: () => time, fight: () => null, sleep }),
    agent: { running: () => false, stop () {} },
    getState: () => ({ health: 7, position: { ...eye }, inventory: { items: [{ name: 'minecraft:stone_sword', count: 1 }, { name: 'minecraft:cobblestone', count: 20 }] } }),
    hostiles: () => [skeleton(-10.5, 0.5)], ...real(getBlock),
    walk: async () => assert.fail('no walk'),
    place: async cell => { placed.push(cell); laid.add(`${cell.x},${cell.y},${cell.z}`); return true }
  })
  assert.equal(await cover.tick(), true)
  assert.deepEqual(placed, [{ x: -1, y: 64, z: 0 }, { x: -1, y: 65, z: 0 }])
  assert.equal(cover.status().last.code, 'WALLED')
  assert.match(logs.at(-1), /間にブロックを 2 個置きました（射線が切れました）/)
})

// Live 2026-12-09 19:11:44-19:12:31 JST, nether (1951, 67, 1517) over lava: a ghast shot the Bot from 16 to 0 while no
// cover cell was near (flyer: the wall was never laid) and every walk to a cover cell was refused.
function walled ({ hostile, walk, flat = terrain({ wall: false }) }) {
  const laid = new Set()
  const getBlock = (x, y, z) => laid.has(`${x},${y},${z}`) ? { known: true, name: 'minecraft:cobblestone', boundingBox: 'block' } : flat(x, y, z)
  let time = 100000
  const logs = [], placed = []
  const shared = { playerWanted: true, recentDamageNoPrimary: { at: time - 1000 } }
  const sleep = async ms => { time += ms }
  const cover = createPlayerCover({
    getMode: () => 'player', shared, log: text => logs.push(text), now: () => time, sleep, owner: createControlOwner({ shared, now: () => time, fight: () => null, sleep }),
    agent: { running: () => false, stop () {} },
    getState: () => ({ health: 9, position: { ...eye }, inventory: { items: [{ name: 'minecraft:stone_sword', count: 1 }, { name: 'minecraft:netherrack', count: 20 }] } }),
    hostiles: () => [hostile], ...real(getBlock),
    walk: walk ?? (async () => assert.fail('no walk')),
    place: async cell => { placed.push(cell); laid.add(`${cell.x},${cell.y},${cell.z}`); return true }
  })
  return { cover, logs, placed }
}
const ghast = (x, y = 65) => ({ entityType: 'minecraft:ghast', hostile: true, position: { x, y, z: 0.5 } })

test('a ghast with no cover cell near: the wall is laid toward it too', async () => {
  const { cover, logs, placed } = walled({ hostile: ghast(-12.5) })
  await cover.tick()
  assert.deepEqual(placed.slice(0, 2), [{ x: -1, y: 64, z: 0 }, { x: -1, y: 65, z: 0 }])
  assert.match(logs.at(-1), /ghast（13\.\dm）の射線から外れられる場所がないため、間にブロックを \d 個置きました/)
})

test('shot at in the pearl hunt\'s hole, the Bot lays the wall and does not walk out to cover', async () => {
  const run = async cells => {
    const s = setup({ hostiles: [ghast(-12.5)], dimension: 'nether' })
    s.shared.netherPearlPost = { cells }
    await s.cover.tick()
    return s
  }
  assert.equal((await run([{ x: 0, y: 64, z: 0 }, { x: 1, y: 64, z: 0 }])).walks.length, 0)
  assert.ok((await run([{ x: 9, y: 64, z: 9 }])).walks.length > 0, 'away from the hole the walk is as before')
})

test('a ghast high over the feet gets a third block on its side', async () => {
  const { cover, placed } = walled({ hostile: ghast(-12.5, 70) })
  await cover.tick()
  assert.deepEqual(placed, [{ x: -1, y: 64, z: 0 }, { x: -1, y: 65, z: 0 }, { x: -1, y: 66, z: 0 }])
})

test('every walk to a cover cell refused: the wall is laid from where the Bot stands', async () => {
  const tried = []
  const { cover, logs, placed } = walled({ hostile: skeleton(-10.5, 0.5), flat: terrain(), walk: async target => { tried.push(target); return false } })
  assert.equal(await cover.tick(), true)
  assert.ok(tried.length >= 1)
  assert.deepEqual(placed, [{ x: -1, y: 64, z: 0 }, { x: -1, y: 65, z: 0 }])
  assert.ok(logs.some(line => /射線から外れる場所へ歩けませんでした/.test(line)))
  assert.match(logs.at(-1), /間にブロックを 2 個置きました（射線が切れました）/)
})

// Live 2026-12-10 05:05:47 and 05:07:45 JST: cover walks cut short the walks into the blazes' pit.
test('it stands down while the Bot is in or walking into its pit by the blazes\' spawner', async () => {
  const inPit = setup()
  inPit.shared.netherBlazePost = { inside: { at: inPit.now() - 1000 } }
  assert.equal(await inPit.cover.tick(), false)
  assert.equal(inPit.cover.snapshot?.().skip ?? 'blaze_post', 'blaze_post')
  const walking = setup({ dimension: 'nether' })
  walking.shared.gateRetreat = { until: walking.now() + 5000 }
  assert.equal(await walking.cover.tick(), false)
  const overworld = setup({ dimension: 'overworld' })
  overworld.shared.gateRetreat = { until: overworld.now() + 5000 }
  assert.equal(await overworld.cover.tick(), true)
  const stale = setup()
  stale.shared.netherBlazePost = { inside: { at: stale.now() - 4000 } }
  assert.equal(await stale.cover.tick(), true)
})

// Live 2026-12-11 03:10:44-03:10:49 JST, nether (1952, 56, 1818): the first cover block was refused because a
// fireball moved the body 0.4 m; the wall cells were the old feet's and 「間にブロックを 0 個」 followed.
test('a wall block refused after a hit moved the body is laid again from the new feet', async () => {
  const laid = new Set()
  const flat = terrain({ wall: false })
  const getBlock = (x, y, z) => laid.has(`${x},${y},${z}`) ? { known: true, name: 'minecraft:cobblestone', boundingBox: 'block' } : flat(x, y, z)
  let time = 100000
  const logs = [], placed = [], at = { ...eye }
  const shared = { playerWanted: true, recentDamageNoPrimary: { at: time - 1000 } }
  const sleep = async ms => { time += ms }
  let first = true
  const cover = createPlayerCover({
    getMode: () => 'player', shared, log: text => logs.push(text), now: () => time, sleep, owner: createControlOwner({ shared, now: () => time, fight: () => null, sleep }),
    agent: { running: () => false, stop () {} },
    getState: () => ({ health: 9, position: at, inventory: { items: [{ name: 'minecraft:stone_sword', count: 1 }, { name: 'minecraft:cobblestone', count: 20 }] } }),
    hostiles: () => [skeleton(-10.5, 0.5)], ...real(getBlock),
    walk: async () => assert.fail('no walk'),
    place: async cell => {
      if (first) { first = false; at.z += 1; return false }
      placed.push(cell); laid.add(`${cell.x},${cell.y},${cell.z}`); return true
    }
  })
  assert.equal(await cover.tick(), true)
  assert.deepEqual(placed, [{ x: -1, y: 64, z: 1 }, { x: -1, y: 65, z: 1 }])
  assert.match(logs.at(-1), /間にブロックを 2 個置きました（射線が切れました）/)
})

// Live 2026-12-11 20:20:44-20:21:39 JST, (15378, 146, 11425): a skeleton 4.3-5.7 m off in a dug mountain tunnel was
// 「No known bounded melee stance」 again and again; the cover stood down for that fight, and the arrows took 18 → 0.
test('armed, an archer the fight gave up as unreachable is covered from even within the sword\'s few steps', async () => {
  const { noteUnreached, meleeHold, UNREACHED_MS } = require('../src/modes/melee-hold')
  const archer = { ...skeleton(-4.5, 0.5), runtimeId: '9799' }
  const run = setup({ hostiles: [archer] })
  noteUnreached(run.shared, { runtimeId: 9799 }, { holdMs: 2000 }, run.now())
  assert.equal(await run.cover.tick(), true, 'the unreached skeleton 5 m off is covered from')
  assert.equal(meleeHold({ inventory: { items: [{ name: 'minecraft:stone_sword', count: 1 }] }, hostiles: [archer], feet: { x: 0.5, y: 64, z: 0.5 }, shared: run.shared, now: run.now() }), false)
  const later = setup({ hostiles: [archer] })
  noteUnreached(later.shared, { runtimeId: 9799 }, {}, later.now() - UNREACHED_MS)
  assert.equal(await later.cover.tick(), false, 'once the note is old, the fight is held for again')
})

// Live 2026-12-11 21:56:38-21:57:26 JST, the base's dug ground (15339, 69, 11523): a bogged 10-11 m off and above shot
// the Bot from 16.6 to none while the straight line of sight said it was hidden (「射線 unseen_by_2」).
test('hits that keep coming from an archer out of straight sight lay the wall and the cell over the head on its side', async () => {
  const laid = new Set()
  const flat = terrain()
  const getBlock = (x, y, z) => laid.has(`${x},${y},${z}`) ? { known: true, name: 'minecraft:cobblestone', boundingBox: 'block' } : flat(x, y, z)
  let time = 100000
  const logs = [], placed = []
  const shared = { playerWanted: true, recentDamageNoPrimary: { at: time - 500 } }
  const sleep = async ms => { time += ms }
  const cover = createPlayerCover({
    getMode: () => 'player', shared, log: text => logs.push(text), now: () => time, sleep, owner: createControlOwner({ shared, now: () => time, fight: () => null, sleep }),
    agent: { running: () => false, stop () {} },
    getState: () => ({ health: 9, position: { ...eye }, inventory: { items: [{ name: 'minecraft:stone_sword', count: 1 }, { name: 'minecraft:cobblestone', count: 20 }] } }),
    hostiles: () => [{ entityType: 'minecraft:bogged', hostile: true, position: { x: 10.5, y: 64, z: 0.5 } }], ...real(getBlock),
    walk: async () => assert.fail('no walk'),
    place: async cell => { placed.push(cell); laid.add(`${cell.x},${cell.y},${cell.z}`); return true }
  })
  assert.equal(await cover.tick(), false)
  assert.equal(cover.status().skip, 'unseen_by_1')
  time += 1000; shared.recentDamageNoPrimary = { at: time - 100 }
  assert.equal(await cover.tick(), false, 'two hits: not yet')
  assert.equal(placed.length, 0)
  time += 1000; shared.recentDamageNoPrimary = { at: time - 100 }
  await cover.tick()
  assert.deepEqual(placed, [{ x: 1, y: 64, z: 0 }, { x: 1, y: 65, z: 0 }, { x: 1, y: 66, z: 0 }])
  assert.match(logs.at(-1), /見通しの外の bogged（10\.\dm）から撃たれ続けているため/)
})

test('hits from out of sight with the archer side already walled lay the cell over the head', async () => {
  const flat = terrain()
  const laid = new Set(['1,64,0', '1,65,0', '1,66,0'])
  const getBlock = (x, y, z) => laid.has(`${x},${y},${z}`) ? { known: true, name: 'minecraft:cobblestone', boundingBox: 'block' } : flat(x, y, z)
  let time = 100000
  const placed = []
  const shared = { playerWanted: true, recentDamageNoPrimary: { at: time - 100 } }
  const sleep = async ms => { time += ms }
  const cover = createPlayerCover({
    getMode: () => 'player', shared, now: () => time, sleep, owner: createControlOwner({ shared, now: () => time, fight: () => null, sleep }),
    agent: { running: () => false, stop () {} },
    getState: () => ({ health: 9, position: { ...eye }, inventory: { items: [{ name: 'minecraft:stone_sword', count: 1 }, { name: 'minecraft:cobblestone', count: 20 }] } }),
    hostiles: () => [{ entityType: 'minecraft:bogged', hostile: true, position: { x: 10.5, y: 64, z: 0.5 } }], ...real(getBlock),
    walk: async () => assert.fail('no walk'),
    place: async cell => { const key = `${cell.x},${cell.y},${cell.z}`; if (laid.has(key)) return false; placed.push(cell); laid.add(key); return true }
  })
  for (let i = 0; i < 3; i++) { await cover.tick(); time += 1000; shared.recentDamageNoPrimary = { at: time - 100 } }
  assert.deepEqual(placed, [{ x: 0, y: 66, z: 0 }])
})
