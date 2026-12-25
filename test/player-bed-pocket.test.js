'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { findPockets, windowsFor, standsFor, sealedIn } = require('../src/modes/light/bed-pocket')
const { lightBedPockets, cutRule } = require('../src/modes/bed-pocket-light')

// The house of 2026-12-25 (origin (220, 117, 120), the bed (229, 118, 130)) and the ground south of it as received at
// 14:45 JST: under the floor (y 117) stone and the plot's cobblestone fill, the rim of cobblestone at z 137 from y 112 up,
// a pocket of eight cells two high under the plot's south edge, and the hillside south of the rim open from y 112 (with
// a dip at (228..229, 111, 138)).
const ORIGIN = { x: 220, y: 117, z: 120, blueprint: 'waterguard-storage-rooftop', rotation: 0, constructionStage: 'starter' }
const BED = { x: 229, y: 118, z: 130 }
const POCKET = ['227,113,135', '228,113,135', '229,113,135', '228,113,136', '229,113,136', '227,112,135', '228,112,135', '228,112,136']
const block = name => ({ known: true, name, boundingBox: /air|torch/.test(name) ? 'empty' : 'block', extra: [], properties: /torch/.test(name) ? { torch_facing_direction: 'top' } : {} })
function liveWorld (own = {}) {
  const cells = { ...own }
  const shape = (x, y, z) => {
    const k = `${x},${y},${z}`
    if (POCKET.includes(k)) return 'minecraft:air'
    if (z >= 138) return y >= 112 || (y === 111 && z === 138 && (x === 228 || x === 229)) ? 'minecraft:air' : 'minecraft:stone'
    if (y >= 118) return 'minecraft:air'
    if (z === 137 && y >= 112) return 'minecraft:cobblestone'
    if (z === 136 && y >= 112 && y <= 113 && x >= 225 && x <= 227) return 'minecraft:cobblestone'
    if (y >= 114 && x >= 219 && x <= 238 && z >= 119) return 'minecraft:cobblestone'
    return 'minecraft:stone'
  }
  const getBlock = (x, y, z) => block(cells[`${x},${y},${z}`] ?? shape(x, y, z))
  return { cells, getBlock, set: (p, name) => { cells[`${p.x},${p.y},${p.z}`] = name } }
}
const mayCut = (at, b) => /^minecraft:(?:stone|cobblestone)$/.test(b?.name ?? '') && at.y < 114

test('the closed pocket under the plot is found with the three cells where a monster stands', () => {
  const { getBlock } = liveWorld()
  const pockets = findPockets(getBlock, BED)
  assert.equal(pockets.length, 1)
  assert.deepEqual(pockets[0].cells.map(c => `${c.x},${c.y},${c.z}`).sort(), [...POCKET].sort())
  assert.deepEqual(pockets[0].dark.map(c => `${c.x},${c.y},${c.z}`).sort(), ['227,112,135', '228,112,135', '228,112,136'])
  assert.equal(pockets[0].state, 'closed')
})

test('the window is a rim block with open air outside and a block under it; a torch there lights the pocket', () => {
  const world = liveWorld()
  const pockets = findPockets(world.getBlock, BED)
  const ways = windowsFor(world.getBlock, pockets[0], pockets.view, { mayCut })
  assert.deepEqual(ways.map(w => `${w.window.x},${w.window.y},${w.window.z}`), ['228,112,137', '228,113,137', '229,113,137'])
  assert.ok(ways.every(w => w.lights === 3))
  assert.deepEqual(ways[0].outside, [{ x: 228, y: 112, z: 138 }])
  // The stand in the dip sees the window's face and, the window open, its floor.
  const stands = standsFor(world.getBlock, ways[0], pockets.view, { x: 228.5, y: 112, z: 140.5 })
  assert.ok(stands.some(s => s.x === 228 && s.y === 111 && s.z === 138), JSON.stringify(stands))
  assert.ok(stands.every(s => s.z >= 138), 'never from inside the pocket or the ground')
  world.set(ways[0].window, 'minecraft:torch')
  assert.deepEqual(findPockets(world.getBlock, BED), [], 'lit: nothing left to do')
})

test('a pocket open to the hillside, a one-high pocket and one beyond the bed’s reach are left alone', () => {
  // Open: the rim at z 137 taken away beside the pocket.
  const open = liveWorld({ '228,112,137': 'minecraft:air', '228,113,137': 'minecraft:air' })
  assert.deepEqual(findPockets(open.getBlock, BED), [])
  // One high: the upper layer filled.
  const low = liveWorld(Object.fromEntries(POCKET.filter(k => k.includes(',113,')).map(k => [k, 'minecraft:cobblestone'])))
  assert.deepEqual(findPockets(low.getBlock, BED), [])
  // Seven below the bed: a monster's head there stays out of the bed's box.
  assert.deepEqual(findPockets(liveWorld().getBlock, { ...BED, y: BED.y + 1 }), [])
  // Not received round it: nothing is done on a guess.
  const unknown = liveWorld()
  const getBlock = (x, y, z) => x === 229 && y === 112 && z === 135 ? { known: false } : unknown.getBlock(x, y, z)
  assert.deepEqual(findPockets(getBlock, BED), [])
})

// The step's ports: the Bot walks where it is sent, mines what it is asked and places what the slot holds.
function harness ({ world = liveWorld(), feet = { x: 228.5, y: 112, z: 141.5 }, torches = 6, time = 3000, placeFails = false, memory = {} } = {}) {
  const logs = [], mined = [], placed = []
  let at = { ...feet }
  const items = [{ name: 'minecraft:torch', count: torches, slot: 0 }, { name: 'minecraft:cobblestone', count: 64, slot: 1 }].filter(item => item.count > 0)
  const ctx = {
    shared: { playerHouse: { origin: ORIGIN, done: true } },
    memory,
    getBlock: world.getBlock,
    getFeet: () => ({ ...at }),
    cancelled: () => false,
    log: line => logs.push(line),
    saveMine: async () => true,
    runtime: {
      raw: () => ({ dimension: 'overworld' }),
      travel: () => ({ travelClock: () => ({ time, source: 'server_time' }) }),
      inventory: () => ({ known: true, items: items.map(item => ({ ...item })) })
    },
    hands: {
      approach: async target => { at = { x: target.x, y: target.y, z: target.z }; return true },
      walk: async target => { at = { x: target.x, y: target.y, z: target.z }; return true },
      canMine: target => world.getBlock(target.x, target.y, target.z).name !== 'minecraft:air',
      mine: async target => { mined.push(`${target.x},${target.y},${target.z}`); world.set(target, 'minecraft:air'); return true },
      reason: () => null,
      why: () => null
    },
    operations: {
      inventory: { equip: async () => true },
      interactions: {
        placeBlock: async ({ position, slot }) => {
          const item = items.find(i => i.slot === slot)
          if (!item || placeFails && item.name === 'minecraft:torch') throw new Error('refused')
          world.set(position, item.name)
          item.count--
          placed.push(`${item.name.replace('minecraft:', '')}@${position.x},${position.y},${position.z}`)
          return true
        }
      }
    }
  }
  return { ctx, world, logs, mined, placed, feet: () => at }
}

test('by day near the bed the Bot opens the rim beside the pocket and sets a torch in the window', async () => {
  let clock = 0
  const now = () => (clock += 2000)
  const h = harness()
  const result = await lightBedPockets(h.ctx, h.ctx.memory, { now })
  assert.equal(result?.phase, 'working')
  assert.deepEqual(h.mined, ['228,112,137'])
  assert.deepEqual(h.placed, ['torch@228,112,137'])
  assert.equal(h.world.getBlock(228, 112, 137).name, 'minecraft:torch')
  assert.deepEqual(h.ctx.memory.bedPocket.open, [], 'the window is no longer waiting for its torch')
  const feet = h.feet()
  assert.ok(Math.floor(feet.z) >= 138, 'it stood on the hillside')
  assert.ok(h.logs.some(line => /閉じた空洞に窓 \(228, 112, 137\) を開けました（湧く場所 3 マス・8 マスの空洞）/.test(line)), h.logs.join('\n'))
  assert.ok(h.logs.some(line => /窓 \(228, 112, 137\) の松明で照らしました/.test(line)))
  // Nothing left to light.
  clock += 120000
  assert.equal(await lightBedPockets(h.ctx, h.ctx.memory, { now }), null)
  assert.deepEqual(h.mined, ['228,112,137'])
})

test('a window left open by a restart gets its torch first', async () => {
  let clock = 0
  const now = () => (clock += 2000)
  const world = liveWorld({ '228,112,137': 'minecraft:air' })
  const h = harness({ world, feet: { x: 228.5, y: 112, z: 133.5 }, memory: { bedPocket: { open: [{ x: 228, y: 112, z: 137, outside: [{ x: 228, y: 112, z: 138 }], at: 1, tries: 0 }] } } })
  const result = await lightBedPockets(h.ctx, h.ctx.memory, { now })
  assert.equal(result?.phase, 'working')
  assert.deepEqual(h.mined, [])
  assert.deepEqual(h.placed, ['torch@228,112,137'])
  assert.deepEqual(h.ctx.memory.bedPocket.open, [])
  // The open window joins the pocket to the hillside, and still the Bot stood outside it, never in the pocket.
  assert.ok(Math.floor(h.feet().z) >= 138, JSON.stringify(h.feet()))
})

test('a torch the server never shows is tried three times, then the window is closed again and rests', async () => {
  let clock = 0
  const now = () => clock
  const h = harness({ placeFails: true })
  for (let round = 0; round < 3; round++) {
    clock += 31 * 60000
    const result = await lightBedPockets(h.ctx, h.ctx.memory, { now })
    assert.equal(result?.phase, 'working')
  }
  assert.deepEqual(h.mined, ['228,112,137'], 'opened once')
  assert.deepEqual(h.placed, ['cobblestone@228,112,137'])
  assert.deepEqual(h.ctx.memory.bedPocket.open, [])
  assert.ok(h.logs.some(line => /松明を 3 回置けなかったため、窓を閉じました/.test(line)), h.logs.join('\n'))
  // The next window of the same pocket is tried next, not the closed one.
  h.ctx.operations.interactions.placeBlock = async ({ position, slot }) => { h.world.set(position, slot === 0 ? 'minecraft:torch' : 'minecraft:cobblestone'); h.placed.push(`${slot}@${position.x},${position.y},${position.z}`); return true }
  clock += 2000
  await lightBedPockets(h.ctx, h.ctx.memory, { now })
  assert.equal(h.mined[1], '228,113,137')
})

test('not at night, not inside the house, not far from the bed, not without a pocket', async () => {
  const quiet = async options => { const h = harness(options); const result = await lightBedPockets(h.ctx, h.ctx.memory, { now: () => 5000 }); return { result, h } }
  for (const options of [{ time: 12000 }, { feet: { x: 229.5, y: 118, z: 129.5 } }, { feet: { x: 280.5, y: 112, z: 141.5 } }]) {
    const { result, h } = await quiet(options)
    assert.equal(result, null, JSON.stringify(options))
    assert.deepEqual(h.mined, [])
  }
  const lit = await quiet({ world: liveWorld({ '228,113,136': 'minecraft:air', '228,112,137': 'minecraft:torch' }) })
  assert.equal(lit.result, null)
  assert.deepEqual(lit.h.mined, [])
})

test('the real rule never opens the house, its plot’s fill or rim, and opens natural ground or the Bot’s cobblestone below it', () => {
  const ctx = { shared: { playerHouse: { origin: ORIGIN, done: true } } }
  const may = cutRule(ctx, {})
  const stone = block('minecraft:stone'), cobble = block('minecraft:cobblestone')
  assert.equal(may({ x: 228, y: 112, z: 137 }, cobble), true, 'the rim below the plot’s ground')
  assert.equal(may({ x: 228, y: 114, z: 137 }, cobble), false, 'the rim of the plot')
  assert.equal(may({ x: 228, y: 116, z: 133 }, cobble), false, 'the fill under the floor')
  assert.equal(may({ x: 229, y: 112, z: 135 }, stone), true)
  assert.equal(may({ x: 228, y: 118, z: 128 }, block('minecraft:chest')), false)
  // The live pocket's first window passes it.
  const world = liveWorld()
  const pockets = findPockets(world.getBlock, BED)
  const ways = windowsFor(world.getBlock, pockets[0], pockets.view, { mayCut: may })
  assert.equal(`${ways[0].window.x},${ways[0].window.y},${ways[0].window.z}`, '228,112,137')
})

test('a monster in the closed pocket is shut in; one on the hillside or in an opened pocket is not', () => {
  const world = liveWorld()
  assert.equal(sealedIn(world.getBlock, { x: 228.5, y: 112, z: 136.5 }), true)
  assert.equal(sealedIn(world.getBlock, { x: 227.3, y: 112.0001, z: 135.7 }), true)
  assert.equal(sealedIn(world.getBlock, { x: 228.5, y: 112, z: 139.5 }), false, 'the hillside')
  assert.equal(sealedIn(world.getBlock, { x: 228.5, y: 111, z: 136.5 }), false, 'inside the ground: not standing in air')
  assert.equal(sealedIn(world.getBlock, null), false)
  const opened = liveWorld({ '228,112,137': 'minecraft:air' })
  assert.equal(sealedIn(opened.getBlock, { x: 228.5, y: 112, z: 136.5 }), false, 'the window joins it to the hillside')
  const unknown = (x, y, z) => x === 229 && y === 112 && z === 135 ? { known: false } : world.getBlock(x, y, z)
  assert.equal(sealedIn(unknown, { x: 228.5, y: 112, z: 136.5 }), false, 'not received round it')
  // With its window's torch in place the pocket is closed again: a monster left inside still reaches nobody.
  const lit = liveWorld({ '228,112,137': 'minecraft:torch' })
  assert.equal(sealedIn(lit.getBlock, { x: 228.5, y: 112, z: 136.5 }), true)
})
