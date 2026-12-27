'use strict'
// The hole the pearl hunt draws endermen to (src/modes/nether/pearl-post.js): two cells into rock, two high, one way
// in. Live 2026-12-10 06:19-07:19 JST the hunt had none: three endermen struck once or twice from a ledge and from
// stairs three high, no kill, no pearl in sixty minutes.
const test = require('node:test')
const assert = require('node:assert/strict')
const { step, site, stands, DEPTH, IN_M, DRAW_MS, WALK_M, BURST, TRIES, REST_MS } = require('../src/modes/nether/pearl-post')

const rock = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
const lava = { known: true, name: 'minecraft:lava', boundingBox: 'empty', extra: [] }
const pending = reason => ({ done: false, reason })

// A floor at y 59 and a cliff of rock from x 5 eastward; `special` over it.
function scene ({ feet = { x: 2.5, y: 60, z: 0.5 }, actors = [], special = {}, wall = true, mines = true } = {}) {
  const set = new Map(Object.entries(special))
  const getBlock = (x, y, z) => set.get(`${x},${y},${z}`) ?? (y <= 59 || wall && x >= 5 && y <= 70 ? rock : air)
  let at = { ...feet }
  const walks = [], mined = [], strikes = [], looks = [], said = []
  const stand = p => getBlock(p.x, p.y, p.z) === air && getBlock(p.x, p.y + 1, p.z) === air && getBlock(p.x, p.y - 1, p.z) === rock
  const input = { stats: () => ({ target: null, running: true }), lookAt: p => looks.push(p), start () {}, stop () {} }
  const ctx = {
    shared: {}, log: line => said.push(line), getFeet: () => at, getBlock, pause: async () => {},
    hands: {
      walk: async to => { const p = { x: Math.floor(to.x), y: Math.floor(to.y + 0.001), z: Math.floor(to.z) }; if (!stand(p)) return false; walks.push(p); at = { x: p.x + 0.5, y: p.y, z: p.z + 0.5 }; return true },
      canMine: () => true, pick: async () => true, why: () => 'refused',
      mine: async p => { if (!mines) return false; mined.push(p); set.set(`${p.x},${p.y},${p.z}`, air); return true }
    },
    runtime: { host: () => ({ entities: { snapshot: () => actors } }), dragonItems: { input: () => input },
      expeditionStrike: async mob => { strikes.push(mob.runtimeId); return { hitsRequested: 1 } } }
  }
  const n = {}, hunt = {}
  const cellNow = () => ({ x: Math.floor(at.x), y: Math.floor(at.y), z: Math.floor(at.z) })
  const run = (now = 1000) => step(ctx, n, cellNow(), { pending, hunt, now })
  return { ctx, n, hunt, run, walks, mined, strikes, looks, said, getBlock, set, cellNow }
}
const enderman = (x, y, z) => ({ runtimeId: '7', entityType: 'minecraft:enderman', alive: true, dimension: 'nether', kind: 'mob', position: { x, y, z } })

test('the place for the hole: from a cell with room for an enderman, two cells into rock with rock over, under, beside and behind', () => {
  const s = scene()
  const found = site(s.getBlock, { x: 2.5, y: 60, z: 0.5 })
  assert.deepEqual(found.mouth, { x: 4, y: 60, z: 0 })
  assert.deepEqual(found.cells, [{ x: 5, y: 60, z: 0 }, { x: 6, y: 60, z: 0 }])
  assert.equal(DEPTH, 2)
  // No wall, no place. Lava behind the wall's face, no place there. A pocket beside the second cell (a second way in), none.
  assert.equal(site(scene({ wall: false }).getBlock, { x: 2.5, y: 60, z: 0.5 }), null)
  const hot = {}
  for (let z = -12; z <= 12; z++) hot[`6,61,${z}`] = lava
  assert.equal(site(scene({ special: hot }).getBlock, { x: 2.5, y: 60, z: 0.5 }), null)
  const pocket = site(scene({ special: { '6,60,1': air } }).getBlock, { x: 2.5, y: 60, z: 0.5 })
  assert.notDeepEqual(pocket.mouth, { x: 4, y: 60, z: 0 })
  // A place left out is not offered again.
  assert.notEqual(site(s.getBlock, { x: 2.5, y: 60, z: 0.5 }, { skip: [found.key] }).key, found.key)
})

test('the hole is dug head first from the mouth and from inside; with no enderman in sight the Bot watches at its mouth, and waits at its end with a ghast about or low health', async () => {
  const actors = []
  const s = scene({ actors })
  for (let i = 0; i < 12 && !s.n.pearlPost?.ready; i++) await s.run()
  assert.equal(s.n.pearlPost.ready, true, s.said.join('\n'))
  assert.deepEqual(s.mined, [{ x: 5, y: 61, z: 0 }, { x: 5, y: 60, z: 0 }, { x: 6, y: 61, z: 0 }, { x: 6, y: 60, z: 0 }])
  assert.equal(stands(s.getBlock, s.n.pearlPost), true)
  // The watch is kept where the view is wide (live 11:13-11:22 JST: from the end none was in sight for minutes).
  let out = null
  for (let i = 0; i < 3; i++) out = await s.run()
  assert.deepEqual(s.cellNow(), { x: 4, y: 60, z: 0 })
  assert.equal(s.ctx.shared.netherPearlPost.inside, false)
  assert.match(out.reason, /横穴の入口で、エンダーマンが現れるのを見張ります/)
  // A ghast about: out of its sight.
  actors.push({ runtimeId: '9', entityType: 'minecraft:ghast', alive: true, dimension: 'nether', kind: 'mob', position: { x: -20.5, y: 70, z: 0.5 } })
  for (let i = 0; i < 3; i++) out = await s.run()
  assert.deepEqual(s.cellNow(), { x: 6, y: 60, z: 0 })
  assert.equal(s.ctx.shared.netherPearlPost.inside, true)
  assert.match(out.reason, /横穴の奥で、エンダーマンが現れるのを待ちます/)
  // Low health: at the end as well.
  // Gone: out again once SHOT_HOLD_MS has passed since it was last in range.
  actors.length = 0
  for (let i = 0; i < 3; i++) await s.run(1000 + 4000)
  assert.deepEqual(s.cellNow(), { x: 6, y: 60, z: 0 }, 'held a while after the shooter')
  for (let i = 0; i < 3; i++) await s.run(1000 + 9000)
  assert.deepEqual(s.cellNow(), { x: 4, y: 60, z: 0 })
  s.ctx.runtime.raw = () => ({ health: 11 })
  for (let i = 0; i < 3; i++) out = await s.run(1000 + 20000)
  assert.deepEqual(s.cellNow(), { x: 6, y: 60, z: 0 })
  assert.match(s.said.join('\n'), /エンダーマンを待つ横穴ができました（奥 6, 60, 0）/)
})

test('an enderman far off is looked at from where its head is seen; when it comes the Bot is at the end, and strikes it at the mouth', async () => {
  const mob = enderman(-15.5, 60, 0.5)
  const s = scene({ actors: [mob] })
  for (let i = 0; i < 14 && !s.n.pearlPost?.ready; i++) await s.run()
  // From the end of the hole the look goes straight out of its mouth: 22 blocks west on the same line.
  for (let i = 0; i < 4 && !s.looks.length; i++) await s.run()
  assert.equal(s.looks.length, 1, s.said.join('\n'))
  assert.equal(s.hunt.looks, 1)
  assert.equal(s.hunt.draws, 1, 'one that far jumps to the Bot: a look that draws')
  // Looked at once in DRAW_MS.
  await s.run()
  assert.equal(s.looks.length, 1)
  // Off the line of the hole, the look is given from the mouth.
  const T = 1000 + DRAW_MS
  mob.position = { x: -5.5, y: 60, z: 14.5 }
  let out = null
  for (let i = 0; i < 4 && s.looks.length < 2; i++) out = await s.run(T)
  assert.deepEqual(s.cellNow(), { x: 4, y: 60, z: 0 })
  assert.match(out.reason, /見つめて誘います/)
  // It comes: nearer than IN_M and just looked at, the Bot goes to the end of the hole and waits.
  mob.position = { x: -1.5, y: 60, z: 4.5 }
  assert.ok(Math.hypot(6, 4) < IN_M)
  for (let i = 0; i < 3; i++) out = await s.run(T)
  assert.deepEqual(s.cellNow(), { x: 6, y: 60, z: 0 })
  assert.match(out.reason, /入口へ来るのを待ちます/)
  assert.equal(s.strikes.length, 0)
  // Still there DRAW_MS later: it is only walking by. Looked at again, from the mouth (the end does not see it),
  // and the Bot is back at the end.
  const before = s.looks.length
  for (let i = 0; i < 3 && s.looks.length === before; i++) out = await s.run(T + DRAW_MS)
  assert.equal(s.looks.length, before + 1)
  assert.deepEqual(s.cellNow(), { x: 4, y: 60, z: 0 })
  for (let i = 0; i < 3; i++) out = await s.run(T + DRAW_MS + 500)
  assert.deepEqual(s.cellNow(), { x: 6, y: 60, z: 0 })
  assert.equal(s.looks.length, before + 1)
  // On the line of the hole the end itself looks.
  mob.position = { x: -1.5, y: 60, z: 0.5 }
  out = await s.run(T + 2 * DRAW_MS + 500)
  assert.deepEqual(s.cellNow(), { x: 6, y: 60, z: 0 })
  assert.equal(s.looks.length, before + 2)
  assert.match(out.reason, /見つめて誘います/)
  // At the mouth it is in the sword's reach from the end.
  mob.position = { x: 4.5, y: 60, z: 0.5 }
  out = await s.run(T + 3 * DRAW_MS)
  // While it stays in reach it is struck again at once, BURST times a step.
  assert.deepEqual(s.strikes, Array(BURST).fill('7'))
  assert.match(out.reason, /横穴の奥から、入口に来たエンダーマンを剣で狙います/)
  assert.equal(s.hunt.swings, BURST)
})

test('one that jumps away after a hit is struck once, and is the first to be looked at again', async () => {
  // Live 10:41:14, 10:42:46, 10:43:31 JST: the same enderman, four hits in three visits.
  const hurt = enderman(4.5, 60, 0.5), other = { ...enderman(-15.5, 60, 0.5), runtimeId: '8' }
  const actors = [hurt, other]
  const s = scene({ actors })
  s.ctx.runtime.expeditionStrike = async mob => { s.strikes.push(mob.runtimeId); hurt.position = { x: -25.5, y: 60, z: 0.5 } }
  await s.run()
  assert.deepEqual(s.strikes, ['7'])
  for (let i = 0; i < 14 && !s.n.pearlPost?.ready; i++) await s.run()
  for (let i = 0; i < 4 && !s.looks.length; i++) await s.run()
  // Both stand on the line of the hole, the other nearer: the look is for the one already struck.
  assert.ok(Math.abs(s.looks[0].x - -25.5) < 0.01, s.said.join('\n'))
})

test('the look is for one that can come: far off it jumps to the Bot, near it must be on the Bot\'s level', async () => {
  // Live 2026-12-10 10:01-10:03 JST: four looks at the nearest, 11 m off and 9 below the ledge; none came.
  const below = enderman(-3.5, 51, 0.5), far = { ...enderman(-25.5, 51, 6.5), runtimeId: '8' }
  const special = {}
  // A pit west of the mouth: the floor falls away to y 50 from x 3 westward (the Bot starts on a ledge of it).
  for (let x = -40; x <= 3; x++) for (let z = -12; z <= 12; z++) for (let y = 51; y <= 59; y++) special[`${x},${y},${z}`] = air
  const actors = [below, far]
  const s = scene({ actors, special, feet: { x: 4.5, y: 60, z: 0.5 } })
  for (let i = 0; i < 14 && !s.n.pearlPost?.ready; i++) await s.run()
  assert.ok(Math.hypot(9.5, 9) < WALK_M)
  for (let i = 0; i < 4 && !s.looks.length; i++) await s.run()
  assert.equal(s.looks.length, 1, s.said.join('\n'))
  assert.ok(Math.abs(s.looks[0].x - -25.5) < 0.01, 'the far one first')
  assert.equal(s.hunt.draws, 1)
  // With no other in sight the near one below is looked at too (it may jump by itself).
  actors.pop()
  for (let i = 0; i < 4 && s.looks.length < 2; i++) await s.run(1000 + DRAW_MS)
  assert.equal(s.looks.length, 2)
  assert.ok(Math.abs(s.looks[1].x - -3.5) < 0.01)
  assert.equal(s.hunt.draws, 1, 'not counted as a look that draws')
  assert.equal(s.hunt.looks, 2)
})

test('with no wall near the hunt goes on in the open, asked again after a minute; a hole that cannot be dug is left for another', async () => {
  const open = scene({ wall: false })
  assert.equal(await open.run(1000), null)
  assert.equal(await open.run(1000 + REST_MS - 1), null)
  assert.equal(open.said.filter(line => /横穴を掘れる壁が/.test(line)).length, 1)
  const hard = scene({ mines: false })
  let first = null
  for (let i = 0; i < TRIES + 3; i++) { await hard.run(); first ??= hard.n.pearlPost?.key }
  assert.match(hard.said.join('\n'), /回作れなかったため、別の壁を探します/)
  assert.ok(hard.ctx.shared.netherPearlPost.skip.includes(first))
  assert.notEqual(hard.n.pearlPost?.key, first)
})

test('an enderman in the sword\'s reach is struck before anything is dug', async () => {
  const s = scene({ actors: [enderman(3.5, 60, 0.5)] })
  const out = await s.run()
  assert.deepEqual(s.strikes, Array(BURST).fill('7'))
  assert.equal(s.mined.length, 0)
  assert.match(out.reason, /近づいたエンダーマンを剣で狙います/)
})

test('an enderman that can come and is seen from where the Bot stands is looked at before the hole is dug; the digging goes on between the looks', async () => {
  // Live 2026-12-10 11:16:44 JST: two endermen 7 m off on the Bot's level, four seconds of digging first, both gone.
  const mob = enderman(-4.5, 60, 0.5)
  const s = scene({ actors: [mob] })
  const first = await s.run(1000)
  assert.match(first.reason, /先に見つめて誘います/)
  assert.equal(s.looks.length, 1)
  assert.equal(s.mined.length, 0)
  assert.equal(s.hunt.looks, 1)
  assert.equal(s.hunt.draws, 1)
  // Within DRAW_MS the same one is not looked at again: the hole is worked on.
  await s.run(1000 + 500)
  await s.run(1000 + 1000)
  assert.equal(s.looks.length, 1)
  assert.ok(s.mined.length + s.walks.length > 0)
  // One near by but nine levels under the Bot cannot come: no look before the hole.
  const low = scene({ feet: { x: 2.5, y: 69, z: 0.5 }, special: Object.fromEntries([[`2,68,0`, rock], [`3,68,0`, rock], [`4,68,0`, rock]]), actors: [enderman(-4.5, 60, 0.5)] })
  await low.run(1000)
  assert.equal(low.looks.length, 0)
})

test('with a piglin about the Bot stays at the end of its hole and looks only at what is seen from there', async () => {
  const mob = enderman(-15.5, 60, 14.5)
  const piglin = { runtimeId: '8', entityType: 'minecraft:piglin', alive: true, dimension: 'nether', kind: 'mob', position: { x: -6.5, y: 60, z: 3.5 } }
  const s = scene({ actors: [mob, piglin] })
  for (let i = 0; i < 14 && !s.n.pearlPost?.ready; i++) await s.run()
  const before = s.looks.length
  let out = null
  for (let i = 0; i < 4; i++) out = await s.run()
  assert.deepEqual(s.cellNow(), { x: 6, y: 60, z: 0 })
  assert.equal(s.looks.length, before, 'no look from the mouth')
  assert.match(out.reason, /撃ってくる相手から隠れて/)
})

test('with golden boots worn a piglin is no shooter: the Bot keeps its watch at the mouth', async () => {
  const piglin = { runtimeId: '8', entityType: 'minecraft:piglin', alive: true, dimension: 'nether', kind: 'mob', position: { x: -6.5, y: 60, z: 3.5 } }
  const s = scene({ actors: [piglin] })
  s.ctx.runtime.armor = () => ({ known: true, worn: [{ name: 'minecraft:golden_boots' }] })
  for (let i = 0; i < 14 && !s.n.pearlPost?.ready; i++) await s.run()
  let out = null
  for (let i = 0; i < 3; i++) out = await s.run()
  assert.deepEqual(s.cellNow(), { x: 4, y: 60, z: 0 })
  assert.match(out.reason, /横穴の入口で/)
})

test('an enderman about but on no clear line from the hole for a minute is looked at from a cell near the mouth', async () => {
  const pillar = {}
  for (let z = -1; z <= 1; z++) for (let y = 60; y <= 64; y++) pillar[`0,${y},${z}`] = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
  const mob = enderman(-10.5, 60, 0.5)
  const s = scene({ actors: [mob], special: pillar })
  for (let i = 0; i < 14 && !s.n.pearlPost?.ready; i++) await s.run()
  assert.equal(s.n.pearlPost.ready, true)
  for (let i = 0; i < 3; i++) await s.run(1000)
  assert.equal(s.looks.length, 0, 'not seen from the hole')
  let out = await s.run(1000 + 61000)
  assert.match(out.reason, /エンダーマンが見える所/)
  const spot = s.cellNow()
  assert.notDeepEqual(spot, { x: 4, y: 60, z: 0 })
  out = await s.run(1000 + 62000)
  assert.equal(s.looks.length, 1)
  assert.match(out.reason, /横穴の外から見えるエンダーマンを見つめて誘います/)
  // Then back into the hole while the look draws.
  await s.run(1000 + 63000)
  assert.deepEqual(s.cellNow(), { x: 6, y: 60, z: 0 })
})

test('no hole is dug from a mouth that sees no open ground (the wall of the Bot\'s own tunnel)', () => {
  const { openRays } = require('../src/modes/nether/pearl-post')
  const corridor = (x, y, z) => z === 0 && x >= -5 && x <= 4 && (y === 60 || y === 61)
  const rockB = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
  const airB = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
  const getBlock = (x, y, z) => corridor(x, y, z) ? airB : rockB
  assert.equal(openRays(getBlock, { x: 4, y: 60, z: 0 }), 0)
  assert.equal(site(getBlock, { x: 2.5, y: 60, z: 0.5 }), null)
  assert.ok(openRays(scene().getBlock, { x: 4, y: 60, z: 0 }) >= 2)
})

test('a ready hole whose mouth sees no open ground is chosen again', async () => {
  const s = scene()
  for (let i = 0; i < 14 && !s.n.pearlPost?.ready; i++) await s.run()
  assert.equal(s.n.pearlPost.ready, true)
  // Rock laid all round the mouth's view (as a hole in a tunnel's wall).
  for (let x = -10; x <= 4; x++) for (let z = -10; z <= 10; z++) if (x !== 4 || z !== 0) s.set.set(`${x},61,${z}`, { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] })
  await s.run()
  assert.match(s.said.join('\n'), /開けた所が見えないため、場所を選び直します/)
})

test('shut in with no wall to dig a hole in, the Bot goes to the nearest floor with a wide view', async () => {
  const { openGround } = require('../src/modes/nether/pearl-post')
  const rockB = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
  const airB = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
  // A corridor along z = 0 from x -20 to 0, opening at x <= -10 onto a wide floor (y 60-75 air for x <= -10).
  const getBlock = (x, y, z) => (x <= -10 && y >= 60 && y <= 75) || (z === 0 && x <= 0 && (y === 60 || y === 61)) ? airB : rockB
  const g = openGround(getBlock, { x: 0, y: 60, z: 0 })
  assert.ok(g, 'found')
  // The corridor's last cell (x -9) already sees the floor three ways (W, NW, SW).
  assert.ok(g.x <= -9)
  assert.equal(g.y, 60)
  assert.equal(openGround(getBlock, { x: 0, y: 60, z: 0 }, [`${g.x},${g.y},${g.z}`]).x <= -9, true)
  // A corridor that sees the open only one way is no answer.
  const narrow = (x, y, z) => z === 0 && x <= 0 && x >= -30 && (y === 60 || y === 61) ? airB : rockB
  assert.equal(openGround(narrow, { x: 0, y: 60, z: 0 }), null)
})

test('hidden from a ghast, an enderman close to the mouth on the Bot\'s level is still looked at from the mouth, and the Bot goes back in', async () => {
  const { CLOSE_M } = require('../src/modes/nether/pearl-post')
  const actors = []
  const s = scene({ actors })
  for (let i = 0; i < 14 && !s.n.pearlPost?.ready; i++) await s.run()
  actors.push({ runtimeId: '9', entityType: 'minecraft:ghast', alive: true, dimension: 'nether', kind: 'mob', position: { x: -20.5, y: 70, z: 0.5 } })
  for (let i = 0; i < 3; i++) await s.run()
  assert.deepEqual(s.cellNow(), { x: 6, y: 60, z: 0 })
  const before = s.looks.length
  // Off the end's line, 5 m from the mouth, on its level.
  const mob = enderman(1.5, 60, 4.5)
  actors.push(mob)
  let out = null
  for (let i = 0; i < 3 && s.looks.length === before; i++) out = await s.run()
  assert.equal(s.looks.length, before + 1, s.said.join('\n'))
  assert.deepEqual(s.cellNow(), { x: 4, y: 60, z: 0 })
  assert.match(out.reason, /見つめて誘います/)
  for (let i = 0; i < 2; i++) out = await s.run()
  assert.deepEqual(s.cellNow(), { x: 6, y: 60, z: 0 }, 'back in after the look')
  // One farther than CLOSE_M, or on another level, is left while the ghast is about.
  const t = 1000 + 7000
  mob.position = { x: 4.5 - CLOSE_M - 3, y: 60, z: 4.5 }
  for (let i = 0; i < 3; i++) await s.run(t)
  assert.deepEqual(s.cellNow(), { x: 6, y: 60, z: 0 })
  mob.position = { x: 1.5, y: 66, z: 4.5 }
  for (let i = 0; i < 3; i++) await s.run(t)
  assert.deepEqual(s.cellNow(), { x: 6, y: 60, z: 0 })
})

test('shut in with an enderman close by, the Bot steps to where it is seen and looks before the walk to open ground', async () => {
  const rockB = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
  const airB = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
  // The corridor of the openGround test, and a side room at x -4..-2, z 1..5 where an enderman stands.
  const open = (x, y, z) => (x <= -10 && y >= 60 && y <= 75) || (z === 0 && x <= 0 && (y === 60 || y === 61)) || (x >= -4 && x <= -2 && z >= 1 && z <= 5 && y >= 60 && y <= 63)
  const getBlock = (x, y, z) => open(x, y, z) ? airB : rockB
  let at = { x: 0.5, y: 60, z: 0.5 }
  const looks = [], said = []
  const input = { stats: () => ({ target: null, running: true }), lookAt: p => looks.push(p), start () {}, stop () {} }
  const mob = enderman(-3.5, 60, 4.5)
  const ctx = {
    shared: {}, log: line => said.push(line), getFeet: () => at, getBlock, pause: async () => {},
    hands: { walk: async to => { at = { x: Math.floor(to.x) + 0.5, y: Math.floor(to.y + 0.001), z: Math.floor(to.z) + 0.5 }; return true }, canMine: () => true, pick: async () => true, mine: async () => true },
    runtime: { host: () => ({ entities: { snapshot: () => [mob] } }), dragonItems: { input: () => input }, expeditionStrike: async () => ({ hitsRequested: 1 }) }
  }
  const n = {}, hunt = {}
  const cellNow = () => ({ x: Math.floor(at.x), y: Math.floor(at.y), z: Math.floor(at.z) })
  const run = (now = 1000) => step(ctx, n, cellNow(), { pending, hunt, now })
  const out = await run()
  assert.match(out.reason, /近くのエンダーマンが見える所（-2, 60, 0）へ出て見つめます/, said.join('\n'))
  await run()
  assert.equal(looks.length, 1)
  assert.equal(hunt.draws, 1)
})

test('open ground is reached only on its cell; a floor next to it that is not stood on is left after a few walks', async () => {
  const rockB = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
  const airB = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
  const getBlock = (x, y, z) => (x <= -10 && y >= 60 && y <= 75) || (z === 0 && x <= 0 && (y === 60 || y === 61)) ? airB : rockB
  let at = { x: 0.5, y: 60, z: 0.5 }
  let moves = true
  const said = []
  const input = { stats: () => ({ target: null, running: true }), lookAt: () => {}, start () {}, stop () {} }
  const ctx = {
    shared: {}, log: line => said.push(line), getFeet: () => at, getBlock, pause: async () => {},
    hands: { walk: async to => { if (moves) at = { x: Math.floor(to.x) + 0.5, y: Math.floor(to.y + 0.001), z: Math.floor(to.z) + 0.5 }; return true }, canMine: () => true, pick: async () => true, mine: async () => true },
    runtime: { host: () => ({ entities: { snapshot: () => [] } }), dragonItems: { input: () => input } }
  }
  const n = {}, hunt = {}
  const cellNow = () => ({ x: Math.floor(at.x), y: Math.floor(at.y), z: Math.floor(at.z) })
  const run = (now = 1000) => step(ctx, n, cellNow(), { pending, hunt, now })
  await run()
  const g = ctx.shared.netherPearlPost.ground
  assert.ok(g)
  // Stood one cell short of it, and the walk does not move the Bot.
  at = { x: g.x + 1.5, y: g.y, z: g.z + 0.5 }
  moves = false
  for (let i = 0; i < 3; i++) assert.match((await run()).reason, /開けた所/)
  await run()
  assert.ok(ctx.shared.netherPearlPost.groundBad.includes(`${g.x},${g.y},${g.z}`))
  assert.notDeepEqual(ctx.shared.netherPearlPost.ground, g)
})

test('with no armour but gold, or low health, the hole is dug before any look', async () => {
  const mob = enderman(-5.5, 60, 0.5)
  const s = scene({ actors: [mob] })
  s.ctx.runtime.armor = () => ({ known: true, worn: [{ name: 'minecraft:golden_boots' }] })
  const out = await s.run()
  assert.doesNotMatch(out.reason, /先に見つめて誘います/)
  assert.equal(s.looks.length, 0)
  const t = scene({ actors: [mob] })
  t.ctx.runtime.raw = () => ({ health: 14 })
  await t.run()
  assert.equal(t.looks.length, 0)
  const u = scene({ actors: [mob] })
  u.ctx.runtime.armor = () => ({ known: true, worn: [{ name: 'minecraft:golden_boots' }, { name: 'minecraft:iron_chestplate' }] })
  assert.match((await u.run()).reason, /先に見つめて誘います/)
})

test('open ground with a herd of hoglins by it is not gone to', async () => {
  const rockB = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
  const airB = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
  const getBlock = (x, y, z) => (x <= -10 && y >= 60 && y <= 75) || (z === 0 && x <= 0 && (y === 60 || y === 61)) ? airB : rockB
  const at = { x: 0.5, y: 60, z: 0.5 }, said = []
  const hog = (id, x) => ({ runtimeId: id, entityType: 'minecraft:hoglin', alive: true, dimension: 'nether', kind: 'mob', position: { x, y: 60, z: 2.5 } })
  const input = { stats: () => ({ target: null, running: true }), lookAt: () => {}, start () {}, stop () {} }
  const ctx = {
    shared: {}, log: line => said.push(line), getFeet: () => at, getBlock, pause: async () => {},
    hands: { walk: async () => true, canMine: () => true, pick: async () => true, mine: async () => true },
    runtime: { host: () => ({ entities: { snapshot: () => [hog('h1', -14.5), hog('h2', -16.5)] } }), dragonItems: { input: () => input } }
  }
  await step(ctx, {}, { x: 0, y: 60, z: 0 }, { pending, hunt: {}, now: 1000 })
  assert.match(said.join('\n'), /ホグリンの群れがいるため、そこへは移りません/)
  assert.equal(ctx.shared.netherPearlPost.ground, undefined)
})

test('on a return trip a nearby productive hole outranks an empty one only while its walls and approach stand', async () => {
  for (const condition of ['safe', 'unknown', 'rejected', 'recent-level']) {
    const s = scene({ feet: { x: -17.5, y: 60, z: 0.5 } })
    s.ctx.shared.expeditionStarterOnly = true
    s.ctx.runtime.raw = () => ({ health: 20, dimension: 'nether', gameRules: { keepinventory: false } })
    const hole = z => ({ mouth: { x: 4, y: 60, z }, cells: [5, 6].map(x => ({ x, y: 60, z })), key: [4, 60, z, 1, 0].join() })
    const near = hole(0), proven = hole(12)
    s.n.pearlHoles = [near, proven]
    for (const h of s.n.pearlHoles) for (const c of h.cells) {
      for (const y of [60, 61]) s.set.set([c.x, y, c.z].join(), air)
    }
    s.hunt.spots = [proven.mouth, { ...proven.mouth, x: 3 }]
    if (condition === 'unknown') s.set.set('6,61,13', { known: false })
    if (condition === 'rejected') s.ctx.shared.netherPearlPost = { skip: [proven.key] }
    if (condition === 'recent-level') s.hunt.level = { arrivedAt: 900 }
    await s.run()
    const expected = condition === 'safe' ? proven.mouth : condition === 'recent-level' ? undefined : near.mouth
    assert.deepEqual(s.ctx.shared.netherPearlPost.ground, expected, condition)
  }
})

test('a hole made before is gone back to when no wall is near, and used again from its mouth', async () => {
  const s = scene()
  for (let i = 0; i < 14 && !s.n.pearlPost?.ready; i++) await s.run()
  assert.equal(s.n.pearlHoles.length, 1)
  // Elsewhere (a move of hunt-level), 22 m from the wall: no wall within reach.
  delete s.n.pearlPost
  await s.ctx.hands.walk({ x: -17.5, y: 60, z: 0.5 })
  // Just after a move to the endermen's level, a hole 22 m off is not gone back to.
  s.hunt.level = { arrivedAt: 900 }
  let out = await s.run()
  assert.doesNotMatch(out?.reason ?? '', /前に掘った横穴/)
  delete s.hunt.level
  delete s.ctx.shared.netherPearlPost.restUntil
  out = await s.run()
  assert.match(out.reason, /前に掘った横穴（4, 60, 0）へ戻ります/)
  assert.deepEqual(s.ctx.shared.netherPearlPost.ground, { x: 4, y: 60, z: 0 })
  // At its mouth: the hole is taken up again, not dug anew.
  await s.ctx.hands.walk({ x: 4.5, y: 60, z: 0.5 })
  const mined = s.mined.length
  out = await s.run()
  out = await s.run()
  assert.equal(s.n.pearlPost.ready, true)
  assert.deepEqual(s.n.pearlPost.cells.at(-1), { x: 6, y: 60, z: 0 })
  assert.equal(s.mined.length, mined)
  assert.match(s.said.join('\n'), /前に掘った横穴（奥 6, 60, 0）をもう一度使って/)
  // A ready hole of before the list was kept is put on it when used.
  s.n.pearlHoles = []
  await s.run()
  assert.equal(s.n.pearlHoles.length, 1)
})
