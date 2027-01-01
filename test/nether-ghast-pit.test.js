'use strict'

// Under a lid on the forest's floor while a ghast is about (src/modes/nether/ghast-pit.js).
const test = require('node:test')
const assert = require('node:assert/strict')
const pit = require('../src/modes/nether/ghast-pit')

const k = (x, y, z) => `${x},${y},${z}`
const GHAST = { entityType: 'minecraft:ghast', alive: true, position: { x: 20, y: 95, z: 0 } }

// Netherrack under y 84, air above. `open`: cells of the floor that are air.
function bot ({ feet = { x: 0, y: 84, z: 0 }, open = [], actors = [GHAST], health = 20, bag = 'minecraft:cobblestone', digs = true } = {}) {
  const changed = new Map(open.map(c => [k(...c), 'minecraft:air']))
  const state = { feet: { ...feet }, lines: [], walks: [], pillars: 0, eaten: 0, actors, health, hungry: health < 20 }
  const getBlock = (x, y, z) => {
    const name = changed.get(k(x, y, z)) ?? (y < 84 ? 'minecraft:netherrack' : 'minecraft:air')
    return { known: true, name, boundingBox: name === 'minecraft:air' ? 'empty' : 'block' }
  }
  const set = (p, name) => changed.set(k(p.x, p.y, p.z), name)
  const ctx = {
    shared: {}, getBlock, log: line => state.lines.push(line), cancelled: () => false,
    getFeet: () => ({ x: state.feet.x + 0.5, y: state.feet.y, z: state.feet.z + 0.5 }),
    runtime: { raw: () => ({ health: state.health, dimension: 'nether' }), inventory: () => ({ known: true, items: [{ name: bag, count: 20, slot: 0 }] }),
      host: () => ({ entities: { snapshot: () => state.actors } }) },
    operations: { food: { preview: () => ({ ready: state.hungry }), eat: async () => { state.eaten++; state.hungry = false }, snapshot: () => ({ hunger: 20 }) } },
    hands: {
      block: getBlock, pick: async () => true, why: () => 'REFUSED',
      walk: async to => { state.walks.push(to); state.feet = { x: Math.floor(to.x), y: to.y, z: Math.floor(to.z) }; return true },
      mine: async cell => {
        if (!digs) return false
        set(cell, 'minecraft:air')
        if (cell.accessPreparation === 'travel_down') state.feet = { x: cell.x, y: cell.y, z: cell.z }
        return true
      },
      place: async cell => { set(cell, 'minecraft:cobblestone'); return true },
      pillar: async (column, y) => { state.pillars++; set({ ...column, y }, 'minecraft:cobblestone'); state.feet = { x: column.x, y: y + 1, z: column.z }; return { ok: true } }
    }
  }
  return { ctx, state, getBlock }
}

test('with a ghast about the Bot goes under a lid where it stands, and comes out once the ghast is gone', async () => {
  const { ctx, state, getBlock } = bot(), n = { pearlGoal: 12 }
  assert.match(await pit.enter(ctx, n, { now: 1000 }), /穴で待ちます/)
  assert.deepEqual(state.feet, { x: 0, y: 81, z: 0 })
  assert.equal(getBlock(0, 83, 0).boundingBox, 'block', 'the lid is on')
  assert.equal(pit.inside(ctx, n), true)
  assert.match(await pit.stay(ctx, n, { now: 60000 }), /ふたをした穴/)
  assert.equal(state.pillars, 0)
  state.actors = []
  assert.match(await pit.stay(ctx, n, { now: 60000 + pit.QUIET_MS - 1 }), /ふたをした穴/)
  assert.match(await pit.stay(ctx, n, { now: 60000 + pit.QUIET_MS }), /出ます/)
  assert.deepEqual(state.feet, { x: 0, y: 84, z: 0 })
  assert.equal(n.ghastPit, undefined)
  assert.equal(await pit.stay(ctx, n, { now: 80000 }), null)
})

test('hurt and fed it stays under the lid until the health is back, and eats there', async () => {
  const { ctx, state } = bot({ health: 9 }), n = { pearlGoal: 12, pearlHunt: { arrived: {} }, returning: 'supplies' }
  assert.equal((await pit.heal(ctx, n, { now: 1000, dig: true })).phase, 'recovering')
  assert.equal(n.returning, null)
  state.actors = []
  assert.match((await pit.heal(ctx, n, { now: 30000 })).reason, /ふたをした穴/)
  assert.equal(state.eaten, 1)
  state.health = 17
  assert.match((await pit.heal(ctx, n, { now: 31000 })).reason, /出ます/)
  assert.equal(state.feet.y, 84)
})

test('an open wall moves the pit, and it is not dug without a ghast, a block for the lid or a floor', async () => {
  const moved = bot({ open: [[1, 82, 0]] }), n = {}
  assert.ok(await pit.enter(moved.ctx, n, { now: 1000 }))
  assert.notDeepEqual(n.ghastPit, { x: 0, y: 84, z: 0 })
  assert.equal(moved.state.walks.length, 1)
  assert.equal(await pit.enter(bot({ actors: [] }).ctx, {}, { now: 1000 }), null)
  assert.equal(await pit.enter(bot({ bag: 'minecraft:string' }).ctx, {}, { now: 1000 }), null)
  const refused = bot({ digs: false }), kept = {}
  assert.equal(await pit.enter(refused.ctx, kept, { now: 1000 }), null)
  assert.equal(kept.ghastPit, undefined)
  assert.match(refused.state.lines.join('\n'), /REFUSED/)
})

test('a ghast that never leaves holds the Bot ten minutes at most, and a death forgets the pit', async () => {
  const { ctx, state } = bot(), n = {}
  await pit.enter(ctx, n, { now: 1000 })
  assert.match(await pit.stay(ctx, n, { now: 1000 + pit.CAP_MS }), /出ます/)
  assert.equal(await pit.enter(ctx, n, { now: 2000 + pit.CAP_MS }), null)
  n.ghastPit = { x: 0, y: 84, z: 0 }
  state.feet = { x: 300, y: 84, z: 0 }
  assert.equal(await pit.stay(ctx, n, { now: 3000 }), null)
  assert.equal(n.ghastPit, undefined)
})

test('the forest hunt does not climb back to its arrival under a ghast', async () => {
  const { ctx, state } = bot(), lines = state.lines
  const { stepPearlHunt, HUNT_V } = require('../src/modes/nether/warped-forest')
  ctx.hands.pillar = async () => assert.fail('no pillar in the ghast\'s sight')
  ctx.buildWalk = () => async () => assert.fail('no route up in the ghast\'s sight')
  ctx.runtime.inventory = () => ({ known: true, items: [{ name: 'minecraft:cobblestone', count: 64, slot: 0 }, { name: 'minecraft:cooked_beef', count: 20, slot: 1 }, { name: 'minecraft:stone_sword', count: 1, slot: 2 }] })
  ctx.runtime.armor = () => ({ known: true, worn: [{ name: 'minecraft:golden_boots' }, { name: 'minecraft:iron_chestplate' }] })
  ctx.runtime.host = () => ({ world: { biomeColumns: () => [] }, entities: { snapshot: () => state.actors, nearby: () => state.actors } })
  ctx.where = () => ({ ...ctx.getFeet(), y: state.feet.y + 1.62 })
  const site = { x: 0, z: 0 }
  const arrived = { at: 1000, seen: 1000, entered: 1000, pearls: 0, carriedIn: 0, cell: { x: 8, y: 112, z: 0 }, site }
  const n = { gate: { x: 300, y: 84, z: 0 }, pearlGoal: 12, warped: { ...site, d: 300 }, pearlHunt: { v: HUNT_V, arrived }, fortressTunnel: { goal: site, done: true, dug: [], refused: [] } }
  let out = null
  for (let i = 0; i < 6 && !n.ghastPit; i++) out = await stepPearlHunt(ctx, n, { target: 12, now: () => 2000 + i * 15000 })
  assert.ok(n.ghastPit || n.pearlPost, `${out?.reason}\n${lines.join('\n')}`)
})
