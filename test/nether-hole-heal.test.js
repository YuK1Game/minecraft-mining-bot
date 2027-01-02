'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { heal, unseal, shutFromGhast, WAIT_MS } = require('../src/modes/nether/hole-heal')

const post = () => ({ ready: true, mouth: { x: 4, y: 60, z: 0 }, cells: [{ x: 5, y: 60, z: 0 }, { x: 6, y: 60, z: 0 }] })

function scene ({ feet = { x: 6.5, y: 60, z: 0.5 }, meal = true } = {}) {
  const blocks = new Map()
  const placed = [], mined = [], walks = [], logs = []
  let eaten = 0
  const ctx = {
    shared: {},
    log: line => logs.push(line),
    getBlock: (x, y, z) => ({ known: true, name: blocks.get(`${x},${y},${z}`) ?? 'minecraft:air' }),
    operations: { food: { preview: () => ({ ready: meal }), eat: async () => { eaten++ } } },
    hands: {
      walk: async p => { walks.push(p); return true },
      place: async c => { placed.push(c); blocks.set(`${c.x},${c.y},${c.z}`, 'minecraft:cobblestone'); return true },
      pick: async () => true,
      mine: async c => { mined.push(c); blocks.delete(`${c.x},${c.y},${c.z}`); return true }
    }
  }
  return { ctx, feet, placed, mined, walks, logs, eaten: () => eaten }
}
const piglin = { entityType: 'minecraft:piglin', alive: true, position: { x: -2, y: 60, z: 0 } }

test('hurt by its pearl hole, the Bot goes to the end, shuts the mouth with an enemy about, and eats', async () => {
  const n = { pearlPost: post() }
  let s = scene({ feet: { x: 4.5, y: 60, z: 0.5 } })
  let r = await heal(s.ctx, n, s.feet, { hostiles: [piglin] })
  assert.match(r.reason, /横穴の奥へ入ります/)
  assert.deepEqual(s.walks[0], { x: 6.5, y: 60, z: 0.5 })
  s = scene()
  r = await heal(s.ctx, n, s.feet, { hostiles: [piglin] })
  assert.deepEqual(s.placed.map(c => [c.x, c.y, c.z]), [[4, 60, 0], [4, 61, 0]])
  assert.equal(n.pearlPost.sealed, true)
  assert.equal(s.eaten(), 1)
  assert.match(s.logs[0], /入口をふさいで回復を待ちます/)
})

test('the pearl hole is no refuge far from it, or with nothing to eat', async () => {
  const n = { pearlPost: post() }
  let s = scene({ feet: { x: 20.5, y: 60, z: 0.5 } })
  assert.equal(await heal(s.ctx, n, s.feet, { hostiles: [piglin] }), null)
  s = scene({ meal: false })
  assert.equal(await heal(s.ctx, n, s.feet, { hostiles: [piglin], hunger: 10 }), null)
  s = scene()
  await heal(s.ctx, n, s.feet, { hostiles: [] })
  assert.equal(s.placed.length, 0, 'no enemy and no blow: the mouth stays open')
})

test('a rejected seal never reports that the entrance has been shut', async () => {
  const s = scene(), n = { pearlPost: post() }
  s.ctx.hands.place = async () => false
  const res = await heal(s.ctx, n, s.feet, { hostiles: [piglin] })
  assert.equal(s.eaten(), 1)
  assert.ok(!n.pearlPost.sealed)
  assert.doesNotMatch(res.reason, /入口をふさぎ/)
  assert.match(res.reason, /回復/)
})

test('the shut mouth is opened again, after a shooter has gone or after its wait', async () => {
  const s = scene()
  const p = post()
  p.sealed = true
  s.ctx.hands.place(p.mouth); s.ctx.hands.place({ ...p.mouth, y: 61 })
  assert.match(await unseal(s.ctx, p, { shot: true, now: 1000 }), /離れるのを待ちます/)
  assert.equal(s.mined.length, 0)
  assert.match(await unseal(s.ctx, p, { shot: true, now: 1000 + WAIT_MS }), /掘って開けます/)
  assert.match(await unseal(s.ctx, p, { shot: false, now: 1000 + WAIT_MS + 1 }), /掘って開けます/)
  assert.equal(await unseal(s.ctx, p, { now: 1000 + WAIT_MS + 2 }), null)
  assert.equal(p.sealed, undefined)
  assert.deepEqual(s.mined.map(c => c.y), [61, 60])
})

test('a mouth that takes no block is shut at the hole\'s first cell, said once, and opened again from there', async () => {
  const n = { pearlPost: post() }
  const s = scene()
  const place = s.ctx.hands.place
  s.ctx.hands.place = async c => c.x === 4 ? false : place(c)
  await heal(s.ctx, n, s.feet, { hostiles: [piglin] })
  assert.deepEqual(s.placed.map(c => [c.x, c.y, c.z]), [[5, 60, 0], [5, 61, 0]])
  assert.equal(n.pearlPost.sealed, true)
  assert.match(s.logs.join('\n'), /横穴の入口（4, 60, 0）にブロックを置けませんでした/)
  await heal(s.ctx, n, s.feet, { hostiles: [piglin] })
  assert.equal(s.placed.length, 2, 'shut: nothing more is laid')
  assert.match(await unseal(s.ctx, n.pearlPost, { now: 1000 }), /掘って開けます/)
  assert.deepEqual(s.mined[0], { x: 5, y: 61, z: 0 })
})

test('no block is tried where a body stands: the first cell instead, or none', async () => {
  const s = scene(), p = post()
  const at = (x, z = 0.5) => ({ kind: 'mob', alive: true, entityType: 'minecraft:zombie_pigman', position: { x, y: 60, z } })
  let actors = [at(4.4), at(5.6)]
  s.ctx.runtime = { host: () => ({ entities: { snapshot: () => actors } }) }
  assert.equal(await shutFromGhast(s.ctx, p, p.cells[1]), null)
  assert.equal(s.placed.length, 0)
  actors = [at(3.9)]
  assert.match(await shutFromGhast(s.ctx, p, p.cells[1]), /ガストが離れるのを待ちます/)
  assert.deepEqual(s.placed.map(c => c.x), [5, 5])
})

test('a ghast in sight shuts the mouth from the end, and an opening once begun is finished', async () => {
  const s = scene(), p = post(), end = p.cells[1]
  assert.equal(await shutFromGhast(s.ctx, p, p.cells[0]), null, 'only from the end')
  assert.match(await shutFromGhast(s.ctx, p, end), /ガストが離れるのを待ちます/)
  assert.deepEqual(s.placed.map(c => [c.x, c.y, c.z]), [[4, 60, 0], [4, 61, 0]])
  assert.match(s.logs.join(), /入口をふさぎました/)
  assert.match(await unseal(s.ctx, p, { shot: true, now: 1000 }), /離れるのを待ちます/)
  assert.match(await unseal(s.ctx, p, { shot: true, now: 1000 + WAIT_MS }), /掘って開けます/)
  assert.match(await unseal(s.ctx, p, { shot: true, now: 1100 + WAIT_MS }), /掘って開けます/)
  assert.equal(await unseal(s.ctx, p, { shot: true, now: 1200 + WAIT_MS }), null)
  assert.equal(p.opening, undefined)
  s.ctx.hands.place = async () => false
  assert.equal(await shutFromGhast(s.ctx, p, end), null)
})
