'use strict'

// To the blazes' spawner across a cavern from the tunnel's mouth (src/modes/nether/place-approach.js,
// dragon-nether-route.js `survey`). Live 2026-12-10 03:43-03:50 JST: the tunnel's mouth at (1976, 69, 2094), no floor
// ahead, the spawner read at (1995, 67, 2117); the walk went three cells back into the tunnel 「ブレイズのスポナーへ
// 近づきます」 and the tunnel three cells forward, every three seconds.
const test = require('node:test')
const assert = require('node:assert/strict')
const { approach, HOP_M, AT_M, FAILS, REST_MS, RESTS, LEAVE_MS } = require('../src/modes/nether/place-approach')
const { survey } = require('../src/modes/dragon-nether-route')

const rock = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
const spawner = { x: 1995, y: 67, z: 2117 }

function bot ({ feet = { x: 1976.5, y: 69, z: 2094.5 }, hop = null } = {}) {
  let at = { ...feet }
  const lines = [], asked = []
  const ctx = { shared: {}, hands: { walk: async () => true }, getFeet: () => at, log: line => lines.push(line) }
  // The route walk: asked for a place and what counts as there; `hop` says where it leaves the Bot.
  const build = () => async (place, options) => { asked.push({ place, options }); const next = hop?.(at, options); if (next) at = next; return next ? { ok: true } : { ok: false, code: 'NO_BUILD_ROUTE' } }
  return { ctx, lines, asked, build, at: () => at, cell: () => ({ x: Math.floor(at.x), y: Math.floor(at.y), z: Math.floor(at.z) }), move: p => { at = p } }
}

test('a hop is asked for eight blocks nearer, or the place itself, and counted by where the Bot stands after it', async () => {
  const b = bot({ hop: at => ({ x: at.x + 5, y: 69, z: at.z + 6 }) })
  assert.equal(await approach(b.ctx, b.cell(), spawner, { build: b.build }), true)
  const { place, options } = b.asked[0]
  assert.deepEqual(place, spawner)
  const from = Math.hypot(1976 - 1995, 69 - 67, 2094 - 2117)
  assert.equal(options.done({ x: 1982, y: 69, z: 2100 }), Math.hypot(1982 - 1995, 2, 2100 - 2117) <= from - HOP_M)
  assert.equal(options.done({ x: 1977, y: 69, z: 2095 }), false, 'a step is no hop')
  assert.equal(options.done({ x: 1993, y: 67, z: 2116 }), true, 'beside the spawner')
  assert.ok(AT_M <= 5)
  assert.equal(options.aborted(), false)
})

test('hops that bring the Bot no nearer rest a minute after three; three rests and the place is left for five minutes', async () => {
  const b = bot()
  let now = 1e9
  const ask = () => approach(b.ctx, b.cell(), spawner, { name: 'ブレイズのスポナー', build: b.build, now })
  for (let i = 0; i < FAILS; i++) assert.equal(await ask(), false)
  assert.equal(b.lines.length, 1)
  assert.match(b.lines[0], /ブレイズのスポナー（1995, 67, 2117）へ近づく掘る・積む・足場を置く道が 3 回続けて進まなかったため、60 秒後に計画し直します（足 1976, 69, 2094・あと 30m・NO_BUILD_ROUTE）/)
  // Resting: nothing is planned.
  const planned = b.asked.length
  assert.equal(await ask(), false)
  assert.equal(b.asked.length, planned)
  for (let rest = 1; rest < RESTS; rest++) {
    now += REST_MS + 1
    for (let i = 0; i < FAILS; i++) await ask()
  }
  assert.match(b.lines.at(-1), /へ掘る・積む・足場を置く道でも近づけないため、5 分はまわりを歩いて別の道を探します/)
  assert.equal(await ask(), null, 'left to the older rules')
  now += LEAVE_MS + 1
  assert.equal(await ask(), false, 'asked again')
  // Another place starts its own count.
  assert.equal(await approach(b.ctx, b.cell(), { x: 1976, y: 69, z: 2105 }, { build: b.build, now }), false)
  assert.equal(b.ctx.shared.netherApproach.fails, 1)
})

test('at the tunnel\'s mouth no walk goes back into the tunnel: the planned route is asked for', async () => {
  // Rock north of z 2094 with the tunnel in it (x 1976, feet Y69), nothing but air south of it.
  const open = (x, y, z) => z > 2094 || x === 1976 && (y === 69 || y === 70) && z >= 2060
  const getBlock = (x, y, z) => open(x, y, z) ? air : rock
  const b = bot({ hop: at => ({ x: at.x + 5, y: 69, z: at.z + 6 }) })
  const walks = []
  Object.assign(b.ctx, { getBlock, where: () => ({ x: b.at().x, y: b.at().y + 1.62, z: b.at().z }), createBuildWalk: b.build,
    runtime: { host: () => ({ world: { revision: () => walks.length }, meta: { startGame: { seed: null } } }) },
    hands: { canMine: () => true, pick: async () => true, mine: async () => true, walk: async p => { walks.push(p); return true } } })
  const dug = []
  for (let z = 2060; z <= 2094; z++) dug.push(`1976,69,${z}`, `1976,70,${z}`)
  const nether = { gate: { x: 1932, y: 73, z: 1456 }, route: [], fortress: { x: 1976, y: 69, z: 2100 }, blazeSpawner: { ...spawner }, fortressTunnel: { v: 4, goal: { x: 1976, z: 2100 }, done: true, dug } }
  // The spawner's own cell answers the look.
  const withSpawner = (x, y, z) => x === spawner.x && y === spawner.y && z === spawner.z ? { known: true, name: 'minecraft:mob_spawner', boundingBox: 'block', extra: [] } : getBlock(x, y, z)
  b.ctx.getBlock = withSpawner
  const out = await survey(b.ctx, nether)
  assert.equal(out.reason, '歩ける道がないため、掘る・積む・足場を置く道でブレイズのスポナーへ近づきます')
  assert.deepEqual(walks, [], 'no walk back into the tunnel')
  assert.equal(b.asked.length, 1)
  assert.deepEqual(b.asked[0].place, spawner)
})

test('with no way round the Bot the next try looks wider, and the one after a hop looks near again', async () => {
  const b = bot({ hop: (at, options) => options.limits.pad > 10 ? { x: at.x + 5, y: 69, z: at.z + 6 } : null })
  assert.equal(await approach(b.ctx, b.cell(), spawner, { build: b.build }), false)
  assert.equal(await approach(b.ctx, b.cell(), spawner, { build: b.build }), true)
  await approach(b.ctx, b.cell(), spawner, { build: b.build })
  const pads = b.asked.map(a => a.options.limits.pad)
  assert.ok(pads[1] >= 20, 'the way down the ledge began 20 m off')
  assert.equal(pads[2], pads[0])
})
