'use strict'
// The walk back to the gate with no crumb to join goes by the Bot's own tunnel, read as a graph (nether/tunnel-return.js).
// Live 2026-12-10 07:19:54-08:0x JST at the mouth of the tunnel to the warped forest, 356 m from the gate: the rule
// "toward the nearest dug cell" and the rule "toward the received cell nearest the gate" undid each other every 1.7 s
// for forty minutes, between (1934, 71, 1811) on the ledge and (1931, 73, 1812) in the mouth.
const test = require('node:test')
const assert = require('node:assert/strict')
const { returnAlongRoute } = require('../src/modes/dragon-nether-route')
const { tunnelBack, JOIN_M, HOLD_MS } = require('../src/modes/nether/tunnel-return')

const rock = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
const pending = reason => ({ done: false, reason })
const GATE = { x: 0, y: 73, z: 0 }

// The live shape, with the gate at the origin: a tunnel south along x 0 to z 120, a branch east along z 120 to x 12,
// then north two cells to its mouth at (12, 73, 118). North of the mouth a ledge in the open, x 12-14, z 104-117:
// nearer the gate in a straight line than any cell of the tunnel in reach, and leading nowhere.
function scene () {
  const open = new Set(), dug = []
  const dig = (x, z) => { for (const y of [73, 74]) { open.add(`${x},${y},${z}`); dug.push(`${x},${y},${z}`) } }
  for (const z of [0, 1]) for (const y of [73, 74]) open.add(`0,${y},${z}`)
  for (let z = 2; z <= 120; z++) dig(0, z)
  for (let x = 1; x <= 12; x++) dig(x, 120)
  dig(12, 119); dig(12, 118)
  for (let x = 12; x <= 14; x++) for (let z = 104; z <= 117; z++) for (let y = 73; y <= 76; y++) open.add(`${x},${y},${z}`)
  return { open, dug, getBlock: (x, y, z) => open.has(`${x},${y},${z}`) ? air : rock }
}

function botAt (start, { picks = true } = {}) {
  const w = scene()
  let feet = { x: start.x + 0.5, y: start.y, z: start.z + 0.5 }
  const visits = new Map(), said = []
  const stand = p => w.getBlock(p.x, p.y, p.z) === air && w.getBlock(p.x, p.y + 1, p.z) === air && w.getBlock(p.x, p.y - 1, p.z) === rock
  const ctx = {
    shared: {}, log: line => said.push(line), cancelled: () => false,
    getFeet: () => feet, where: () => ({ x: feet.x, y: feet.y + 1.62, z: feet.z }), getBlock: w.getBlock,
    hands: {
      walk: async to => {
        const p = { x: Math.floor(to.x), y: Math.floor(to.y + 0.001), z: Math.floor(to.z) }
        if (!stand(p)) return false
        feet = { x: p.x + 0.5, y: p.y, z: p.z + 0.5 }
        const k = `${p.x},${p.y},${p.z}`
        visits.set(k, (visits.get(k) ?? 0) + 1)
        return true
      },
      why: () => 'No safe route found', canMine: () => picks, pick: async () => picks, mine: async p => { if (!picks) return false; w.open.add(`${p.x},${p.y},${p.z}`); return true }
    },
    runtime: {
      raw: () => ({ health: 20, dimension: 'nether' }), host: () => ({ world: { revision: () => null } }),
      inventory: () => ({ known: true, items: picks ? [{ slot: 0, name: 'minecraft:stone_pickaxe', count: 1, durabilityRemaining: 100, maxDurability: 131 }] : [] })
    }
  }
  const nether = { gate: GATE, route: [], fortressTunnel: { v: 4, goal: { x: 12, z: 110 }, done: true, dug: w.dug } }
  return { ctx, nether, w, said, visits, feet: () => feet }
}

async function walkHome (bot, steps = 80) {
  for (let i = 0; i < steps; i++) {
    const out = await returnAlongRoute(bot.ctx, bot.nether)
    if (out === null) return i
  }
  return null
}

for (const [name, start] of [['the mouth of its tunnel', { x: 12, y: 73, z: 118 }], ['the ledge outside the mouth', { x: 12, y: 73, z: 112 }]]) {
  test(`from ${name} the walk back goes along the dug tunnel to the gate, and no cell is walked to twice`, async () => {
    const bot = botAt(start)
    const steps = await walkHome(bot)
    const at = bot.feet()
    assert.notEqual(steps, null, `still ${Math.round(Math.hypot(at.x, at.z))} m from the gate at ${JSON.stringify(at)}\n${bot.said.join('\n')}`)
    assert.ok(Math.hypot(at.x - 0.5, at.z - 0.5) <= 6, JSON.stringify(at))
    assert.ok([...bot.visits.values()].every(n => n === 1), 'a cell walked to twice: ' + JSON.stringify([...bot.visits].filter(([, n]) => n > 1)))
    // The ledge's end nearest the gate is not where the walk back goes.
    assert.equal(bot.visits.has('12,73,104'), false)
    assert.match(bot.said.join('\n'), /自分で掘った地下通路をゲートまで戻ります/)
    // By the gate the state of this walk back is let go.
    assert.equal(bot.nether.tunnelBack, undefined)
  })
}

test('farther than the tunnel\'s own search reaches, the place to join is fixed and approached by the route that digs and stacks; one that is not reached holds the tunnel for five minutes', async () => {
  const bot = botAt({ x: 14, y: 73, z: 104 })
  const at = { x: 14, y: 73, z: 104 }
  const asked = []
  let moves = true
  const build = () => async (place, { done }) => {
    asked.push(`${place.x},${place.y},${place.z}`)
    if (!moves) return { ok: false, code: 'NO_BUILD_ROUTE' }
    return { ok: true }
  }
  // The nearest dug cell lies through the rock to the west, 14 blocks off: more than JOIN_M.
  const first = await tunnelBack(bot.ctx, bot.nether, at, { pending, walk: async () => true, now: 1000, build })
  assert.match(first.reason, /掘る・積む道で近づきます/)
  const join = bot.nether.tunnelBack.join
  assert.ok(Math.hypot(join.x - at.x, join.y - at.y, join.z - at.z) > JOIN_M)
  // Asked again from a cell beside it, the place is the same one (the nearest cell changes with every step).
  moves = false
  let out = first
  for (let i = 0; i < 12 && out; i++) out = await tunnelBack(bot.ctx, bot.nether, { x: 13, y: 73, z: 105 + (i % 2) }, { pending, walk: async () => true, now: 2000 + i * 70000, build })
  assert.ok(asked.length >= 2 && asked.every(text => text === asked[0]), asked.join(' '))
  // Three rests of the approach and the tunnel is held: the open ground is the way.
  assert.equal(out, null, bot.said.join('\n'))
  const held = bot.nether.tunnelBack.heldUntil
  assert.ok(held > 2000, bot.said.join('\n'))
  assert.match(bot.said.join('\n'), /地上の道で戻ります/)
  assert.equal(await tunnelBack(bot.ctx, bot.nether, at, { pending, walk: async () => true, now: held - 1, build }), null)
  assert.ok(HOLD_MS >= 60000)
})

test('a cell of the way back that needs a pickaxe the Bot has not got does not send the walk back for pickaxes: the tunnel is held', async () => {
  const bot = botAt({ x: 12, y: 73, z: 118 }, { picks: false })
  // The branch has fallen in at (6, 73..74, 120).
  bot.w.open.delete('6,73,120'); bot.w.open.delete('6,74,120')
  let out = null, feet = { x: 12, y: 73, z: 118 }
  for (let i = 0; i < 60; i++) {
    out = await tunnelBack(bot.ctx, bot.nether, feet, { pending, walk: async p => { feet = { ...p }; return true }, now: 1000 + i * 1000 })
    if (out === null) break
  }
  assert.equal(out, null, JSON.stringify(feet) + '\n' + bot.said.join('\n'))
  assert.equal(bot.nether.returning, undefined)
  assert.ok(bot.nether.tunnelBack.heldUntil > 1000)
  assert.match(bot.said.join('\n'), /ツルハシがありません/)
})

test('by the gate, out of the tunnel, the walk back is the open ground\'s; with no tunnel on record it is never the tunnel\'s', async () => {
  const bot = botAt({ x: 0, y: 73, z: 2 })
  // Two cells from the gate on its own dug cell: the tunnel has done its part at once.
  const out = await tunnelBack(bot.ctx, bot.nether, { x: 0, y: 73, z: 2 }, { pending, walk: async () => true, now: 1000 })
  assert.equal(out, null)
  assert.equal(bot.nether.fortressTunnel.done, true)
  assert.deepEqual(bot.nether.fortressTunnel.goal, { x: 0, z: 0 })
  assert.equal(bot.nether.fortressTunnel.dug.length, bot.w.dug.length, 'the dug record is kept for the next trip')
  const none = { gate: GATE, route: [] }
  assert.equal(await tunnelBack(bot.ctx, none, { x: 12, y: 73, z: 118 }, { pending, walk: async () => true, now: 1000 }), null)
})

// The live record at the forest's mouth (read 2026-12-10 08:04 JST): stairs dug downward turn back under themselves at
// (1944, 90-92, 1811), so the record from the mouth is 22 cells that lead nowhere, and the 389 cells to the gate begin
// one step above it with no floor between.
test('past a break in the record the far side is the place to join, when the record leads on from it; a piece that leads nowhere is not', async () => {
  const { beyondBreak } = require('../src/modes/nether/tunnel-return')
  const { feetCells } = require('../src/modes/nether/tunnel-trunk')
  const { leftTo } = require('../src/modes/nether/fortress-tunnel')
  const list = []
  const dig = (x, y, z) => { list.push(`${x},${y},${z}`, `${x},${y + 1},${z}`) }
  for (let x = 0; x <= 2; x++) dig(x, 70, 100) // the piece the Bot stands in
  for (let x = -6; x <= -4; x++) dig(x, 70, 100) // a piece beside it that leads nowhere
  for (let z = 98; z >= 4; z--) dig(2, 73, z) // the way on, three blocks up
  const dug = new Set(list), cells = [...feetCells(dug).values()]
  const gate = { x: 2, y: 73, z: 0 }
  const left = leftTo({}, { x: gate.x, z: gate.z, level: gate.y })
  assert.deepEqual(beyondBreak(dug, cells, { x: 0, y: 70, z: 100 }, left), { x: 2, y: 73, z: 98, lead: 4 })
  // On the way itself there is nothing to join.
  assert.equal(beyondBreak(dug, cells, { x: 2, y: 73, z: 90 }, left), null)
  // At its end by the gate the pieces behind are not a way on.
  assert.equal(beyondBreak(dug, cells, { x: 2, y: 73, z: 4 }, left), null)

  // The walk back: the far side is approached by the route that digs and stacks, the same cell on every step; on
  // it, the tunnel's own walk goes on.
  const asked = [], walked = []
  const build = () => async (place, { done }) => { asked.push(`${place.x},${place.y},${place.z}`); return { ok: true } }
  const open = new Set(list)
  const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
  const rock = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
  let feet = { x: 0.5, y: 70, z: 100.5 }
  const ctx = { shared: {}, log: () => {}, getFeet: () => feet, getBlock: (x, y, z) => open.has(`${x},${y},${z}`) ? air : rock, hands: { walk: async () => true, canMine: () => true, pick: async () => true, mine: async () => true },
    runtime: { inventory: () => ({ known: true, items: [{ slot: 0, name: 'minecraft:stone_pickaxe', count: 1, durabilityRemaining: 100, maxDurability: 131 }] }) } }
  const nether = { gate, route: [], fortressTunnel: { v: 4, goal: { x: 0, z: 110 }, done: true, dug: list } }
  const pendingOf = reason => ({ done: false, reason })
  const first = await tunnelBack(ctx, nether, { x: 0, y: 70, z: 100 }, { pending: pendingOf, walk: async p => { walked.push(p); return true }, now: 1000, build })
  assert.match(first.reason, /（2, 73, 98）へ掘る・積む道で近づきます/)
  feet = { x: 1.5, y: 71, z: 100.5 }
  await tunnelBack(ctx, nether, { x: 1, y: 71, z: 100 }, { pending: pendingOf, walk: async p => { walked.push(p); return true }, now: 2000, build })
  assert.deepEqual(asked, ['2,73,98', '2,73,98'])
  assert.equal(walked.length, 0)
  const on = await tunnelBack(ctx, nether, { x: 2, y: 73, z: 98 }, { pending: pendingOf, walk: async p => { walked.push(p); return true }, now: 3000, build })
  assert.match(on.reason, /掘ってある地下通路を進みます（ゲートまで約 98m/)
  assert.equal(walked.length, 1)
  assert.equal(nether.tunnelBack.join, undefined)
})
