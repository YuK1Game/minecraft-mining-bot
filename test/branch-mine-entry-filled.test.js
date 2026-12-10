'use strict'
// Live 2026-12-11 00:23-00:27 JST: a reused mine's entrance stand (15360, 96, 11460) and its head cell held dirt, a torch
// beside; every walk there answered 「No safe route found」 (MINE_WALK_REFUSED). The filled cells are dug, then walked to.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { enterMine } = require('../src/modes/mining/mine-route')

const b = (name, properties = {}, boundingBox = 'block') => ({ known: true, name: `minecraft:${name}`, properties, boundingBox, extra: [] })
const air = b('air', {}, 'empty')

function setup ({ fill = 'dirt' } = {}) {
  const dug = new Set()
  const k = (x, y, z) => `${x},${y},${z}`
  function world (x, y, z) {
    if (dug.has(k(x, y, z))) return air
    if (x === 15360 && z === 11461 && y <= 96 && y >= 70) return b('ladder', { facing_direction: 2 }, 'empty')
    if (x === 15360 && z === 11460 && (y === 96 || y === 97)) return { ...b(fill), natural: false }
    return y <= 95 ? b('stone') : air
  }
  const plan = { id: 'filled-entry', shaft: {
    topY: 96, bottomY: 70,
    columns: [{ x: 15360, z: 11461 }, { x: 15359, z: 11461 }, { x: 15360, z: 11462 }],
    ladder: { x: 15360, z: 11461, face: 2, support: { x: 15360, z: 11462 } },
    approach: { x: 15360.5, y: 96, z: 11460.5 }
  } }
  const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  let feet = { x: 15357.5, y: 96, z: 11459.5 }
  const mined = [], walks = [], logs = []
  const receipt = async () => ({ status: 'completed', serverConfirmed: true })
  const open = (x, y, z) => world(x, y, z).boundingBox === 'empty'
  const ctx = {
    runtime: { raw: () => state, inventory: () => ({ known: true, items: [] }) },
    getFeet: () => feet, getBlock: world, cancelled: () => false, saveMine: async () => true, shared: {}, log: line => logs.push(line),
    hands: { feet: () => feet, block: world, approach: async () => false, walk: async () => false },
    minePorts: {
      confirmPosition: receipt,
      walk: async target => {
        if (!open(Math.floor(target.x), Math.floor(target.y), Math.floor(target.z))) return { status: 'blocked', code: 'MINE_WALK_REFUSED', detail: 'No safe route found' }
        walks.push(target); feet = { ...target }; return receipt()
      },
      mine: async target => { mined.push(target); dug.add(k(target.x, target.y, target.z)); return receipt() },
      ladderMove: async ({ to }) => { feet = { ...to }; return receipt() },
      observe: async () => ({ status: 'blocked', code: 'TERRAIN_UNKNOWN' })
    }
  }
  return { ctx, branch: { plan }, mined, walks, logs, feet: () => feet }
}

test('dirt in the entrance stand and its head cell is dug, then the stand is walked to', async () => {
  const s = setup()
  const out = await enterMine(s.ctx, s.branch)
  assert.deepEqual(s.mined.map(p => p.y).sort(), [96, 97], JSON.stringify(out))
  assert.equal(out.status, 'completed', JSON.stringify(out))
  assert.equal(Math.floor(s.feet().x), 15360)
  assert.ok(s.logs.some(l => /入口の立つ場所 \(15360, 97, 11460\) をふさいでいた dirt を掘りました/.test(l)), s.logs.join('\n'))
})

test('a chest in the entrance stand is not dug', async () => {
  const s = setup({ fill: 'chest' })
  const out = await enterMine(s.ctx, s.branch)
  assert.equal(s.mined.length, 0)
  assert.notEqual(out.status, 'completed')
})
