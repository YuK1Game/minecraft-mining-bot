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
  // A break of six cells in the record is taken as passed (the tunnel was dug through), read or not.
  assert.deepEqual(trunkWay(dug, { x: 0, y: 73, z: 0 }, left).at(-1), { x: 0, y: 108, z: 200 })
  const shut = p => standable(p) && !(p.z >= 20 && p.z <= 25)
  assert.deepEqual(trunkWay(dug, { x: 0, y: 73, z: 0 }, left, shut).at(-1), { x: 0, y: 108, z: 200 })
})

// Live 2026-12-10 03:09 JST, the first trip with the dug way walked: the old tunnel (x 1960, z 1480-2040) has breaks
// in its record of one and two cells (a pocket's feet or head cell that stood open and was never dug) at z 1481,
// 1539-1540, 1692 …; the second tunnel (x 1976, to z 1786) has its first at z 1645. Open cells are read only 32
// blocks round the Bot, so from the corner the old tunnel counted as far as z 1538 and the second as far as z 1645:
// the Bot walked the second one to its end, 336 m short, and dug on.
test('a short break in the record far from the Bot does not end the old tunnel there', () => {
  const dug = new Set()
  const run = (x, z0, z1, skip = []) => { for (let z = z0; z <= z1; z++) if (!skip.includes(z)) { dug.add(`${x},${Y},${z}`); dug.add(`${x},${Y + 1},${z}`) } }
  // The old tunnel along x 0 to z 560, with a two-cell break 59 blocks on and a one-cell break at z 212.
  run(0, 0, 560, [59, 60, 212])
  // Only the head cell dug at one place (the feet cell stood open): no feet cell on record there either.
  dug.delete(`0,${Y},300`)
  // The second tunnel: sixteen east along z 0, then south along x 16 to z 306 without a break.
  for (let x = 1; x <= 16; x++) { dug.add(`${x},${Y},0`); dug.add(`${x},${Y + 1},0`) }
  run(16, 0, 306)
  const left = p => Math.abs(16 - p.x) + Math.abs(625 - p.z)
  // Real terrain is read near the Bot only: everything dug stands open there, and so do the break's cells.
  const standable = p => p.y === Y && (p.x === 0 || p.x === 16 || p.z === 0)
  const way = trunkWay(dug, { x: 0, y: Y, z: 0 }, left, standable)
  assert.deepEqual(way.at(-1), { x: 0, y: Y, z: 560 }, 'the far end of the old tunnel: ' + JSON.stringify(way.at(-1)))
  assert.deepEqual(way[0], { x: 0, y: Y, z: 1 })
  assert.ok(way.slice(0, 30).every((p, i) => p.z === i + 1 && p.x === 0), 'cell by cell near the Bot')

  // A break longer than six cells is not taken as passed: the way ends before it, and the second tunnel is the better one.
  const broken = new Set(dug)
  for (let z = 100; z <= 107; z++) { broken.delete(`0,${Y},${z}`); broken.delete(`0,${Y + 1},${z}`) }
  assert.deepEqual(trunkWay(broken, { x: 0, y: Y, z: 0 }, left, standable).at(-1), { x: 16, y: Y, z: 306 })

  // The same answer from every cell, whether the break is near enough to be read or not: with the break taken as
  // passed only where it was not read, the way led on from 34 blocks before it and back from 26 (live 03:22-03:27
  // JST, eight cells to and fro every three seconds).
  const alone = new Set([...dug].filter(k => k.startsWith('0,')))
  const shut = p => standable(p) && !(p.x === 0 && (p.z === 59 || p.z === 60))
  for (const z of [20, 30, 40, 50, 58]) {
    const way = trunkWay(alone, { x: 0, y: Y, z }, left, shut)
    assert.deepEqual(way.at(-1), { x: 0, y: Y, z: 560 }, `from z ${z}`)
    assert.ok(way[0].z > z, `from z ${z} the first step leads on: ` + JSON.stringify(way[0]))
  }
  // Standing at the break, the next cell of the way is the one past it.
  assert.deepEqual(trunkWay(alone, { x: 0, y: Y, z: 58 }, left, shut)[0], { x: 0, y: Y, z: 61 })
})

// Live 2026-12-10 03:19-03:21 JST: back in the nether with the one pickaxe it had come out for, the Bot was shot at
// by a ghast on its stairs by the gate ((1934, 73, 1459) up to Y114), set two blocks down against it, was knocked
// off, and from (1934, 74-77, 1461-1466) dug new stairs beside the old ones: the search leads to the fortress from
// wherever the Bot stands.
function stairScene ({ feet, shut = [], pocket = [], refuse = () => false, stepMs = 500 } = {}) {
  const open = new Set(), dug = []
  // Stairs up along z from (0, 73, 0) to Y114, three high, then a level tunnel on to z 300: all on record.
  for (let i = 0; i <= 300; i++) for (const up of [0, 1, 2]) { const k = `0,${Math.min(73 + i, Y) + up},${i}`; open.add(k); dug.push(k) }
  for (const k of pocket) open.add(k)
  const filled = new Set(shut)
  const cobble = { known: true, name: 'minecraft:cobblestone', boundingBox: 'block', extra: [] }
  const getBlock = (x, y, z) => filled.has(`${x},${y},${z}`) ? cobble : open.has(`${x},${y},${z}`) ? air : rock
  let at = { ...feet }
  const mined = [], walks = [], said = [], reasons = []
  const ctx = { getBlock, log: line => said.push(line), hands: { why: () => 'ACTION_BUSY: another operation holds the input', canMine: () => true, pick: async () => true, mine: async p => { mined.push({ ...p }); filled.delete(`${p.x},${p.y},${p.z}`); open.add(`${p.x},${p.y},${p.z}`); return true } } }
  const nether = { fortress: { x: 0, y: 69, z: 700 }, fortressTunnel: { v: 4, goal: { x: 0, z: 700 }, dug } }
  let clock = 1e9
  const step = async () => {
    clock += stepMs
    const out = await tunnelStep(ctx, nether, at, { x: 0, z: 700 }, { pending, recordStep: () => {}, now: () => clock, walk: async p => { if (refuse(p, at)) return false; walks.push({ ...p }); at = { ...p }; return true } })
    reasons.push(out?.reason)
    return out
  }
  const onStairs = p => p.x === 0 && p.y === Math.min(73 + p.z, Y)
  return { step, nether, mined, walks, said, reasons, at: () => at, onStairs }
}

test('a block set down on the dug stairs is gone through, and the stairs are walked on: no new stairs beside them', async () => {
  // Two cobblestone blocks in the stair cell three steps up from the Bot.
  const s = stairScene({ feet: { x: 0, y: 78, z: 5 }, shut: ['0,81,8', '0,82,8'] })
  for (let i = 0; i < 14; i++) await s.step()
  assert.ok(s.at().z >= 40 && s.onStairs(s.at()), 'on the stairs, well past the block: ' + JSON.stringify(s.at()))
  assert.ok(s.mined.length <= 3, 'only the blocks in the way are taken: ' + JSON.stringify(s.mined))
  assert.ok(s.mined.every(p => p.x === 0 && p.z === 8), JSON.stringify(s.mined))
})

test('knocked off its stairs into a pocket beside them, the Bot digs back onto them', async () => {
  // A pocket two cells east of the stair at z 8 (feet Y80, one under the stair's Y81), a cell of rock between.
  const s = stairScene({ feet: { x: 2, y: 80, z: 8 }, pocket: ['2,80,8', '2,81,8'] })
  for (let i = 0; i < 4; i++) await s.step()
  assert.ok(s.reasons.some(r => /掘ってある地下通路（0, \d+, \d+）へつなぐ道を進みます/.test(r)), s.reasons.join(' / '))
  assert.ok(s.onStairs(s.at()), 'back on the stairs: ' + JSON.stringify(s.at()))
  assert.ok(s.mined.length <= 4 && s.mined.every(p => p.x === 1), 'the rock between, nothing more: ' + JSON.stringify(s.mined))
  for (let i = 0; i < 10; i++) await s.step()
  assert.ok(s.at().z >= 60 && s.onStairs(s.at()), JSON.stringify(s.at()))
  assert.ok(s.mined.length <= 4)
})

test('a walk along the dug way refused for a few seconds is asked again, and nothing is dug beside the stairs', async () => {
  // Every walk from the cell (0, 78, 5) is refused eight times in four seconds (a ghast's fire takes the input).
  let refused = 0
  const s = stairScene({ feet: { x: 0, y: 78, z: 5 }, refuse: (p, at) => at.z === 5 && refused++ < 8 })
  for (let i = 0; i < 14; i++) await s.step()
  assert.equal(s.mined.length, 0, JSON.stringify(s.mined))
  assert.ok(s.onStairs(s.at()) && s.at().z >= 30, JSON.stringify(s.at()))
  assert.deepEqual(s.said, [])
  assert.ok(s.reasons.every(r => /掘ってある地下通路を進みます/.test(r)), s.reasons.join(' / '))
})

test('refused for fifteen seconds it says why once, and the search leads back onto the dug way', async () => {
  let refused = 0
  const s = stairScene({ feet: { x: 0, y: 78, z: 5 }, stepMs: 4000, refuse: (p, at) => at.z === 5 && refused++ < 7 })
  for (let i = 0; i < 16; i++) await s.step()
  assert.equal(s.said.filter(line => /掘ってある地下通路の \(0, \d+, \d+\) へ 15 秒歩けなかったため、その先へつなぐ道を探します（足 0, 78, 5・\d+ 回・ACTION_BUSY/.test(line)).length, 1, s.said.join('\n'))
  assert.ok(s.reasons.some(r => /へつなぐ道を進みます/.test(r)), s.reasons.join(' / '))
  assert.ok(s.onStairs(s.at()) && s.at().z > 20, JSON.stringify(s.at()))
  assert.equal(s.mined.length, 0, 'the open cells are still the way: ' + JSON.stringify(s.mined))
})

// Live 2026-12-10 03:22-03:30 JST: eight cells north along the dug way, eight cells south by the search, 130 times.
test('the return follows a complete detour after backing away from new lava in a recorded tunnel', async () => {
  const goal = { x: 0, z: 180 }, at = { x: 0, y: Y, z: 0 }, dug = []
  for (let z = -7; z <= 110; z++) for (const y of [Y, Y + 1]) dug.push([0, y, z].join())
  const nether = { fortressTunnel: { goal, v: require('../src/modes/nether/fortress-tunnel').PLAN_V, dug } }
  const open = new Set(dug), walked = [], said = []
  const lava = { ...air, name: 'minecraft:lava' }
  const getBlock = (x, y, z) => z === 1 && Math.abs(x) <= 1 && y >= Y - 1 && y <= Y + 2
    ? lava : open.has([x, y, z].join()) ? air : rock
  const ctx = { getBlock, log: msg => said.push(msg), hands: { canMine: () => true, pick: async () => true,
    mine: async p => { assert.equal(getBlock(p.x, p.y, p.z), rock); open.add([p.x, p.y, p.z].join()); return true } } }
  const walk = async p => {
    assert.equal(getBlock(p.x, p.y, p.z), air)
    assert.ok(p.z !== 1 || Math.abs(p.x) > 2)
    walked.push([p.x, p.y, p.z].join())
    Object.assign(at, p)
    return true
  }
  for (let i = 0; i < 18; i++) await tunnelStep(ctx, nether, at, goal, { returning: true, pending, walk, recordStep () {} })
  assert.equal(walked[0], [0, Y, -1].join())
  assert.equal(new Set(walked).size, walked.length, walked.join(' / '))
  assert.equal(at.x, 0)
  assert.ok(at.z >= 32, JSON.stringify(at))
  assert.ok(!said.some(line => line.includes('行き先が')))
})

test('a detour well past the reversing stretch can rejoin a forward tunnel before five minutes', async () => {
  const s = scene([[0, 0, 0, 400]], { feet: { x: 0, y: Y, z: 132 } })
  await s.step()
  const plan = s.nether.fortressTunnel
  plan.trunkCame = '0,' + Y + ',100'
  plan.trunkTurn = { n: 3, at: Date.now(), said: true }
  const here = s.at().z
  await s.step()
  assert.equal(plan.trunkTurn, undefined)
  assert.ok(s.at().z > here + 3)
  assert.equal(s.mined.length, 0)
})

test('a parallel detour rejoins the received forward run instead of retracing the reversing junction', async () => {
  const s = scene([[0, 0, 0, 64], [-12, 0, 0, 0], [-12, 0, -12, 400]], { feet: { x: 0, y: Y, z: 64 } })
  const plan = s.nether.fortressTunnel
  plan.v = require('../src/modes/nether/fortress-tunnel').PLAN_V
  plan.goal = { x: 16, z: 600 }
  plan.trunkTurn = { n: 3, at: Date.now(), said: true }
  plan.trunkCame = '0,' + Y + ',40'
  for (let i = 0; i < 20; i++) await s.step()
  assert.equal(s.at().x, -12)
  assert.ok(s.at().z > 95, JSON.stringify(s.walks))
  assert.ok(s.walks.every(p => p.z >= 64))
  assert.ok(s.mined.length <= 24)
  assert.equal(plan.trunkTurn, undefined)
})

test('a dug way that leads to and fro is left after three turns, and the tunnel is dug on from there', async () => {
  // Whatever the cause, the walk here always ends eight cells back the way it came.
  const s = scene([[0, 0, 0, 400]], { feet: { x: 0, y: Y, z: 100 } })
  let at = { x: 0, y: Y, z: 100 }, flip = false, clock = 1e9
  const said = [], reasons = [], mined = []
  const getBlock = (x, y, z) => x === 0 && (y === Y || y === Y + 1) && z >= 0 && z <= 400 || mined.includes(`${x},${y},${z}`) ? air : rock
  const ctx = { getBlock, log: line => said.push(line), hands: { canMine: () => true, pick: async () => true, mine: async p => { mined.push(`${p.x},${p.y},${p.z}`); return true } } }
  const step = async () => {
    clock += 3000
    const out = await tunnelStep(ctx, s.nether, at, { x: 16, z: 600 }, { pending, now: () => clock, recordStep: () => {}, walk: async () => {
      at = flip ? { x: 0, y: Y, z: 100 } : { x: 0, y: Y, z: 108 }
      flip = !flip
      return true
    } })
    reasons.push(out?.reason)
  }
  for (let i = 0; i < 12; i++) await step()
  assert.equal(said.filter(line => /掘ってある地下通路の行き先が 3 回入れ替わったため、5 分はここ（0, 114, \d+）から先を掘って進みます/.test(line)).length, 1, said.join('\n') + reasons.join(' / '))
  // From then on the search leads (toward the fortress, here along the same open cells): the dug way's own answer is
  // not asked, so nothing counts as a turn any more.
  const plan = s.nether.fortressTunnel
  assert.equal(plan.trunkTurn.n, 3)
  const counted = plan.trunkTurn.at
  for (let i = 0; i < 6; i++) await step()
  assert.equal(plan.trunkTurn.at, counted, 'no dug-way walk while it rests')
  // Five minutes on the dug way is read again.
  clock += 5 * 60000
  await step()
  assert.ok((plan.trunkTurn?.n ?? 0) < 3, 'counted anew: ' + JSON.stringify(plan.trunkTurn))
})
