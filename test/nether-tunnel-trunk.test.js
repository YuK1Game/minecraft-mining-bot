'use strict'

// The cells dug on earlier trips are walked before any new cell is opened (src/modes/nether/tunnel-trunk.js).
// Live 2026-12-10 00:58:29 JST: with the goal moved sixteen blocks east (the bricks seen, in place of the seed's
// place) the Bot, back from a death, dug a second tunnel beside the 560 m of the first.
const test = require('node:test')
const assert = require('node:assert/strict')
const { tunnelStep, TUNNEL_Y } = require('../src/modes/nether/fortress-tunnel')
const { trunkWay } = require('../src/modes/nether/tunnel-trunk')

const rock = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
const Y = TUNNEL_Y
const pending = reason => ({ done: false, reason })

// Rock with tunnels in it. `runs`: [[x0, z0, x1, z1], …] at feet Y114, two high, all on record as dug.
function scene (runs, { feet, unknown = null } = {}) {
  const open = new Set(), dug = []
  for (const [x0, z0, x1, z1] of runs) {
    for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) for (let z = Math.min(z0, z1); z <= Math.max(z0, z1); z++) for (const y of [Y, Y + 1]) {
      const k = `${x},${y},${z}`
      if (!open.has(k)) { open.add(k); dug.push(k) }
    }
  }
  const getBlock = (x, y, z) => unknown?.(x, y, z) ? { known: false } : open.has(`${x},${y},${z}`) ? air : rock
  let at = { ...feet }
  const mined = [], walks = [], said = []
  const ctx = { getBlock, log: line => said.push(line), hands: { canMine: () => true, pick: async () => true, mine: async p => { mined.push(p); open.add(`${p.x},${p.y},${p.z}`); return true } } }
  const nether = { fortress: { x: 16, y: 69, z: 600 }, fortressTunnel: { v: 4, goal: { x: 0, z: 600 }, dug } }
  const step = async () => {
    const out = await tunnelStep(ctx, nether, at, { x: 16, z: 600 }, { pending, walk: async p => { walks.push({ ...p }); at = { ...p }; return true }, recordStep: () => {} })
    return out
  }
  return { step, nether, mined, walks, said, at: () => at }
}

test('at the corner of its old tunnel, with the goal moved to the side, the Bot walks the old tunnel and opens nothing', async () => {
  // The old tunnel: east along z 0 to its corner at x 0, then 400 blocks south.
  const s = scene([[-20, 0, 0, 0], [0, 0, 0, 400]], { feet: { x: -6, y: Y, z: 0 } })
  for (let i = 0; i < 6; i++) {
    const out = await s.step()
    assert.match(out.reason, /掘ってある地下通路を進みます/, out.reason)
  }
  assert.equal(s.mined.length, 0, 'no cell opened: ' + JSON.stringify(s.mined.slice(0, 3)))
  assert.ok(s.at().x === 0 && s.at().z >= 30, 'round the corner and south along the old tunnel: ' + JSON.stringify(s.at()))
  assert.ok(s.walks.every(p => p.x <= 0), 'never east of the old tunnel')
  // The goal is the bricks': the plan began again for it and kept the cells dug.
  assert.deepEqual(s.nether.fortressTunnel.goal, { x: 16, z: 600 })
})

test('a chunk of the old tunnel not received yet is waited for, not dug round', async () => {
  const s = scene([[0, 0, 0, 400]], { feet: { x: 0, y: Y, z: 5 }, unknown: (x, y, z) => z >= 8 })
  const first = await s.step()
  assert.match(first.reason, /掘ってある地下通路を進みます/)
  assert.equal(s.at().z, 6, 'as far as the terrain is received (the cell at z 7 has an unreceived neighbour)')
  const wait = await s.step()
  assert.equal(wait.reason, '地下通路の先の地形を受信しています')
  assert.equal(s.mined.length, 0)
})

test('from the head of a short second tunnel the Bot goes back to the long one; where the walk back costs more than digging on, it digs on', async () => {
  // The old tunnel south along x 0 to z 400; a second one: east along z 0 to x 16, then south.
  const short = scene([[0, 0, 0, 400], [0, 0, 16, 0], [16, 0, 16, 30]], { feet: { x: 16, y: Y, z: 30 } })
  const back = await short.step()
  assert.match(back.reason, /掘ってある地下通路を進みます/)
  assert.ok(short.at().z < 30, 'north, back toward the old tunnel: ' + JSON.stringify(short.at()))
  assert.equal(short.mined.length, 0)
  for (let i = 0; i < 20; i++) await short.step()
  assert.ok(short.at().x === 0 && short.at().z > 60, 'on the old tunnel and south along it: ' + JSON.stringify(short.at()))
  assert.equal(short.mined.length, 0)

  // The second tunnel has come 300 blocks: the old one's end is 84 nearer, behind a walk of 716. Digging on is quicker.
  const long = scene([[0, 0, 0, 400], [0, 0, 16, 0], [16, 0, 16, 300]], { feet: { x: 16, y: Y, z: 300 } })
  const on = await long.step()
  assert.match(on.reason, /掘ります/, on.reason)
  assert.ok(long.mined.length >= 1 && long.mined.every(p => p.z >= 301), JSON.stringify(long.mined))
})

test('the way over the dug cells: none from the best cell itself, none for a gain under sixteen', () => {
  const dug = new Set()
  for (let z = 0; z <= 40; z++) dug.add(`0,${Y},${z}`).add(`0,${Y + 1},${z}`)
  const left = p => Math.abs(100 - p.z) + Math.abs(p.x)
  assert.equal(trunkWay(dug, { x: 0, y: Y, z: 0 }, left).length, 40)
  assert.deepEqual(trunkWay(dug, { x: 0, y: Y, z: 0 }, left).at(-1), { x: 0, y: Y, z: 40 })
  assert.equal(trunkWay(dug, { x: 0, y: Y, z: 40 }, left).length, 0)
  assert.equal(trunkWay(dug, { x: 0, y: Y, z: 30 }, left).length, 0, 'ten cells: the search\'s own business')
  // A stair: feet cells one down and one on, three cells open over each.
  const stair = new Set()
  for (let i = 0; i <= 30; i++) for (const up of [0, 1, 2]) stair.add(`0,${Y - i + up},${i}`)
  const down = trunkWay(stair, { x: 0, y: Y, z: 0 }, p => Math.abs(60 - p.z) + Math.abs(p.y - (Y - 60)))
  assert.deepEqual(down.at(-1), { x: 0, y: Y - 30, z: 30 })
})

// By the gate the record holds an older tunnel's stairs down too (a dead end over a cavern), and the stairs up cross
// a cave that was never dug: the way leads up and across, not down.
test('the stairs up are taken across a cave that was never dug, and an older tunnel\'s stairs down are not', () => {
  const dug = new Set(), open = new Set()
  const cut = (x, y, z, record = true) => { for (const up of [0, 1, 2]) { open.add(`${x},${y + up},${z}`); if (record) dug.add(`${x},${y + up},${z}`) } }
  // Stairs up from (0,73,0) to Y114 along z, a cave of six cells at Y93 that was open before, then a tunnel south.
  for (let i = 0; i <= 41; i++) {
    const cave = i >= 20 && i <= 25
    cut(0, 73 + i - (i > 25 ? 6 : cave ? i - 20 : 0), i, !cave)
  }
  for (let z = 42; z <= 200; z++) cut(0, 108, z)
  // The older tunnel: stairs down from the same mouth to Y40, then 60 blocks south at Y40.
  for (let i = 1; i <= 33; i++) cut(1, 73 - i, i)
  for (let z = 34; z <= 94; z++) cut(1, 40, z)
  const goal = { x: 0, z: 700 }
  const left = p => Math.abs(goal.x - p.x) + Math.abs(goal.z - p.z) + Math.abs(114 - p.y) + (114 - 69)
  const standable = p => open.has(`${p.x},${p.y},${p.z}`) && open.has(`${p.x},${p.y + 1},${p.z}`) && !open.has(`${p.x},${p.y - 1},${p.z}`)
  const way = trunkWay(dug, { x: 0, y: 73, z: 0 }, left, standable)
  assert.ok(way.length > 150, `the way leads on (${way.length} cells)`)
  assert.deepEqual(way.at(-1), { x: 0, y: 108, z: 200 })
  assert.ok(way.every(p => p.x === 0), 'never into the older tunnel')
  // Without the open cells read, the way ends at the cave's edge: the search crosses it.
  const short = trunkWay(dug, { x: 0, y: 73, z: 0 }, left)
  assert.deepEqual(short.at(-1), { x: 0, y: 92, z: 19 })
})
