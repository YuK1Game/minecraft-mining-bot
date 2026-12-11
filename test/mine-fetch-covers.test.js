'use strict'

// A mine room that alone holds what is missing is walked to before a nearer room that does not.
// Live 2026-12-11 12:07:39-12:11:05 JST: for 7 diamonds the old mine (15358, 11501) with 1 was tried first, its entrance
// was refused after three minutes (MINE_ENTRY_UNREACHABLE), and the room with 7 at (15337, 11466) came after.
const test = require('node:test')
const assert = require('node:assert/strict')
const { storedTargets } = require('../src/modes/mining/mine-fetch')

function site (id, x, z, chest, count) {
  return {
    shaft: {}, storage: { pairs: { [id + 'p']: true } },
    plan: { id, shaft: { approach: { x, y: 70, z } }, storage: [{ layer: 'upper', pairs: [{ id: id + 'p', positions: [chest] }] }] },
    stored: count
  }
}

test('the room that covers the missing count comes before a nearer one that does not', () => {
  const near = site('near', 15358, 11501, { x: 15358, y: 16, z: 11503 }, 1)
  const far = site('far', 15337, 11466, { x: 15337, y: -15, z: 11468 }, 7)
  const slot = count => [{ name: 'minecraft:diamond', count }]
  const ctx = {
    memory: { early: { mine: { sites: [near, far] } } },
    shared: { playerChestMemory: { seen: new Map([['15358,16,11503', slot(1)], ['15337,-15,11468', slot(7)]]) } },
    getFeet: () => ({ x: 15343.5, y: 79, z: 11507.5 }),
    runtime: { raw: () => ({ dimension: 'overworld' }) }
  }
  assert.equal(storedTargets(ctx, 'diamond')[0].mine.plan.id, 'near', 'with no count asked, the nearer room first as before')
  assert.equal(storedTargets(ctx, 'diamond', 7)[0].mine.plan.id, 'far')
  assert.equal(storedTargets(ctx, 'diamond', 1)[0].mine.plan.id, 'near', 'both cover one: the nearer')
})
