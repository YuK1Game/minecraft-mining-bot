'use strict'

// Live 2026-12-04 22:18-22:30 JST: an oak (15356, 77-81, 11501) with its foot buried in dirt on two sides and wrapped
// in vines on the others, under a closed crown. From the walk's end on the canopy (y 83) no face of the log and no
// plant on the ray was minable, and the gathering gave up on every log (「射程内の採掘面への視線が遮られている」).
// Received cells, as the bot held them (offsets from (15353, 76, 11498); unlisted cells are air).
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createMining } = require('../src/actions/mining')
const { walkTreeAccess } = require('../src/modes/dragon-supply-gather')
const { clearTreeAccess } = require('../src/modes/dragon-tree')

const O = { x: 15353, y: 76, z: 11498 }
const data={
stone:"0,0,0 0,0,2 0,0,3 0,0,4 0,0,5 1,0,0 1,0,1 1,0,2 1,0,3 1,0,4 1,0,5 1,0,6 2,0,0 2,0,1 2,0,2 2,0,3 2,0,4 3,0,0 3,0,1 4,0,0 5,0,0 6,0,0",
dirt:"0,0,1 2,0,5 2,0,6 3,0,2 3,0,3 3,0,6 4,0,1 5,0,1 6,0,1 0,1,0 0,1,1 0,1,2 0,1,3 0,1,4 0,1,5 1,1,0 1,1,1 1,1,2 1,1,3 1,1,4 1,1,5 1,1,6 2,1,0 2,1,1 2,1,3 2,1,4 2,1,5 2,1,6 3,1,0 3,1,1 3,1,2 4,1,0 5,1,0 5,1,1 6,1,0 6,1,1 0,2,0 0,2,1 0,2,2 0,2,3 0,2,4 0,2,5 1,2,0 1,2,1 1,2,2 1,2,3 1,2,4 2,2,0 2,2,1 3,2,0 4,2,0 2,3,0",
grass_block:"0,0,6 3,0,4 3,0,5 4,0,2 4,0,3 4,0,6 5,0,2 5,0,3 5,0,6 6,0,2 6,0,3 6,0,4 6,0,5 6,0,6 2,1,2 3,1,6 4,1,1 1,2,5 1,2,6 2,2,3 2,2,4 2,2,5 2,2,6 3,2,1 3,2,2 5,2,0 5,2,1 6,2,0 6,2,1 0,3,0 0,3,1 0,3,2 0,3,3 0,3,4 0,3,5 1,3,0 1,3,1 1,3,2 1,3,3 1,3,4 2,3,1 3,3,0 4,3,0",
oak_log:"3,1,3 3,2,3 3,3,3 3,4,3 3,5,3 2,4,0 2,5,0 2,6,0 2,7,0",
vine:"3,1,4 3,2,4 4,1,3 4,2,3 5,2,3",
torch:"6,1,4 6,3,1", oak_sapling:"0,4,5",
oak_leaves:"2,3,2 2,3,3 2,3,4 2,3,5 3,3,1 3,3,2 3,3,4 3,3,5 4,3,1 4,3,2 4,3,3 4,3,4 4,3,5 5,3,2 5,3,3 5,3,4 3,4,1 4,4,1 4,4,2 5,4,1 5,4,2 5,4,3 5,4,4 5,4,5 0,5,0 1,5,0 3,5,0 3,5,1 4,5,0 4,5,1 0,6,0 1,6,0 3,6,0 3,6,1 4,6,0 4,6,1 2,7,1 3,7,1 2,8,1 1,4,1 1,4,2 1,4,3 1,4,4 2,4,1 2,4,2 2,4,3 2,4,4 2,4,5 3,4,2 3,4,4 3,4,5 4,4,3 4,4,4 4,4,5 0,5,1 0,5,2 1,5,1 2,5,1 2,5,2 3,5,2 4,5,3 4,5,4 0,6,1 0,6,2 1,6,1 1,6,2 2,6,1 2,6,2 2,6,3 3,6,2 3,6,3 3,6,4 4,6,3 0,7,1 1,7,0 1,7,2 1,7,3 2,7,3 2,7,4 3,7,0 0,8,0 0,8,1 0,8,2 0,8,3 0,8,4 1,8,0 1,8,1 1,8,2 1,8,3 2,8,0 2,8,2 2,8,3 2,8,4 3,8,0 3,8,3"}

const BB = { stone: 'block', dirt: 'block', grass_block: 'block', oak_log: 'block', oak_leaves: 'block', vine: 'empty', torch: 'empty', oak_sapling: 'empty' }
const AIR = { known: true, name: 'minecraft:air', runtimeId: 0, extra: [], boundingBox: 'empty' }

function forest () {
  const blocks = new Map()
  for (const [name, cells] of Object.entries(data)) {
    for (const cell of cells.split(' ')) {
      const [x, y, z] = cell.split(',').map(Number)
      blocks.set(`${O.x + x},${O.y + y},${O.z + z}`, { known: true, name: `minecraft:${name}`, runtimeId: 1, extra: [], boundingBox: BB[name], properties: name === 'oak_log' ? { pillar_axis: 'y' } : {} })
    }
  }
  const inBox = (x, y, z) => x >= O.x && x <= O.x + 6 && y >= O.y && y <= O.y + 8 && z >= O.z && z <= O.z + 6
  const getBlock = (x, y, z) => typeof x === 'object' ? getBlock(x.x, x.y, x.z) : blocks.get(`${x},${y},${z}`) ?? (inBox(x, y, z) ? AIR : { known: false })
  const state = { phase: 'spawned', dimension: 'overworld', gameMode: 'survival', position: { x: 0, y: 0, z: 0 }, health: 20, inventory: { known: true, items: [] }, selectedSlot: null, heldItem: null }
  const mining = createMining({ getState: () => state, world: { getBlock }, getInput: () => ({ lookAt () {}, start () {}, stop () {}, sendAction () {}, stats: () => ({}) }), logAllowance: () => true })
  let feet = { x: 15356.4, y: 83, z: 11497.5 }
  const walks = [], mined = []
  const canMine = target => { state.position = { x: feet.x, y: feet.y + 1.62, z: feet.z }; return mining.preview([target]).ready }
  const ctx = {
    getBlock, getFeet: () => feet, cancelled: () => false,
    hands: {
      canMine,
      walk: async to => { walks.push({ ...to }); feet = { ...to }; return true },
      mine: async target => { mined.push({ ...target }); if (!canMine(target)) return false; blocks.set(`${target.x},${target.y},${target.z}`, AIR); return true }
    }
  }
  return { ctx, canMine, walks, mined }
}

test('a vine-wrapped trunk foot under a closed crown is reached from a stand that shows a vine, cleared, then cut', async () => {
  const f = forest(), target = { x: 15356, y: 77, z: 11501 }
  assert.equal(f.canMine(target), false, 'nothing shows from the canopy')
  assert.equal(await walkTreeAccess(f.ctx, target), true)
  assert.equal(f.walks.length, 1)
  assert.equal(f.walks[0].y, 77, 'the stand is on the forest floor, not on the leaves')
  assert.equal(await clearTreeAccess(f.ctx, target), true)
  assert.ok(f.mined.some(m => m.accessPreparation === 'tree_access' && m.expectedName === 'minecraft:vine'), JSON.stringify(f.mined))
  assert.equal(f.canMine(target), true)
})

test('a log inside the crown is looked for from at most three places', async () => {
  const f = forest(), target = { x: 15356, y: 80, z: 11501 }
  const found = await walkTreeAccess(f.ctx, target)
  assert.ok(f.walks.length <= 3, JSON.stringify(f.walks))
  // Found: the log or a leaf against it is minable from where the walk ended.
  if (found) assert.ok(f.canMine(target) || [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]].some(([dx, dy, dz]) => {
    const at = { x: target.x + dx, y: target.y + dy, z: target.z + dz }, block = f.ctx.getBlock(at.x, at.y, at.z)
    return /leaves|vine/.test(block.name ?? '') && f.canMine({ ...at, accessPreparation: 'tree_access', expectedName: block.name })
  }))
})
