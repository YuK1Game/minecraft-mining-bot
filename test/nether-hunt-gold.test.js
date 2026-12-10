'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const gold = require('../src/modes/nether/hunt-gold')

const ORE = 'minecraft:nether_gold_ore'
const at = { x: 0, y: 64, z: 0 }
const pending = reason => ({ status: 'pending', reason })

function setup ({ ores = [], items = [], worn = [], actors = [], health = 20 } = {}) {
  const blocks = new Map(ores.map(p => [`${p.x},${p.y},${p.z}`, ORE]))
  const mined = [], logs = [], walks = []
  const state = { items: [...items], actors }
  const ctx = {
    shared: {},
    log: line => logs.push(line),
    getFeet: () => ({ x: at.x + 0.5, y: at.y, z: at.z + 0.5 }),
    getBlock: (x, y, z) => ({ known: true, name: blocks.get(`${x},${y},${z}`) ?? 'minecraft:netherrack', boundingBox: 'block' }),
    runtime: {
      raw: () => ({ health }),
      armor: () => ({ known: true, worn }),
      inventory: () => ({ items: state.items }),
      host: () => ({ entities: { snapshot: () => state.actors } })
    },
    hands: {
      pick: async () => true,
      mine: async p => { mined.push(p); blocks.delete(`${p.x},${p.y},${p.z}`); return true },
      walk: async p => { walks.push(p); return true }
    }
  }
  return { ctx, mined, logs, walks, state }
}

test('hunt gold mines the ore beside the Bot while no gold boots are had, and reports the nuggets', async () => {
  const s = setup({ ores: [{ x: 1, y: 65, z: 0 }] })
  const hunt = {}
  const r = await gold.step(s.ctx, at, hunt, { pending, now: 1000 })
  assert.equal(r.status, 'pending')
  assert.deepEqual(s.mined.map(p => [p.x, p.y, p.z]), [[1, 65, 0]])
  assert.match(s.logs[0], /金のブーツがなくピグリンに襲われるため/)
  s.state.items = [{ name: 'minecraft:gold_nugget', count: 4 }]
  assert.equal(await gold.step(s.ctx, at, hunt, { pending, now: 1000 + gold.PICK_MS + 1 }), null)
  assert.match(s.logs.at(-1), /金塊を 4 個拾いました/)
})

test('hunt gold leaves the ore alone with boots, enough gold, or a piglin near', async () => {
  const ores = [{ x: 1, y: 64, z: 0 }]
  let s = setup({ ores, worn: [{ name: 'minecraft:golden_boots' }] })
  assert.equal(await gold.step(s.ctx, at, {}, { pending, now: 1 }), null)
  s = setup({ ores, items: [{ name: 'minecraft:gold_nugget', count: 36 }] })
  assert.equal(await gold.step(s.ctx, at, {}, { pending, now: 1 }), null)
  s = setup({ ores, actors: [{ entityType: 'minecraft:piglin', alive: true, dimension: 'nether', position: { x: 8, y: 64, z: 0 } }] })
  assert.equal(await gold.step(s.ctx, at, {}, { pending, now: 1 }), null)
  s = setup({ ores, health: 10 })
  assert.equal(await gold.step(s.ctx, at, {}, { pending, now: 1 }), null)
  assert.equal(s.mined.length, 0)
})

test('hunt gold goes to an ore a few metres off by the route that digs, and gives it up after its time', async () => {
  const s = setup({ ores: [{ x: 4, y: 64, z: 0 }] })
  const hunt = {}
  let calls = 0
  const build = () => async () => { calls++; return { ok: false, code: 'test' } }
  const r = await gold.step(s.ctx, at, hunt, { pending, now: 1000, build })
  assert.match(r.reason, /掘る・積む道で近づきます/)
  assert.equal(calls, 1)
  assert.equal(await gold.step(s.ctx, at, hunt, { pending, now: 1000 + gold.ORE_MS + 1, build }), null)
  assert.ok(hunt.gold.skip.includes('4,64,0'))
})

test('hunt gold finds the nearest ore and skips one beside lava', () => {
  const blocks = new Map([['3,64,0', ORE], ['0,64,2', ORE], ['0,64,3', 'minecraft:lava']])
  const getBlock = (x, y, z) => ({ known: true, name: blocks.get(`${x},${y},${z}`) ?? 'minecraft:netherrack' })
  const ore = gold.nearestOre(getBlock, at, new Set())
  assert.deepEqual([ore.x, ore.y, ore.z], [3, 64, 0])
})

test('with a pair of boots\' gold in the bag the boots are made where the Bot stands and put on', async () => {
  const s = setup({ items: [{ name: 'minecraft:gold_ingot', count: 3 }, { name: 'minecraft:gold_nugget', count: 9 }] })
  const asked = []
  let equipped = 0
  s.ctx.supplies = { acquire: async (name, n) => { asked.push([name, n]); s.state.items = [{ name: 'minecraft:golden_boots', count: 1 }]; return { reason: 'made' } } }
  s.ctx.operations = { armor: { equipBest: async () => { equipped++ } }, playerWorkstations: { recoverNearby: async () => [] } }
  const hunt = {}
  let r = await gold.step(s.ctx, at, hunt, { pending, now: 1000 })
  assert.deepEqual(asked, [['golden_boots', 1]])
  assert.match(s.logs.join('\n'), /ここで作って着けます/)
  assert.match(s.logs.join('\n'), /金のブーツを作りました/)
  r = await gold.step(s.ctx, at, hunt, { pending, now: 2000 })
  assert.match(r.reason, /金のブーツを着けます/)
  assert.equal(equipped, 1)
})

test('armour not received yet (just through the gate) is taken as held: no gold work', async () => {
  const s = setup({ ores: [{ x: 1, y: 64, z: 0 }] })
  s.ctx.runtime.armor = () => ({ known: false, worn: [] })
  assert.equal(await gold.step(s.ctx, at, {}, { pending, now: 1 }), null)
  assert.equal(s.logs.length, 0)
})
