'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { cell } = require('../src/modes/dragon-nether-portal')
const { key } = require('../src/modes/nether/tunnel-cells')
const { candidates, plan, aperture } = require('../src/modes/nether/blaze-gallery-plan')
const { step } = require('../src/modes/nether/blaze-gallery')
const { stepNether } = require('../src/modes/dragon-nether')

function fortress () {
  const feet = { x: -14.5, y: 68, z: -10.5 }, spawner = { x: 1, y: 62, z: 1 }
  const writes = new Map(), dug = [], digs = [], walks = [], strikes = [], actors = []
  const air = p => writes.set(key(p), 'air')
  for (let x = -24; x <= -15; x++) for (const y of [68, 69]) {
    const p = { x, y, z: -11 }
    air(p)
    dug.push(key(p))
  }
  const getBlock = (x, y, z) => {
    const k = key({ x, y, z }), under = Math.abs(x - spawner.x) <= 2 && Math.abs(z - spawner.z) <= 3
    const name = writes.get(k) ?? (k === key(spawner) ? 'mob_spawner'
      : y >= 62 && y <= 64 && Math.abs(x) <= 6 && Math.abs(z) <= 6 ? 'air'
        : (y >= 59 && y <= 61 && x === -2 && Math.abs(z) <= 3) ? 'air'
          : under && y <= 61 ? 'nether_brick' : 'netherrack')
    return { known: name !== '?', name: 'minecraft:' + name, extra: [], boundingBox: name === 'air' ? 'empty' : 'block' }
  }
  const n = { roundTrip: true, banked: true, firstReturned: true, sheltered: true, fortress: { ...spawner, y: 61 },
    gate: { x: -120, y: 68, z: -11 }, blazeSpawner: spawner, fortressTunnel: { dug, v: 4 } }
  const items = [{ name: 'minecraft:cooked_beef', count: 18 }, { name: 'minecraft:iron_sword', count: 1 },
    { name: 'minecraft:iron_pickaxe', count: 1 }]
  let now = 10000
  const ctx = {
    getBlock, getFeet: () => feet, where: () => ({ ...feet, y: feet.y + 1.62 }),
    memory: { stage: 'nether', nether: n }, shared: { expeditionStarterOnly: true }, now: () => now,
    supplies: { countPotion: () => 0 }, cancelled: () => false,
    runtime: {
      raw: () => ({ dimension: 'nether', health: 20 }), inventory: () => ({ known: true, items }),
      host: () => ({ entities: { nearby: () => actors }, world: {} }),
      expeditionStrike: async (a, weapon) => { strikes.push([a.runtimeId, weapon]); return { hitsRequested: 1 } }
    },
    hands: {
      pick: async () => true, canMine: () => true, mine: async p => { digs.push(p); air(p); return true },
      walk: async p => {
        const at = cell(p)
        assert.equal(getBlock(at.x, at.y, at.z).name, 'minecraft:air')
        assert.equal(getBlock(at.x, at.y + 1, at.z).name, 'minecraft:air')
        assert.equal(getBlock(at.x, at.y - 1, at.z).boundingBox, 'block')
        walks.push(p)
        Object.assign(feet, p)
        return true
      }
    }
  }
  const tick = () => step(ctx, n, cell(feet), { enemies: actors, rods: 0, recordStep: require('../src/modes/dragon-nether-route').recordStep })
  return { ctx, n, feet, writes, actors, items, digs, walks, strikes, tick, advance: ms => { now += ms } }
}

test('excavate a roofed approach and open the slit only from behind its lip, never through the spawner', async () => {
  const f = fortress()
  for (let i = 0; i < 50 && !f.n.blazeGallery; i++) {
    const out = await f.tick()
    assert.equal(out?.done, false, String(i))
    assert.deepEqual(f.n.fortressTunnel.dug.slice(20), f.digs.map(key))
  }
  const post = f.n.blazeGallery
  assert.ok(post)
  const { stand, slot } = post
  assert.equal(key(cell(f.feet)), key(stand))
  assert.equal(f.ctx.getBlock(stand.x, stand.y + 2, stand.z).boundingBox, 'block')
  assert.equal(f.ctx.getBlock(slot.x, slot.y, slot.z).boundingBox, 'block')
  assert.deepEqual(f.digs.slice(-2).map(key), aperture(post, f.n.blazeSpawner).map(key))
  assert.ok(!f.digs.some(p => p.x === f.n.blazeSpawner.x && p.z === f.n.blazeSpawner.z))
  assert.ok(f.walks.every(p => !f.digs.some(q => key({ ...cell(p), y: p.y - 1 }) === key(q))))
  assert.ok(f.n.route.length)
  f.actors.push({ runtimeId: '8', alive: true, entityType: 'minecraft:blaze', positionKnown: true, position: { ...slot, y: slot.y + 1 } })
  await f.tick()
  assert.deepEqual(f.strikes, [['8', 'melee']])
  assert.equal(f.items.some(i => /blaze_rod/.test(i.name)), false)
  f.advance(46000)
  assert.match((await f.tick()).reason, /別の迎撃位置/)
})

test('a full reported mine action without air never creates a tunnel or a step, even after retry', async () => {
  const f = fortress(), old = [...f.n.fortressTunnel.dug]
  f.ctx.hands.mine = async () => true
  for (let i = 0; i < 5; i++) await f.tick()
  assert.deepEqual(f.n.fortressTunnel.dug, old)
  assert.deepEqual(f.walks, [])
  assert.equal(f.n.blazeGallery, undefined)
})

test('unknown, lava, protected support and a changed scope stop a cut before the first strike', async () => {
  for (const change of ['?', 'lava', 'chest', 'gravel', 'cancelled']) {
    const f = fortress()
    f.ctx.hands.pick = async p => {
      if (change === 'cancelled') f.ctx.cancelled = () => true
      else f.writes.set(key({ ...p, y: p.y + 1 }), change)
      return true
    }
    await f.tick()
    assert.ok(f.ctx.shared.blazeGallery?.post)
    assert.equal(f.digs.length, 0)
    assert.equal(f.walks.length, 0)
  }
})

test('the whole way must be enclosed, with an actual spawner, floor, roof and open deck', () => {
  const f = fortress(), get = f.ctx.getBlock, at = cell(f.feet), spawner = f.n.blazeSpawner
  const dug = new Set(f.n.fortressTunnel.dug)
  const first = candidates(get, at, spawner, dug)[0]
  assert.ok(plan(get, at, spawner, dug, first)?.length)
  const cut = (x, y, z) => x === -8 ? { known: false } : get(x, y, z)
  assert.equal(plan(cut, at, spawner, dug, first), null)
  for (const p of [spawner, { ...first.stand, y: first.stand.y - 1 }, { ...first.stand, y: first.stand.y + 2 },
    { ...first.slot, y: spawner.y }]) {
    f.writes.set(key(p), '?')
    assert.equal(plan(get, at, spawner, dug, first), null)
    f.writes.delete(key(p))
  }
})

test('live hunt selection reaches the slit through rock with blazes already there, and banks only received rods', async () => {
  const f = fortress()
  f.actors.push(...[0, 2].map(x => ({ dimension: 'nether', entityType: 'minecraft:blaze', alive: true,
    runtimeId: String(x + 1), hostile: true, positionKnown: true, kind: 'mob', distance: 12, position: { x, y: 62, z: 1 } })))
  for (let i = 0; i < 50 && !f.n.blazeGallery; i++) {
    const out = await stepNether(f.ctx)
    assert.equal(out.done, false)
    assert.equal(f.n.returning, undefined, out.reason)
    assert.match(out.reason, /スポナー|迎撃/)
  }
  assert.ok(f.n.blazeGallery)
  const length = f.walks.length
  f.items.push({ name: 'minecraft:blaze_rod', count: 2 })
  await stepNether(f.ctx)
  assert.equal(f.n.returning, 'secure_rods')
  assert.equal(f.walks.length, length)
  assert.ok(f.walks.every(p => p.y < 62 || p.z < -5 || p.x < -5))
})

test('a later trip checks the same gallery again, without cutting the deck again or trusting a lost floor', async () => {
  const f = fortress()
  const start = { ...f.feet }
  for (let i = 0; i < 48 && !f.n.blazeGallery; i++) await f.tick()
  const saved = structuredClone(f.n.blazeGallery)
  assert.ok(saved)
  const digs = f.digs.length
  Object.assign(f.feet, start)
  f.ctx.shared = { expeditionStarterOnly: true }
  for (let i = 0; i < 48 && !f.ctx.shared.blazeGallery?.watch; i++) await f.tick()
  assert.equal(key(cell(f.feet)), key(saved.stand))
  assert.deepEqual(f.n.blazeGallery, saved)
  assert.equal(f.digs.length, digs)
  f.writes.set(key({ ...saved.stand, y: saved.stand.y - 1 }), '?')
  assert.match((await f.tick()).reason, /確認し直/)
  assert.equal(f.ctx.shared.blazeGallery.watch, null)
})

test('an unconfirmed walk cannot append a route and a hurt hunter cannot start a new cut', async () => {
  const f = fortress()
  f.ctx.hands.walk = async () => true
  await f.tick()
  assert.equal(f.n.route, undefined)
  assert.ok(f.digs.length > 0)
  const before = f.digs.length
  f.ctx.runtime.raw = () => ({ dimension: 'nether', health: 14 })
  assert.equal(await f.tick(), null)
  assert.equal(f.digs.length, before)
})

test('a rod falling into a previous window is collected from within the tunnel only on an inventory update', async () => {
  const f = fortress()
  for (let i = 0; i < 48 && !f.n.blazeGallery; i++) await f.tick()
  const { stand, slot } = f.n.blazeGallery
  const adjacent = [...f.walks].reverse().map(cell).find(p => p.y === stand.y &&
    Math.abs(p.x - stand.x) + Math.abs(p.z - stand.z) === 1)
  assert.ok(adjacent)
  Object.assign(f.feet, { x: adjacent.x + 0.5, y: adjacent.y, z: adjacent.z + 0.5 })
  const rod = { name: 'minecraft:blaze_rod', kind: 'item', alive: true, dimension: 'nether', count: 1,
    positionKnown: true, uniqueId: '91', position: { x: slot.x + 0.5, y: slot.y + 1.11, z: slot.z + 0.5 } }
  f.actors.push(rod)
  const before = f.digs.length
  const picking = await stepNether(f.ctx)
  assert.match(picking.reason, /小窓に落ちた/)
  assert.equal(key(cell(f.feet)), key(stand))
  assert.equal(f.n.returning, undefined)
  assert.equal(f.digs.length, before)
  assert.equal(f.items.some(i => i.name === rod.name), false)
  f.items.push({ name: rod.name, count: 2 })
  await stepNether(f.ctx)
  assert.equal(f.n.returning, 'secure_rods')
})

test('no window pickup goes through an unreceived cell, an exposed stand or a missing floor', async () => {
  const { gather } = require('../src/modes/nether/blaze-gallery-drops')
  const f = fortress(), at = cell(f.feet), s = {}
  const slot = { x: at.x - 3, y: at.y + 1, z: at.z + 1 }
  const rod = { name: 'minecraft:blaze_rod', positionKnown: true, position: { x: slot.x + 0.5, y: slot.y + 0.1, z: slot.z + 0.5 } }
  f.writes.set(key(slot), 'air')
  const dug = new Set([...f.n.fortressTunnel.dug, key(slot)])
  const run = cover => gather(f.ctx, f.n, s, at, dug, [rod], cover, () => {})
  assert.equal(await run({ allow: p => p.x !== at.x - 1 }), null)
  for (const name of ['air', 'lava', '?']) {
    f.writes.set(key({ ...at, x: at.x - 1, y: at.y - 1 }), name)
    assert.equal(await run(), null)
  }
  assert.deepEqual(f.walks, [])
})

test('a rod next to the top of a return stair is approached one received step down, never into a hostile', async () => {
  const { gather } = require('../src/modes/nether/blaze-gallery-drops')
  const f = fortress(), at = cell(f.feet), s = {}, dug = new Set(f.n.fortressTunnel.dug)
  const step = { ...at, x: at.x + 1, y: at.y - 1 }, slot = { ...at, x: at.x + 2 }
  const rod = { name: 'minecraft:blaze_rod', positionKnown: true, position: { x: slot.x + 0.5, y: slot.y + 0.11, z: slot.z + 0.5 } }
  for (const p of [step, { ...step, y: at.y }, { ...step, y: at.y + 1 }, slot, { ...slot, y: slot.y + 1 }]) {
    f.writes.set(key(p), 'air')
    dug.add(key(p))
  }
  const run = (enemies = []) => gather(f.ctx, f.n, s, at, dug, [rod], null, () => {}, enemies)
  assert.equal(await run([{ hostile: true, positionKnown: true, position: { ...step, x: step.x + 0.5, z: step.z + 0.5 } }]), null)
  const roof = { ...step, y: at.y + 2 }
  f.writes.set(key(roof), '?')
  assert.equal(await run(), null)
  assert.deepEqual(f.walks, [])
  f.writes.delete(key(roof))
  assert.match((await run()).reason, /小窓/)
  assert.equal(key(cell(f.feet)), key(step))
  assert.equal(f.items.some(i => i.name === rod.name), false)
})

test('a later staircase must not turn the first slit into a two-high entrance for blazes', async () => {
  const f = fortress()
  for (let i = 0; i < 48 && !f.n.blazeGallery; i++) await f.tick()
  const { stand, slot } = f.n.blazeGallery, spawner = f.n.blazeSpawner
  const { validPost, nextCut } = require('../src/modes/nether/blaze-gallery-plan')
  const side = { x: 2 * slot.x - stand.x, z: 2 * slot.z - stand.z, y: slot.y + 1 }
  const prev = { ...side, x: side.x + (slot.z - stand.z), z: side.z - (slot.x - stand.x), y: stand.y }
  const dug = new Set(f.n.fortressTunnel.dug)
  const get = f.ctx.getBlock
  f.writes.set(key({ ...side, y: spawner.y }), 'nether_brick')
  assert.equal(validPost(get, f.n.blazeGallery, spawner, dug), true)
  assert.equal(nextCut(get, prev, side, f.n.blazeGallery, spawner, dug), null, 'do not start the high cut')
  for (const p of [side, { ...side, y: side.y + 1 }]) {
    f.writes.set(key(p), 'air')
    dug.add(key(p))
  }
  assert.equal(validPost(get, f.n.blazeGallery, spawner, dug), false)
  assert.equal(nextCut(get, prev, side, f.n.blazeGallery, spawner, dug), null)
  f.n.fortressTunnel.dug = [...dug]
  const cap = { ...slot, y: spawner.y - 1 }
  assert.equal(key(require('../src/modes/nether/blaze-gallery-plan').brokenWindow(get, spawner, dug)), key(cap))
  let called = 0
  f.ctx.hands.placeStep = async p => {
    assert.equal(key(p), key(cap))
    called++
    f.writes.set(key(p), 'cobblestone')
    return true
  }
  assert.match((await f.tick()).reason, /塞ぎ/)
  assert.equal(called, 1)
  assert.equal(f.n.fortressTunnel.dug.includes(key(cap)), false)
  assert.equal(get(stand.x, stand.y, stand.z).name, 'minecraft:air')
})
