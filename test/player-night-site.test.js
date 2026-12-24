'use strict'

// The night pit off the Bot's own column (src/travel/night-site.js; runtime/long-travel-runtime.js `travelNightPit`).
// Live 2026-12-24 07:11-09:15 JST (the new world without a fixed day, a mountain and its lake): the pit was planned only
// under the feet; three refusals there and the whole night stood in the open (「夜です。穴を作れなかったため、その場で
// 朝まで待ちます」 120 times), with four deaths to skeletons and zombies in the same hours.
// Real: the pit's plan (travel/night-stop.js), the site search, the long trip's pit (dig, fall, lid) and its walk to the
// site. Stand-ins: the server (a mined cell is air, a placement is the received block, the feet fall into the cell mined
// under them) and the movement (a previewed walk arrives).
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pitSites, walkToSite } = require('../src/travel/night-site')
const { planPit } = require('../src/travel/night-stop')
const { createLongTravelRuntime } = require('../src/runtime/long-travel-runtime')

const SRC = path.resolve(__dirname, '..', 'src')
const block = name => ({ known: true, name: 'minecraft:' + name, boundingBox: ['air', 'water'].includes(name) ? 'empty' : 'block' })

// Grass at y 70 (feet in y 71), dirt to 67, stone below. `patch`: cells by 'x,y,z'.
function ground (patch = {}) {
  const changed = new Map(Object.entries(patch))
  const getBlock = (x, y, z) => block(changed.get(`${x},${y},${z}`) ?? (y > 70 ? 'air' : y === 70 ? 'grass_block' : y >= 67 ? 'dirt' : 'stone'))
  return { changed, getBlock }
}
// A lake's edge: the Bot stands at (0, 71, 0) over water; the shore east of x 1 is dry.
const LAKE = {}
for (let x = -3; x <= 0; x++) for (let z = -3; z <= 3; z++) for (const y of [68, 69, 70]) LAKE[`${x},${y},${z}`] = 'water'

test('over water the own column takes no pit; the nearest dry cell does, and the next ones after it', () => {
  const { getBlock } = ground(LAKE)
  const feet = { x: 0.5, y: 71, z: 0.5 }
  assert.equal(planPit(getBlock, feet).ready, false)
  const sites = pitSites(getBlock, feet)
  assert.ok(sites.length > 0)
  assert.equal(sites[0].x, 2.5, 'one cell off the lake: its west wall would be water, so the next one')
  assert.equal(sites[0].z, 0.5)
  assert.equal(sites[0].y, 71)
  assert.ok(sites.every(site => planPit(getBlock, site).ready === true))
  assert.deepEqual(pitSites(getBlock, { x: NaN, y: 71, z: 0 }), [])
})

test('the walk goes to the first site the movement previews and arrives at, at most a few of them', async () => {
  const sites = [{ x: 2.5, y: 71, z: 0.5 }, { x: 2.5, y: 71, z: 1.5 }, { x: 3.5, y: 71, z: 0.5 }]
  let at = { x: 0.5, y: 71, z: 0.5 }
  const started = []
  const out = await walkToSite({ sites, feet: () => at, sleep: async () => {}, moving: () => false,
    preview: site => ({ ready: site.z !== 0.5 || site.x !== 2.5 }), start: site => { started.push(site); at = { ...site } } })
  assert.deepEqual(out, sites[1], 'the first previews no way there')
  assert.deepEqual(started, [sites[1]])
  const nowhere = await walkToSite({ sites, feet: () => ({ x: 0.5, y: 71, z: 0.5 }), sleep: async () => {}, moving: () => false, preview: () => ({ ready: true }), start: () => {}, tries: 2 })
  assert.equal(nowhere, null, 'a walk that did not arrive is not a site')
})

test("at a lake's edge the long trip's pit walks to the dry shore, digs there and closes the lid", async () => {
  const g = ground(LAKE)
  const feet = { x: 0.5, y: 71, z: 0.5 }
  const lines = [], mined = [], placed = [], walks = []
  const bag = [{ slot: 0, name: 'minecraft:stone_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 100 }, { slot: 1, name: 'minecraft:dirt', count: 8 }]
  const getBlock = g.getBlock
  const trip = createLongTravelRuntime({
    require: name => name.startsWith('node:') ? require(name) : require(path.resolve(SRC, name)),
    host: { world: { getBlock }, shared: {}, log: line => lines.push(line) },
    raw: () => ({ phase: 'test' }),
    working: () => ({ position: { x: feet.x, y: feet.y + 1.62, z: feet.z }, inventory: { items: bag.filter(item => item.count > 0) }, heldItem: bag.find(item => item.slot === 0) ?? null, health: 20 }),
    movement: { preview: target => ({ ready: getBlock(Math.floor(target.x), target.y, Math.floor(target.z)).name === 'minecraft:air' }), snapshot: () => ({ phase: 'completed' }) },
    requireIdle: () => {},
    startMotion: (type, target) => { walks.push({ ...target }); Object.assign(feet, { x: target.x, y: target.y, z: target.z }) },
    motionOrigin: null,
    operations: {
      mining: { start ([cell]) {
        g.changed.set(`${cell.x},${cell.y},${cell.z}`, 'air'); mined.push({ x: cell.x, y: cell.y, z: cell.z })
        if (cell.x === Math.floor(feet.x) && cell.z === Math.floor(feet.z) && cell.y === Math.round(feet.y) - 1) feet.y = cell.y
      } },
      interactions: { placeBlock: async ({ position, slot }) => {
        const row = bag.find(item => item.slot === slot && item.count > 0)
        row.count--; g.changed.set(`${position.x},${position.y},${position.z}`, 'dirt'); placed.push({ ...position })
      } },
      inventory: { equip: async () => ({ phase: 'completed', slot: 0 }) }
    }
  })
  const out = await trip.travelNightPit(new AbortController().signal)
  assert.equal(out.ok, true, JSON.stringify(out))
  assert.deepEqual(walks, [{ x: 2.5, y: 71, z: 0.5 }])
  assert.deepEqual(mined, [70, 69, 68].map(y => ({ x: 2, y, z: 0 })))
  assert.deepEqual(placed, [{ x: 2, y: 70, z: 0 }])
  assert.deepEqual(out.cover, { x: 2, y: 70, z: 0 })
  assert.ok(lines.some(line => /^夜の穴: 足元に掘れないため（NOT_DIGGABLE:minecraft:water）、2 マス先の \(2, 71, 0\) へ移って掘ります$/.test(line)), lines.join('\n'))
})
