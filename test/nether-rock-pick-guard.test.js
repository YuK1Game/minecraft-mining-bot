'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { rockPickGuard, IDLE_LOOKS } = require('../src/modes/nether/rock-pick-guard')

const pick = (name, left) => ({ name: `minecraft:${name}`, count: 1, durabilityKnown: true, durabilityRemaining: left })
const stack = (name, count) => ({ name: `minecraft:${name}`, count })
function scene (items, { makes = true } = {}) {
  const lines = [], asked = []
  const ctx = {
    shared: {}, log: line => lines.push(line), getFeet: () => ({ x: 0, y: 64, z: 0 }), getBlock: () => ({ name: 'minecraft:netherrack' }),
    runtime: { inventory: () => ({ known: true, items }) },
    supplies: { acquire: async (name, n) => { asked.push([name, n]); if (makes) items.push(pick('stone_pickaxe', 131)); return { reason: makes ? 'ok' : 'no table place' } } },
    operations: { playerWorkstations: { recoverNearby: async () => [{ phase: 'completed' }] } }
  }
  return { ctx, lines, asked, items }
}

test('the pearl hunt shape: only a diamond pickaxe kept from rock and the parts carried → a stone pickaxe is made', async () => {
  // Live 2026-12-10 10:21-10:24 JST: diamond 122 uses, cobblestone 57, sticks 2, logs 6, a crafting table.
  const s = scene([pick('diamond_pickaxe', 122), stack('cobblestone', 57), stack('stick', 2), stack('oak_log', 6), stack('crafting_table', 1)])
  const out = await rockPickGuard(s.ctx, { dimension: 'nether' })
  assert.equal(out.phase, 'waiting')
  assert.deepEqual(s.asked, [['stone_pickaxe', 1]])
  assert.match(s.lines.join('\n'), /石のツルハシを作りました（作業台は持ち物に戻しました）/)
  assert.equal(await rockPickGuard(s.ctx, { dimension: 'nether' }), null)
})

test('nothing is done with a rock pickaxe carried, without parts, or outside the nether', async () => {
  assert.equal(await rockPickGuard(scene([pick('stone_pickaxe', 3), stack('cobblestone', 57), stack('stick', 2), stack('crafting_table', 1)]).ctx, { dimension: 'nether' }), null)
  assert.equal(await rockPickGuard(scene([stack('cobblestone', 20), stack('stick', 2), stack('crafting_table', 1)]).ctx, { dimension: 'nether' }), null)
  const s = scene([stack('cobblestone', 57), stack('stick', 2), stack('crafting_table', 1)])
  assert.equal(await rockPickGuard(s.ctx, { dimension: 'overworld' }), null)
  assert.equal(s.asked.length, 0)
})

test('a making that gives nothing rests after its looks', async () => {
  const s = scene([stack('cobblestone', 57), stack('stick', 2), stack('crafting_table', 1)], { makes: false })
  for (let i = 0; i < IDLE_LOOKS - 1; i++) assert.equal((await rockPickGuard(s.ctx, { dimension: 'nether', now: 1000 })).phase, 'waiting')
  assert.equal(await rockPickGuard(s.ctx, { dimension: 'nether', now: 1000 }), null)
  assert.equal(await rockPickGuard(s.ctx, { dimension: 'nether', now: 2000 }), null)
  assert.equal(s.asked.length, IDLE_LOOKS)
})
