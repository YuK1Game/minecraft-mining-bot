'use strict'
// To the level the endermen stand on (src/modes/nether/hunt-level.js). Live 2026-12-10 10:01-10:05 JST the Bot stood
// in its hole on a ledge at (1929, 73, 1812), the endermen walked 9 and 21 blocks below, four looks brought none up.
const test = require('node:test')
const assert = require('node:assert/strict')
const { step, best, NEAR_SEEN, GAP, WAIT_MS, SEEN_MS, NOTE_MS, MIN_SEEN, ROOF_Y, MOVES, REST_MS } = require('../src/modes/nether/hunt-level')

const pending = reason => ({ done: false, reason })
const enderman = (x, y, z) => ({ runtimeId: '7', entityType: 'minecraft:enderman', alive: true, dimension: 'nether', kind: 'mob', position: { x, y, z } })

// `hops`: what the route walk does on each call (a cell to move to, or false for a hop that goes nowhere).
function scene ({ feet = { x: 1929.5, y: 73, z: 1812.5 }, actors = [], hops = [] } = {}) {
  let at = { ...feet }
  const said = [], asked = []
  const ctx = {
    shared: {}, log: line => said.push(line), getFeet: () => at, hands: { walk: async () => true },
    runtime: { host: () => ({ entities: { snapshot: () => actors } }) }
  }
  const build = () => async (place, { done }) => {
    asked.push(place)
    const next = hops.shift()
    if (!next) return { ok: false, code: 'NO_BUILD_ROUTE' }
    at = { x: next.x + 0.5, y: next.y, z: next.z + 0.5 }
    return { ok: true }
  }
  const n = { pearlPost: { ready: true, cells: [{ x: 1929, y: 73, z: 1812 }] } }, hunt = {}
  const cellNow = () => ({ x: Math.floor(at.x), y: Math.floor(at.y), z: Math.floor(at.z) })
  const run = now => step(ctx, n, cellNow(), hunt, { pending, now, build })
  return { ctx, n, hunt, run, said, asked, actors, cellNow }
}

// The wait, with a sighting noted every NOTE_MS as the hunt's steps do.
async function wait (s, from, ms) {
  let out = null
  for (let t = from; t < from + ms && !out; t += NOTE_MS) out = await s.run(t)
  return out
}

test('without a usable post the hunt can move to a received dry group instead of following a single closer mob', async () => {
  const group = [0, 1, 2, 3].map(i => ({ ...enderman(1955.5 + i, 79, 1812.5), runtimeId: String(40 + i) }))
  const s = scene({ actors: [enderman(1934.5, 72, 1812.5), ...group], hops: [{ x: 1933, y: 74, z: 1812 }] })
  s.ctx.shared.expeditionStarterOnly = true
  s.ctx.runtime.raw = () => ({ health: 20, dimension: 'nether' })
  s.ctx.runtime.inventory = () => ({ known: true, items: [{ name: 'minecraft:netherrack', count: 64 }] })
  delete s.n.pearlPost
  let terrain = 'unknown'
  s.ctx.getBlock = (x, y, z) => !terrain ? { known: false } : y > 78 ? { known: true, name: 'minecraft:air', boundingBox: 'empty' }
    : { known: terrain !== 'unknown', name: 'minecraft:' + terrain, boundingBox: 'block' }
  await s.run(1000)
  assert.equal(await s.run(62000), null, 'unreceived terrain')
  terrain = 'magma'
  assert.equal(await s.run(64000), null)
  terrain = 'warped_nylium'
  const target = await s.run(66000)
  assert.match(target?.reason ?? '', /4体/)
  assert.equal(s.hunt.level.to.y, 79)
  assert.ok(s.hunt.level.to.x >= 1955)
  await s.run(68000)
  assert.equal(s.asked.length, 1, 'a lone mob by the starting point does not count as reaching the group')
  assert.ok(s.hunt.level.to)
})

test('being six blocks short but sealed in a staircase does not finish a sheltered group approach', async () => {
  const s = scene({ hops: [{ x: 1935, y: 75, z: 1812 }] })
  s.ctx.shared.expeditionStarterOnly = true
  s.ctx.runtime.raw = () => ({ dimension: 'nether', health: 20 })
  s.ctx.getBlock = (x, y) => x < 1934 || y < 75
    ? { known: true, name: 'minecraft:netherrack', boundingBox: 'block' }
    : { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  s.hunt.level = { to: { x: 1935, y: 75, z: 1812 }, since: 0, group: true }
  delete s.n.pearlPost
  await s.run(1000)
  assert.equal(s.asked.length, 1)
  assert.equal(s.hunt.level.arrivedAt, undefined)
  await s.run(2000)
  assert.equal(s.hunt.level.arrivedAt, 2000)
})

test('a stationary mob that failed to approach cannot falsely finish a move to another level', async () => {
  const mob = enderman(1936.5, 71, 1812.5)
  const s = scene({ actors: [mob], hops: [{ x: 1931, y: 71, z: 1812 }] })
  s.ctx.shared.netherPearlPost = { missedDraws: [{ id: mob.runtimeId, position: { ...mob.position } }] }
  s.hunt.level = { to: { x: 1943, y: 64, z: 1812 }, since: 0, seen: [{ x: 1936, y: 71, z: 1812, id: mob.runtimeId, at: 100 }] }
  await s.run(1000)
  assert.equal(s.asked.length, 1)
  assert.ok(s.hunt.level.to)
  assert.equal(s.hunt.level.seen.length, 0)
  mob.position.x -= 3
  await s.run(2000)
  assert.equal(s.hunt.level.to, undefined)
  assert.equal(s.hunt.level.seen.length, 1)
})

test('endermen seen only nine blocks below for a minute: the Bot goes to the cell one stood on, and the hole is chosen again there', async () => {
  const s = scene({ actors: [enderman(1935.5, 64, 1815.5)], hops: [{ x: 1932, y: 68, z: 1813 }, { x: 1934, y: 64, z: 1815 }] })
  assert.equal(await wait(s, 1000, WAIT_MS), null)
  assert.equal(await s.run(1000 + WAIT_MS - 1), null)
  assert.ok(s.n.pearlPost, 'the hole serves while the wait runs')
  const go = await s.run(1000 + WAIT_MS)
  assert.match(go.reason, /エンダーマンのいる高さ（1935, 64, 1815）へ下ります/)
  assert.equal(s.n.pearlPost, undefined)
  assert.match(s.said.at(-1), /すぐ近く（16m 以内）の 9 段下をエンダーマンが歩いています.*同じ高さ（1935, 64, 1815）へ下ります（この場所で 1\/6 回目）/)
  // A hop at a time; there when within reach of the place.
  assert.match((await s.run(1000 + WAIT_MS + 3000)).reason, /下ります/)
  assert.deepEqual(s.cellNow(), { x: 1932, y: 68, z: 1813 })
  await s.run(1000 + WAIT_MS + 6000)
  const there = await s.run(1000 + WAIT_MS + 9000)
  assert.match(there.reason, /待つ場所を選びます/)
  assert.match(s.said.at(-1), /エンダーマンのいる高さに着きました（足 1934, 64, 1815）/)
  assert.equal(s.hunt.level.to, undefined)
  assert.equal(s.hunt.level.moves, 1)
  // On their level now: the hunt goes on here.
  assert.equal(await s.run(1000 + WAIT_MS + 12000), null)
  assert.equal(await s.run(1000 + 10 * WAIT_MS), null)
})

test('a look given to one that can come, or a swing made, and the place serves', async () => {
  const s = scene({ actors: [enderman(1960.5, 52, 1830.5)] })
  assert.equal(await s.run(1000), null)
  // The hole's looks draw (pearl-post.js counts them): the wait begins again each time.
  for (let t = 1000 + NOTE_MS; t <= 1000 + 6 * WAIT_MS; t += NOTE_MS) { s.hunt.draws = t; assert.equal(await s.run(t), null) }
  assert.equal(s.hunt.level.to, undefined)
  // No more looks that draw, and a swing made in the meantime: the wait begins again.
  s.hunt.swings = 1
  assert.equal(await s.run(1000 + 6 * WAIT_MS), null)
  assert.equal(await wait(s, 1000 + 6 * WAIT_MS + NOTE_MS, WAIT_MS - 2 * NOTE_MS), null)
  assert.match((await s.run(1000 + 7 * WAIT_MS)).reason, /へ下ります/)
})

test('the level seen most is the place, not the nearest of the moment; one on the roof is no place', async () => {
  // Live 10:16-10:21 JST: single wanderers above drew the Bot from Y73 to Y110 and toward Y128.
  const low = enderman(1935.5, 64, 1815.5), high = { ...enderman(1925.5, 104, 1814.5), runtimeId: '8' }, roof = { ...enderman(1929.5, ROOF_Y + 5, 1812.5), runtimeId: '9' }
  const s = scene({ actors: [low, roof] })
  assert.equal(await wait(s, 1000, WAIT_MS - NOTE_MS), null)
  // The high one is nearer and newer, and seen once.
  s.actors.push(high)
  const go = await s.run(1000 + WAIT_MS)
  assert.match(go.reason, /（1935, 64, 1815）へ下ります/)
  assert.equal(s.hunt.level.seen.some(o => o.y >= ROOF_Y), false)
  // Fewer than MIN_SEEN sightings of any level: no move.
  const few = [{ x: 0, y: 50, z: 0, at: 1 }, { x: 0, y: 90, z: 0, at: 2 }]
  assert.equal(best(few, { x: 0, y: 73, z: 0 }), null)
  assert.equal(MIN_SEEN, 3)
  // Sightings on the Bot's own level are not a place to go to.
  assert.equal(best([1, 2, 3].map(at => ({ x: 0, y: 74, z: 0, at })), { x: 0, y: 73, z: 0 }), null)
})

test('with nothing seen from where the Bot stands it goes back to where the tunnel came out', async () => {
  // Live 10:30-10:33 JST: a hole in the caves at (1901, 112, 1810), ten lines of 「エンダーマン 0 体」.
  const home = { x: 1932, y: 72, z: 1812 }
  const s = scene({ feet: { x: 1901.5, y: 112, z: 1810.5 } })
  const run = now => step(s.ctx, s.n, s.cellNow(), s.hunt, { pending, now, build: () => async () => ({ ok: false }), home })
  assert.equal(await run(1000), null)
  assert.equal(await run(1000 + WAIT_MS - 1), null)
  const go = await run(1000 + WAIT_MS)
  assert.match(go.reason, /地下通路の出口（1932, 72, 1812）へ戻ります/)
  assert.deepEqual(s.hunt.level.to, home)
  assert.match(s.said.at(-1), /エンダーマンが 1 体も見えません。森を見渡せた地下通路の出口/)
  // At the tunnel's mouth itself there is nowhere to go back to.
  const at = scene({ feet: { x: 1932.5, y: 72, z: 1812.5 } })
  assert.equal(await step(at.ctx, at.n, at.cellNow(), at.hunt, { pending, now: 1000, home }), null)
  assert.equal(await step(at.ctx, at.n, at.cellNow(), at.hunt, { pending, now: 1000 + 10 * WAIT_MS, home }), null)
})

test('endermen walking close by on another level are gone down to even while far ones are being drawn', async () => {
  // Live 10:41-10:46 JST: 「いちばん近い個体 10m・高さの差 -9」 on thirteen lines running, eight looks, none came.
  const s = scene({ actors: [enderman(1935.5, 64, 1815.5)], hops: [{ x: 1934, y: 64, z: 1815 }] })
  let out = null
  for (let t = 1000; t < 1000 + WAIT_MS && !out; t += NOTE_MS) { s.hunt.draws = t; out = await s.run(t) }
  assert.equal(out, null, 'a minute first')
  s.hunt.draws = 1
  out = await s.run(1000 + WAIT_MS)
  assert.match(out.reason, /（1935, 64, 1815）へ下ります/)
  assert.match(s.said.at(-1), /すぐ近く（16m 以内）の 9 段下をエンダーマンが歩いています（この 5 分で 7 回見えました/)
  // One far off on another level is no reason to leave a place that draws.
  const far = scene({ actors: [enderman(1960.5, 52, 1830.5)] })
  for (let t = 1000; t <= 1000 + 5 * WAIT_MS; t += NOTE_MS) { far.hunt.draws = t; assert.equal(await far.run(t), null) }
  assert.equal(NEAR_SEEN, 6)
})

test('the wait grows with each move of the stay', async () => {
  const s = scene({ actors: [enderman(1935.5, 64, 1815.5)] })
  await s.run(1000)
  s.hunt.level.moves = 2
  assert.equal(await wait(s, 1000 + NOTE_MS, 3 * WAIT_MS - 2 * NOTE_MS), null)
  assert.match((await s.run(1000 + 3 * WAIT_MS)).reason, /へ下ります/)
  assert.match(s.said.at(-1), /この場所で 3\/6 回目/)
})

test('one seen long ago is no place to go to, and none seen at all keeps the Bot where it is', async () => {
  const s = scene({ actors: [enderman(1935.5, 64, 1815.5)] })
  assert.equal(await wait(s, 1000, WAIT_MS - NOTE_MS), null)
  s.actors.length = 0
  assert.equal(await s.run(1000 + WAIT_MS + SEEN_MS + 1), null)
  assert.equal(s.hunt.level.to, undefined)
  const none = scene()
  assert.equal(await none.run(1000), null)
  assert.equal(await none.run(1000 + 10 * WAIT_MS), null)
})

test('a way the route walk gives up rests the rule five minutes and the hunt goes on from where the Bot is', async () => {
  const s = scene({ actors: [enderman(1935.5, 64, 1815.5)] })
  await wait(s, 1000, WAIT_MS - NOTE_MS)
  let now = 1000 + WAIT_MS
  assert.match((await s.run(now)).reason, /へ下ります/)
  // Hops that go nowhere: three, and the move is let go at the first rest of the route walk (place-approach.js).
  let out = pending('')
  for (let i = 0; i < 200 && out; i++) { now += 20000; out = await s.run(now) }
  assert.equal(out, null)
  assert.match(s.said.at(-1), /へ行く道がないため、5 分は今いる所（足 1929, 73, 1812）で誘います/)
  assert.equal(await s.run(now + REST_MS - 1000), null)
  assert.equal(s.hunt.level.to, undefined)
  assert.ok(s.hunt.level.restUntil > now)
})

test('six moves a stay', async () => {
  const s = scene({ actors: [enderman(1935.5, 64, 1815.5)] })
  await wait(s, 1000, WAIT_MS)
  s.hunt.level.moves = MOVES
  assert.equal(await s.run(1000 + 20 * WAIT_MS), null)
  assert.equal(s.hunt.level.to, undefined)
})

test('on the way to open ground, or with a new hole made ready, the quiet is counted from there', async () => {
  const s = scene()
  assert.equal(await s.run(1000), null)
  // The pearl-post walk to open ground runs: nothing turns the Bot back however long it takes.
  s.ctx.shared.netherPearlPost = { ground: { x: 1950, y: 64, z: 1830 } }
  assert.equal(await s.run(1000 + 10 * WAIT_MS), null)
  delete s.ctx.shared.netherPearlPost.ground
  assert.equal(await s.run(1000 + 10 * WAIT_MS + 1000), null)
  assert.equal(s.hunt.level.since, 1000 + 10 * WAIT_MS)
  // A new hole: counted from its being ready.
  s.n.pearlPost = { ready: true, cells: [{ x: 1950, y: 64, z: 1830 }] }
  const t = 1000 + 10 * WAIT_MS + 5000
  assert.equal(await s.run(t), null)
  assert.equal(s.hunt.level.since, t)
})

test('a hole whose sword struck is kept three minutes after the last blow, and then the move is made', async () => {
  const s = scene({ actors: [enderman(1935.5, 64, 1815.5)], hops: [{ x: 1934, y: 64, z: 1815 }] })
  const blow = 1000 + WAIT_MS / 2
  s.hunt.contactAt = blow
  assert.equal(await wait(s, 1000, blow + 3 * 60000 - 1000), null)
  assert.match((await s.run(blow + 3 * 60000)).reason, /（1935, 64, 1815）へ下ります/)
})

test('a ghast come on the way to another level puts the Bot under a lid before the next hop', async () => {
  const s = scene({ actors: [enderman(1935.5, 64, 1815.5)], hops: [{ x: 1934, y: 64, z: 1815 }] })
  await wait(s, 1000, WAIT_MS)
  assert.match((await s.run(1000 + WAIT_MS)).reason, /下ります/)
  const pit = require('../src/modes/nether/ghast-pit'), enter = pit.enter
  s.actors.push({ runtimeId: '9', entityType: 'minecraft:ghast', alive: true, dimension: 'nether', kind: 'mob', position: { x: 1945.5, y: 80, z: 1812.5 } })
  try {
    pit.enter = async () => 'ふたをした穴で待ちます'
    assert.equal((await s.run(2000 + WAIT_MS)).reason, 'ふたをした穴で待ちます')
    assert.equal(s.asked.length, 0)
    assert.deepEqual(s.hunt.level.to, { x: 1935, y: 64, z: 1815 }, 'the move is kept')
    pit.enter = async () => null
    await s.run(3000 + WAIT_MS)
    assert.equal(s.asked.length, 1, 'no pit to be had: the way goes on')
  } finally { pit.enter = enter }
})

test('no new place is gone to while a ghast is about', async () => {
  const ghast = { runtimeId: '9', entityType: 'minecraft:ghast', alive: true, dimension: 'nether', kind: 'mob', position: { x: 1945.5, y: 80, z: 1812.5 } }
  const s = scene({ actors: [enderman(1935.5, 64, 1815.5), ghast], hops: [{ x: 1934, y: 64, z: 1815 }] })
  assert.equal(await wait(s, 1000, 3 * WAIT_MS), null)
  assert.equal(s.hunt.level.to, undefined)
  // Gone: the move is made.
  s.actors.pop()
  const go = await s.run(1000 + 3 * WAIT_MS)
  assert.match(go.reason, /エンダーマンのいる高さ（1935, 64, 1815）へ下ります/)
})

test('with no armour but gold no other level is gone to', async () => {
  const s = scene({ actors: [enderman(1935.5, 64, 1815.5)], hops: [{ x: 1934, y: 64, z: 1815 }] })
  s.hunt.bare = true
  assert.equal(await wait(s, 1000, 3 * WAIT_MS), null)
  assert.equal(s.hunt.level.to, undefined)
})

test('a herd of hoglins by the Bot or by the place holds the move', async () => {
  const hog = (id, x, y, z) => ({ runtimeId: id, entityType: 'minecraft:hoglin', alive: true, dimension: 'nether', kind: 'mob', position: { x, y, z } })
  // By the place (the enderman's level below).
  const s = scene({ actors: [enderman(1935.5, 64, 1815.5), hog('h1', 1938.5, 64, 1818.5), hog('h2', 1940.5, 64, 1812.5)], hops: [{ x: 1934, y: 64, z: 1815 }] })
  assert.equal(await wait(s, 1000, 3 * WAIT_MS), null)
  assert.equal(s.hunt.level.to, undefined)
  // One hoglin is no herd.
  s.actors.pop()
  assert.match((await s.run(1000 + 3 * WAIT_MS)).reason, /エンダーマンのいる高さ（1935, 64, 1815）へ下ります/)
})

test('a herd come to the place on the way lets the move go, and a held move is said', async () => {
  const hog = (id, x, y, z) => ({ runtimeId: id, entityType: 'minecraft:hoglin', alive: true, dimension: 'nether', kind: 'mob', position: { x, y, z } })
  const s = scene({ actors: [enderman(1935.5, 64, 1815.5)], hops: [{ x: 1932, y: 68, z: 1813 }, { x: 1934, y: 64, z: 1815 }] })
  await wait(s, 1000, WAIT_MS)
  assert.match((await s.run(1000 + WAIT_MS)).reason, /下ります/)
  // On the way a herd comes to the place.
  s.actors.push(hog('h1', 1936.5, 64, 1817.5), hog('h2', 1934.5, 64, 1819.5))
  assert.equal(await s.run(1000 + WAIT_MS + 3000), null)
  assert.equal(s.hunt.level.to, undefined)
  assert.match(s.said.join('\n'), /ホグリンの群れがいるため、移るのをやめて/)
  // Near the feet too now: held, and said.
  s.actors.push(hog('h3', 1930.5, 73, 1814.5), hog('h4', 1928.5, 73, 1810.5))
  assert.equal(await s.run(1000 + WAIT_MS + 6000), null)
  assert.match(s.said.at(-1), /近くにホグリンの群れがいるため/)
})

test('a ready hole let go by a move is kept among the pearl holes', async () => {
  const s = scene({ actors: [enderman(1935.5, 64, 1815.5)], hops: [{ x: 1934, y: 64, z: 1815 }] })
  s.n.pearlPost = { ready: true, mouth: { x: 1928, y: 73, z: 1812 }, cells: [{ x: 1929, y: 73, z: 1812 }, { x: 1930, y: 73, z: 1812 }], key: 'k1' }
  await wait(s, 1000, WAIT_MS)
  assert.match((await s.run(1000 + WAIT_MS)).reason, /下ります/)
  assert.equal(s.n.pearlPost, undefined)
  assert.deepEqual(s.n.pearlHoles.map(h => h.key), ['k1'])
})

test('at the end of the moves the way back to the stay\'s home is still made, with one or two sightings', async () => {
  const s = scene({ feet: { x: 1904.5, y: 69, z: 1813.5 }, actors: [enderman(1940.5, 60, 1850.5)] })
  const home = { x: 1932, y: 64, z: 1838 }
  const run = now => step(s.ctx, s.n, s.cellNow(), s.hunt, { pending, now, build: () => async () => ({ ok: false }), home })
  await run(1000)
  s.actors.length = 0
  s.hunt.level.moves = MOVES
  assert.equal(await run(1000 + WAIT_MS), null)
  await run(1000 + (MOVES + 1) * WAIT_MS)
  assert.deepEqual(s.hunt.level.to, home)
})

test('the moves spent and the wait at home over, the moves begin again', async () => {
  const s = scene({ actors: [] })
  const home = { x: 1929, y: 73, z: 1812 }
  const run = now => step(s.ctx, s.n, s.cellNow(), s.hunt, { pending, now, home })
  await run(1000)
  s.hunt.level.moves = MOVES + 1
  assert.equal(await run(1000 + (MOVES + 1) * WAIT_MS), null)
  assert.equal(s.hunt.level.moves, 0)
  assert.match(s.said.at(-1), /初めからやり直します/)
})

test('no move just after a look, nor with one on the Bot\'s level near enough to come on foot', async () => {
  const s = scene({ actors: [enderman(1935.5, 64, 1815.5)], hops: [{ x: 1934, y: 64, z: 1815 }] })
  await wait(s, 1000, WAIT_MS)
  s.hunt.lookAt = 1000 + WAIT_MS - 5000
  assert.equal(await s.run(1000 + WAIT_MS), null)
  assert.equal(s.hunt.level.to, undefined)
  // One on the level 17 m off.
  s.actors.push({ ...enderman(1946.5, 74, 1812.5), runtimeId: '8' })
  assert.equal(await s.run(1000 + 3 * WAIT_MS), null)
  assert.equal(s.hunt.level.to, undefined)
  s.actors.pop()
  assert.match((await s.run(1000 + 5 * WAIT_MS)).reason, /下ります/)
})

test('the hold for one near on the Bot\'s level has an end', async () => {
  const s = scene({ actors: [enderman(1935.5, 64, 1815.5)], hops: [{ x: 1934, y: 64, z: 1815 }] })
  await wait(s, 1000, WAIT_MS)
  s.actors.push({ ...enderman(1946.5, 74, 1812.5), runtimeId: '8' })
  const t0 = 1000 + WAIT_MS
  assert.equal(await s.run(t0), null)
  assert.equal(await s.run(t0 + 170000), null)
  assert.equal(s.hunt.level.to, undefined)
  await s.run(t0 + 170000 + WAIT_MS + 1000)
  assert.notEqual(s.hunt.level.to, undefined)
})

test('no climb on the cobblestone kept for the way back', async () => {
  const s = scene({ actors: [enderman(1935.5, 82, 1815.5)] })
  const items = [{ name: 'minecraft:cobblestone', count: 10, slot: 0 }]
  s.ctx.runtime.inventory = () => ({ known: true, items })
  assert.equal(await wait(s, 1000, WAIT_MS), null)
  assert.equal(await s.run(1000 + 3 * WAIT_MS), null)
  assert.equal(s.hunt.level.to, undefined)
  items[0].count = 30
  assert.match((await s.run(1000 + 3 * WAIT_MS + NOTE_MS)).reason, /上ります/)
})

test('a climb is made on netherrack when enough is carried', async () => {
  const s = scene({ actors: [enderman(1935.5, 82, 1815.5)] })
  s.ctx.runtime.inventory = () => ({ known: true, items: [{ name: 'minecraft:netherrack', count: 64, slot: 0 }] })
  await wait(s, 1000, WAIT_MS)
  assert.match((await s.run(1000 + 3 * WAIT_MS)).reason, /上ります/)
})
