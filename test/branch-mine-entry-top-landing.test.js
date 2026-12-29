'use strict'
// Live 2026-12-08 05:24 JST: after climbing its own shaft the Bot stood on the top landing (15360.5, 77, 11502.5); the
// approach (15358.5, 77, 11501.5) had a hole three deep under it, so every pass said 「採掘場の入口の床と頭上を再確認します」.
// The mine is entered from the top landing when the approach's floor is gone (src/modes/mining/mine-route.js `entryStand`).
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { enterMine, leaveMine } = require('../src/modes/mining/mine-route')

const b = (name, properties = {}, boundingBox = 'block') => ({ known: true, name: `minecraft:${name}`, properties, boundingBox, extra: [] })
const air = b('air', {}, 'empty')
function world (x, y, z) {
  if (x === 15360 && z === 11501 && y <= 77 && y >= 60) return b('ladder', { facing_direction: 4 }, 'empty')
  if (x === 15358 && z === 11501 && y >= 74 && y <= 76) return air // the approach's floor and the hole under it
  return y <= 76 ? b('stone') : air
}

function setup (feet0) {
  const plan = { id: 'top-landing', shaft: {
    topY: 77, bottomY: -55,
    columns: [{ x: 15360, z: 11501 }, { x: 15359, z: 11501 }, { x: 15360, z: 11500 }, { x: 15359, z: 11500 }],
    ladder: { x: 15360, z: 11501, face: 4, support: { x: 15361, z: 11501 } },
    approach: { x: 15358.5, y: 77, z: 11501.5 }, topLanding: { x: 15360.5, y: 77, z: 11502.5 }
  } }
  const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  let feet = { ...feet0 }
  const walks = []
  const receipt = async () => ({ status: 'completed', serverConfirmed: true })
  const ctx = {
    runtime: { raw: () => state, inventory: () => ({ known: true, items: [] }) },
    getFeet: () => feet, getBlock: world, cancelled: () => false, saveMine: async () => true, shared: {},
    hands: { feet: () => feet, block: world, approach: async () => false, walk: async target => { walks.push(target); feet = { ...target }; return true } },
    minePorts: {
      confirmPosition: receipt, walk: async target => { walks.push(target); feet = { ...target }; return receipt() },
      ladderMove: async ({ to }) => { feet = { ...to }; return receipt() },
      observe: async () => ({ status: 'blocked', code: 'TERRAIN_UNKNOWN' })
    }
  }
  return { ctx, branch: { plan }, walks, feet: () => feet }
}

test('on the top landing with the approach floor gone, the mine is entered from the landing', async () => {
  const s = setup({ x: 15360.5, y: 77, z: 11502.5 })
  const out = await enterMine(s.ctx, s.branch)
  assert.equal(out.status, 'completed', JSON.stringify(out))
  assert.ok(s.walks.every(p => Math.floor(p.x) !== 15358), 'no walk to the approach over the hole')
})

test('an exit one step below the shaft top uses a supported landing when the approach has lost its floor', async () => {
  const s = setup({ x: 15359.5, y: 76, z: 11501.5 })
  const { ctx, branch, walks } = s
  ctx.getBlock = (x, y, z) => x === 15359 && z === 11501 && y === 76 ? air : world(x, y, z)
  const out = await leaveMine(ctx, branch)
  assert.equal(out.serverConfirmed, true)
  assert.equal(walks.length, 1)
  assert.deepEqual(s.feet(), branch.plan.shaft.topLanding)
})
