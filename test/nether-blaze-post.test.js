'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const post = require('../src/modes/nether/blaze-post')

const SPAWNER = { x: 1995, y: 67, z: 2117 }
const k = (x, y, z) => `${x},${y},${z}`

// The spawner's platform as received on 2026-12-10: nether bricks from y 60 to 66 under a 7×7 floor, the spawner on it,
// air above. `open`: cells of the mass that are air (a gap in a pit's wall).
function world ({ open = [], set = [] } = {}) {
  const blocks = new Map()
  for (let x = SPAWNER.x - 3; x <= SPAWNER.x + 3; x++) for (let z = SPAWNER.z - 3; z <= SPAWNER.z + 3; z++) for (let y = 60; y <= 66; y++) blocks.set(k(x, y, z), 'minecraft:nether_brick')
  blocks.set(k(SPAWNER.x, SPAWNER.y, SPAWNER.z), 'minecraft:mob_spawner')
  for (const [x, y, z] of open) blocks.delete(k(x, y, z))
  for (const [x, y, z, name] of set) blocks.set(k(x, y, z), name)
  const getBlock = (x, y, z) => {
    const name = blocks.get(k(x, y, z))
    return name ? { known: true, name, boundingBox: 'block' } : { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  }
  return { blocks, getBlock }
}

// The Bot's ports as the post uses them: the walk, the descent, the lid's mining and placing, the pillar step.
// `build`: whether the route that digs, stacks and drops (player-build-walk.js) leads where a walk does not.
function bot (w, feet, { health = 20, hunger = 20, walk = true, dig = 'ok', build = false } = {}) {
  const state = { feet: { ...feet }, health, hunger, lines: [], walks: [], builds: [], digs: 0, eaten: 0, pillars: 0 }
  const set = (p, name) => name ? w.blocks.set(k(p.x, p.y, p.z), name) : w.blocks.delete(k(p.x, p.y, p.z))
  const hands = {
    walk: async to => { state.walks.push(to); if (!walk) return false; state.feet = { x: Math.floor(to.x), y: to.y, z: Math.floor(to.z) }; return true },
    block: (x, y, z) => w.getBlock(x, y, z),
    // A cell named `travel_down` is the block under the feet (the mining rule refuses any other): mined, and the fall
    // received. dig 'half': only the first block comes loose. Any other cell is mined from where the Bot stands.
    mine: async cell => {
      if (cell.accessPreparation !== 'travel_down') { set(cell, null); return true }
      state.digs++
      state.allowed = ctx.shared.travelDownUntil > Date.now()
      if (cell.x !== state.feet.x || cell.z !== state.feet.z || cell.y !== state.feet.y - 1) { state.why = 'Travel descent mines only the block directly under the feet'; return false }
      if (dig === 'refused' || dig === 'half' && state.digs > 1) { state.why = 'MINE_STOPPED:WEAPON_CHANGED'; return false }
      set(cell, null)
      state.feet = { x: cell.x, y: cell.y, z: cell.z }
      return true
    },
    place: async cell => { set(cell, 'minecraft:cobblestone'); return true },
    pillar: async (column, y) => { state.pillars++; set({ x: column.x, y, z: column.z }, 'minecraft:cobblestone'); state.feet = { x: column.x, y: y + 1, z: column.z }; return { ok: true } }
  }
  hands.why = () => state.why ?? 'NO_ROUTE'
  const buildWalk = () => async target => {
    state.builds.push(target)
    if (!build) return { ok: false, code: 'NO_BUILD_ROUTE' }
    state.feet = { x: target.x, y: target.y, z: target.z }
    return { ok: true, code: 'BUILD_ROUTE_DONE' }
  }
  const ctx = {
    buildWalk, shared: {}, hands, getBlock: w.getBlock, getFeet: () => ({ x: state.feet.x + 0.5, y: state.feet.y, z: state.feet.z + 0.5 }), log: line => state.lines.push(line),
    runtime: { raw: () => ({ health: state.health, hunger: state.hunger }) },
    operations: { food: { preview: () => ({ ready: state.hunger < 20 }), eat: async () => { state.eaten++; state.hunger = 20 }, snapshot: () => ({ hunger: state.hunger }) } }
  }
  return { ctx, state, at: () => ({ ...state.feet }) }
}
const blazeAt = (x, y, z) => ({ entityType: 'minecraft:blaze', runtimeId: '9', position: { x, y, z } })
const rodAt = (x, y, z, id = '70') => ({ name: 'minecraft:blaze_rod', runtimeId: id, position: { x, y, z } })

test('the pit is planned in the column next to the spawner nearest the Bot, with three solid blocks and closed walls', () => {
  const w = world()
  const from = { x: 1993, y: 67, z: 2114 }
  assert.deepEqual(post.site(w.getBlock, SPAWNER, from), { x: 1993, y: 67, z: 2115 })
  // Not the spawner's own column, and never farther than two cells from it.
  for (const at of [{ x: 1995, y: 67, z: 2117 }, { x: 2005, y: 67, z: 2117 }, { x: 1995, y: 67, z: 2100 }]) {
    const found = post.site(w.getBlock, SPAWNER, at)
    assert.ok(Math.max(Math.abs(found.x - SPAWNER.x), Math.abs(found.z - SPAWNER.z)) <= post.RING && (found.x !== SPAWNER.x || found.z !== SPAWNER.z))
  }
  // A gap in the wall two blocks down, or a column passed over, moves the pit.
  const gap = world({ open: [[1992, 65, 2115]] })
  assert.notDeepEqual(post.site(gap.getBlock, SPAWNER, from), { x: 1993, y: 67, z: 2115 })
  assert.notDeepEqual(post.site(w.getBlock, SPAWNER, from, ['1993,2115']), { x: 1993, y: 67, z: 2115 })
  // Nothing solid to dig into: no place.
  const thin = world({ open: Array.from({ length: 49 }, (_, i) => [SPAWNER.x - 3 + i % 7, 64, SPAWNER.z - 3 + Math.floor(i / 7)]) })
  assert.equal(post.site(thin.getBlock, SPAWNER, from), null)
})

const TOP = { x: 1993, y: 67, z: 2115 }, BOTTOM = { x: 1993, y: 64, z: 2115 }
const LID = [1993, 66, 2115], DOOR = [1994, 65, 2115], OVER = [1994, 66, 2115], LIP = [1995, 66, 2115], EXIT = { x: 1996, y: 67, z: 2115 }
const solid = (w, c) => w.getBlock(...c).boundingBox === 'block'
// Dug in at TOP and the stair cut (two steps at full health).
async function dugIn (options = {}) {
  const w = world(options.world), b = bot(w, TOP, options.bot), nether = { blazeSpawner: SPAWNER }
  await post.step(b.ctx, nether, b.at(), { now: 1000 })
  await post.step(b.ctx, nether, b.at(), { now: 2500 })
  return { w, b, nether, now: 2500 }
}

test('near the spawner the Bot walks to the pit, digs in under a lid, and at health 16 cuts a stair of three blocks up to the platform', async () => {
  const w = world(), b = bot(w, { x: 1990, y: 67, z: 2114 }, { health: 14, hunger: 17 })
  const nether = { blazeSpawner: SPAWNER }
  let now = 1000
  // Farther than NEAR_M: the hunt as before.
  assert.equal(await post.step(b.ctx, nether, { x: 1977, y: 70, z: 2112 }, { now }), null)
  let out = await post.step(b.ctx, nether, b.at(), { now })
  assert.match(out.reason, /穴を掘れる場所（1993, 67, 2115）へ行きます/)
  assert.deepEqual(b.at(), TOP)
  // A blaze about: the fight on the platform goes first and nothing is dug (live 2026-12-10 05:07: every dig under
  // fire was refused, the hand being the fight's, and the post held the hunt's step until the Bot died).
  assert.equal(await post.step(b.ctx, nether, b.at(), { now: now += 1500, blazes: [blazeAt(1996.5, 68, 2118.5)] }), null)
  assert.equal(b.state.digs, 0)
  assert.equal(b.ctx.shared.gateRetreat, undefined)
  // The lull: three blocks, each the one under the feet, by the long trip's rule for a covered pit (its allowance
  // set first), the fight standing down so that the pickaxe stays in the hand.
  out = await post.step(b.ctx, nether, b.at(), { now: now += 1500 })
  assert.equal(b.state.digs, 3)
  assert.equal(b.state.allowed, true)
  assert.ok(b.ctx.shared.gateRetreat.until > Date.now())
  assert.deepEqual(b.at(), BOTTOM)
  assert.match(b.state.lines.at(-1), /ブレイズのスポナー（1995, 67, 2117）の横（1993, 67, 2115）に深さ 3 の穴を掘って入りました（ふたあり）/)
  assert.equal(post.inside(b.ctx, nether, b.at()), true)
  // Health 14 under the lid: a meal, and the pit stays shut.
  out = await post.step(b.ctx, nether, b.at(), { now: now += 1500 })
  assert.match(out.reason, /閉じたまま、体力が 16 に戻るのを待ちます/)
  assert.equal(b.state.eaten, 1)
  b.state.health = 18
  out = await post.step(b.ctx, nether, b.at(), { now: now += 1500 })
  assert.match(out.reason, /階段を掘りました/)
  assert.deepEqual(nether.blazePost.dir, [1, 0])
  assert.deepEqual(post.stairOf(nether.blazePost).exit, EXIT)
  for (const c of [DOOR, OVER, LIP]) assert.equal(solid(w, c), false)
  assert.equal(solid(w, LID), true)
  assert.match(b.state.lines.at(-1), /足場（1996, 67, 2115）へ上がる 3 段の階段を掘りました/)
  out = await post.step(b.ctx, nether, b.at(), { now: now += 1500, blazes: [blazeAt(1994.5, 65, 2115.5)] })
  assert.match(out.reason, /穴の底で、剣の届くところへ来るブレイズを待ちます/)
  assert.equal(b.state.walks.length, 1)
  assert.ok(b.ctx.shared.netherBlazePost.inside)
})

test('at health 12 or less the pit is shut, from the hunt and from the wait for health; unfed, the wait is not taken there', async () => {
  const { w, b, nether } = await dugIn()
  let now = 4000
  nether.returning = 'supplies'
  b.state.health = 11.9
  const out = await post.step(b.ctx, nether, b.at(), { now, blazes: [blazeAt(1994.5, 65, 2115.5)] })
  assert.match(out.reason, /穴を閉じて、体力の回復を待ちます/)
  assert.equal(solid(w, DOOR), true)
  assert.equal(solid(w, LID), true)
  // The wait for health: the door open again meanwhile, it is shut, a meal is eaten, the walk to the gate is let go.
  w.blocks.delete(k(...DOOR))
  b.state.hunger = 15
  const healed = await post.heal(b.ctx, nether, b.ctx.getFeet(), { now: now += 1500 })
  assert.deepEqual(healed, { phase: 'recovering', reason: 'ブレイズのスポナーの横の穴を閉じて、体力の回復を待ちます。' })
  assert.equal(solid(w, DOOR), true)
  assert.equal(b.state.eaten, 1)
  assert.equal(nether.returning, null)
  assert.match(b.state.lines.at(-1), /ゲートへは戻らず、ブレイズのスポナー横の穴（1993, 67, 2115）を閉じて回復を待ちます/)
  // Nothing to eat and a hunger that does not regenerate: the gate, as before.
  b.ctx.operations.food.preview = () => ({ ready: false })
  b.state.hunger = 10
  assert.equal(await post.heal(b.ctx, nether, b.ctx.getFeet(), { now: now += 1500 }), null)
  // …and the hunt opens the door rather than wait for a health that cannot come back, once the shut has had its time.
  b.state.health = 14
  assert.match((await post.step(b.ctx, nether, b.at(), { now: now += 1500 })).reason, /穴を閉じたばかりのため、あと 1[0-5] 秒はそのまま待ちます/)
  const open = await post.step(b.ctx, nether, b.at(), { now: now += post.LID_HOLD_MS })
  assert.match(open.reason, /出入口を開けて/)
  assert.equal(solid(w, DOOR), false)
  assert.equal(solid(w, LID), true)
})

test('hurt on the platform near the spawner, the wait for health goes into the pit, not to the gate', async () => {
  const w = world(), b = bot(w, { x: 1991, y: 67, z: 2114 }, { health: 9, hunger: 19 })
  const nether = { blazeSpawner: SPAWNER, returning: 'supplies' }
  let now = 5000
  let out = await post.heal(b.ctx, nether, b.ctx.getFeet(), { now })
  assert.equal(out.phase, 'recovering')
  assert.match(out.reason, /穴を掘れる場所/)
  assert.equal(nether.returning, null)
  await post.heal(b.ctx, nether, b.ctx.getFeet(), { now: now += 1500 })
  assert.deepEqual(b.at(), BOTTOM)
  out = await post.heal(b.ctx, nether, b.ctx.getFeet(), { now: now += 1500 })
  assert.match(out.reason, /穴を閉じて、体力の回復を待ちます/)
  // Asked first for a pit that stands only (the tunnel's refuge is asked between, dragon-heal.js): none yet, nothing;
  // one that stands is walked into.
  const first = bot(world(), { x: 1991, y: 67, z: 2114 }, { health: 9, hunger: 19 }), n1 = { blazeSpawner: SPAWNER }
  assert.equal(await post.heal(first.ctx, n1, first.ctx.getFeet(), { now: 5000, dig: false }), null)
  assert.equal(n1.blazePost, undefined)
  // Nor is one begun under fire, whoever asks.
  assert.equal(await post.heal(first.ctx, n1, first.ctx.getFeet(), { now: 5000, blazes: [blazeAt(1996.5, 68, 2118.5)] }), null)
  assert.equal(n1.blazePost, undefined)
  const d = await dugIn()
  await post.leave(d.b.ctx, d.nether, d.b.at(), '試験のため')
  assert.deepEqual(d.b.at(), EXIT)
  delete d.b.ctx.shared.gateRetreat
  assert.match((await post.heal(d.b.ctx, d.nether, d.b.ctx.getFeet(), { now: 9000, dig: false, blazes: [blazeAt(1996.5, 68, 2118.5)] })).reason, /穴（1993, 64, 2115）へ入ります/)
  assert.deepEqual(d.b.at(), BOTTOM)
  assert.ok(d.b.ctx.shared.gateRetreat.until > Date.now(), 'the fight stands down for the walk in')
  // Far from the spawner the post has nothing to say.
  const far = bot(world(), { x: 1960, y: 67, z: 2100 }, { health: 9 })
  assert.equal(await post.heal(far.ctx, { blazeSpawner: SPAWNER }, far.ctx.getFeet(), { now }), null)
  assert.equal(await post.heal(far.ctx, {}, far.ctx.getFeet(), { now }), null)
})

test('with the pit standing the fight on the platform goes on; hurt, the Bot walks down the stair and shuts the pit behind it', async () => {
  const { w, b, nether } = await dugIn()
  let now = 4000
  const blazes = [blazeAt(1998.5, 68, 2119.5)]
  // Blazes about that do not come to the door for 20 s: out to them, by the stair (the lid mined for the step up).
  for (let t = 0; t < 12; t++) assert.match((await post.step(b.ctx, nether, b.at(), { now: now += 1500, blazes })).reason, /穴の底で/)
  let out = await post.step(b.ctx, nether, b.at(), { now: now += 3000, blazes })
  assert.match(out.reason, /穴へ来ないブレイズを倒しに、穴から上がります/)
  assert.match(b.state.lines.at(-1), /20 秒待ってもブレイズ（1 体・いちばん近いもの \d+m）が剣の届くところへ来ないので倒しに行くため、ブレイズのスポナー横の穴（1993, 67, 2115）から上がります/)
  assert.deepEqual(b.at(), EXIT)
  assert.equal(solid(w, LID), false)
  assert.equal(b.state.pillars, 0)
  // Outside with blazes about: the hunt as before.
  assert.equal(await post.step(b.ctx, nether, b.at(), { now: now += 1500, blazes }), null)
  // Hurt: the wait for health walks in (no dig), lays the lid, then shuts the door.
  b.state.health = 11
  out = await post.heal(b.ctx, nether, b.ctx.getFeet(), { now: now += 1500 })
  assert.match(out.reason, /穴（1993, 64, 2115）へ入ります/)
  assert.deepEqual(b.at(), BOTTOM)
  assert.equal(b.state.digs, 3)
  assert.equal(solid(w, LID), true)
  out = await post.heal(b.ctx, nether, b.ctx.getFeet(), { now: now += 1500 })
  assert.equal(solid(w, DOOR), true)
  // No blaze about: the Bot waits in the pit, not on the platform.
  const { b: idle, nether: n2 } = await dugIn()
  await post.leave(idle.ctx, n2, idle.at(), 'テスト')
  assert.deepEqual(idle.at(), EXIT)
  out = await post.step(idle.ctx, n2, idle.at(), { now: 9000 })
  assert.match(out.reason, /穴（1993, 64, 2115）へ入ります/)
  assert.deepEqual(idle.at(), BOTTOM)
})

test('a pit left shut by a death is opened from the stair\'s upper step, then walked into', async () => {
  const { w, b, nether } = await dugIn()
  // Shut, then the Bot is back on the platform (a respawn).
  b.state.health = 5
  await post.step(b.ctx, nether, b.at(), { now: 4000 })
  assert.equal(solid(w, DOOR) && solid(w, LID), true)
  b.state.feet = { x: 1997, y: 67, z: 2114 }
  b.state.health = 20
  let out = await post.step(b.ctx, nether, b.at(), { now: 5000 })
  assert.match(out.reason, /入口を開けます/)
  assert.deepEqual(b.at(), { x: 1995, y: 66, z: 2115 })
  assert.equal(solid(w, DOOR) || solid(w, LID), false)
  out = await post.step(b.ctx, nether, b.at(), { now: 6500 })
  assert.deepEqual(b.at(), BOTTOM)
  assert.equal(solid(w, LID), true)
  assert.equal(b.state.digs, 3)
})

test('a rod lying outside takes the Bot up the stair for 15 s at most, then it walks in again', async () => {
  const { w, b, nether } = await dugIn()
  let now = 4000
  const rods = [rodAt(1994.5, 67, 2114.5)]
  // A blaze at the sword first.
  let out = await post.step(b.ctx, nether, b.at(), { now: now += 1500, rods, blazes: [blazeAt(1994.5, 65.2, 2115.5)] })
  assert.match(out.reason, /穴の底で/)
  out = await post.step(b.ctx, nether, b.at(), { now: now += 1500, rods })
  assert.match(out.reason, /ブレイズロッドを拾いに、穴から上がります/)
  assert.deepEqual(b.at(), EXIT)
  assert.match(b.state.lines.at(-1), /落ちているブレイズロッドを拾うため、ブレイズのスポナー横の穴（1993, 67, 2115）から上がります/)
  // Outside: the hunt's own walk to the drop…
  assert.equal(await post.step(b.ctx, nether, b.at(), { now: now += 1500, rods }), null)
  assert.equal(await post.step(b.ctx, nether, b.at(), { now: now += 10000, rods }), null)
  // …and a rod that is not had after 15 s holds the Bot no longer: in again.
  out = await post.step(b.ctx, nether, b.at(), { now: now += 5000, rods })
  assert.deepEqual(b.at(), BOTTOM)
  assert.equal(b.state.digs, 3)
  // That rod does not take it up a second time.
  out = await post.step(b.ctx, nether, b.at(), { now: now += 1500, rods })
  assert.match(out.reason, /穴の底で/)
  assert.equal(solid(w, LID), true)
})

test('no blaze received for the spawner\'s four minutes: the Bot comes up and the hunt looks elsewhere', async () => {
  const { b, nether } = await dugIn()
  let now = 4000
  await post.step(b.ctx, nether, b.at(), { now })
  let out = await post.step(b.ctx, nether, b.at(), { now: now += 4 * 60000 })
  assert.match(out.reason, /穴から上がります/)
  assert.ok(b.ctx.shared.netherSpawnerWait.restUntil > now)
  await post.step(b.ctx, nether, b.at(), { now: now += 1500 })
  assert.deepEqual(b.at(), EXIT)
  assert.equal(await post.step(b.ctx, nether, b.at(), { now: now += 1500 }), null)
})

test('the walk back to the gate begins with the way out of the pit; outside it there is nothing to leave', async () => {
  const w = world(), b = bot(w, TOP)
  const nether = { blazeSpawner: SPAWNER }
  assert.equal(await post.leave(b.ctx, nether, b.at(), 'ゲートへ戻るため'), null)
  // Before a stair is cut: the lid mined, three pillar steps.
  await post.step(b.ctx, nether, b.at(), { now: 1000 })
  assert.equal(solid(w, LID), true)
  assert.equal(await post.leave(b.ctx, nether, b.at(), 'ゲートへ戻るため'), true)
  assert.deepEqual(b.at(), TOP)
  assert.equal(b.state.pillars, 3)
  assert.equal(post.inside(b.ctx, nether, b.at()), false)
  assert.equal(b.ctx.shared.netherBlazePost.inside, undefined)
  // With the stair: a walk. A walk refused twice falls back to the pillar, and the filled pit's stair is forgotten.
  const cut = await dugIn()
  assert.equal(await post.leave(cut.b.ctx, cut.nether, cut.b.at(), 'ゲートへ戻るため'), true)
  assert.deepEqual(cut.b.at(), EXIT)
  const shut = await dugIn({ bot: { walk: false } })
  assert.equal(await post.leave(shut.b.ctx, shut.nether, shut.b.at(), 'ゲートへ戻るため'), false)
  assert.equal(await post.leave(shut.b.ctx, shut.nether, shut.b.at(), 'ゲートへ戻るため'), false)
  assert.equal(await post.leave(shut.b.ctx, shut.nether, shut.b.at(), 'ゲートへ戻るため'), true)
  assert.deepEqual(shut.b.at(), TOP)
  assert.equal(shut.nether.blazePost.dir, undefined)
  // A pillar step that fails three times gives the pit up to the ordinary ways out of a hole.
  const stuck = bot(world(), TOP)
  const n2 = { blazeSpawner: SPAWNER }
  await post.step(stuck.ctx, n2, stuck.at(), { now: 1000 })
  stuck.ctx.hands.pillar = async () => ({ ok: false, reason: 'ASCENT_POSITION_UNCONFIRMED' })
  for (let i = 0; i < post.LEAVE_TRIES; i++) assert.equal(await post.leave(stuck.ctx, n2, stuck.at(), 'ゲートへ戻るため'), false)
  assert.equal(n2.blazePost, undefined)
  assert.equal(stuck.state.lines.filter(line => /柱を積めませんでした/.test(line)).length, 1)
})

test('where no stair can be cut the lid is the door and the way out is the pillar step', async () => {
  const fences = [[1996, 67, 2115, 'minecraft:nether_brick_fence'], [1993, 67, 2118, 'minecraft:nether_brick_fence']]
  const { w, b, nether } = await dugIn({ world: { set: fences } })
  assert.equal(nether.blazePost.dir, null)
  assert.match(b.state.lines.at(-1), /階段を掘れないため（掘れる向きがありません）、ふたを出入口にします/)
  // The lid was mined at that step (health 20): the pit is open at its top.
  assert.equal(solid(w, LID), false)
  assert.match((await post.step(b.ctx, nether, b.at(), { now: 4000 })).reason, /穴の底で/)
  b.state.health = 10
  await post.step(b.ctx, nether, b.at(), { now: 5500 })
  assert.equal(solid(w, LID), true)
  assert.equal(await post.leave(b.ctx, nether, b.at(), 'ゲートへ戻るため'), true)
  assert.equal(b.state.pillars, 3)
  assert.deepEqual(b.at(), TOP)
})

test('where no walk leads to the pit the route that digs, stacks and drops is taken: the approach comes in three above the platform', async () => {
  // Live 2026-12-10 05:05:44 JST: from (1991, 70, 2114) on the approach's own floor, 「No safe route found」 to the top.
  const w = world(), b = bot(w, { x: 1991, y: 70, z: 2114 }, { walk: false, build: true })
  const nether = { blazeSpawner: SPAWNER }
  const out = await post.step(b.ctx, nether, b.at(), { now: 1000 })
  assert.match(out.reason, /穴を掘れる場所（1993, 67, 2115）へ行きます/)
  assert.deepEqual(b.state.builds, [{ x: 1993, y: 67, z: 2115 }])
  assert.deepEqual(b.at(), TOP)
  assert.equal(b.state.lines.length, 0)
  await post.step(b.ctx, nether, b.at(), { now: 2500 })
  assert.deepEqual(b.at(), BOTTOM)
  // A pit that stands, from up there: to the stair's head by that route, then down the stair by a walk.
  const d = await dugIn()
  await post.leave(d.b.ctx, d.nether, d.b.at(), '試験のため')
  d.b.state.feet = { x: 1991, y: 70, z: 2114 }
  const plain = d.b.ctx.hands.walk
  d.b.ctx.hands.walk = async to => d.b.state.feet.y === 70 ? false : plain(to)
  d.b.ctx.buildWalk = () => async target => { d.b.state.feet = { ...target }; return { ok: true } }
  await post.step(d.b.ctx, d.nether, d.b.at(), { now: 20000 })
  assert.deepEqual(d.b.at(), EXIT)
  await post.step(d.b.ctx, d.nether, d.b.at(), { now: 21500 })
  assert.deepEqual(d.b.at(), BOTTOM)
})

test('a column that cannot be reached (two tries, the post resting 8 s after each) or dug (four, three seconds apart) is passed over for ten minutes; with none left the post rests a minute', async () => {
  const w = world(), b = bot(w, { x: 1990, y: 67, z: 2114 }, { walk: false })
  const nether = { blazeSpawner: SPAWNER }
  let now = 1000
  // Neither a walk nor a built route: said with its reason, and the post rests 8 s (the hunt fights meanwhile).
  assert.match((await post.step(b.ctx, nether, b.at(), { now })).reason, /穴を掘れる場所（1993, 67, 2115）へ行きます/)
  assert.match(b.state.lines.at(-1), /穴の場所（1993, 67, 2115）へ行けません（1\/2 回目・NO_ROUTE）/)
  assert.equal(await post.step(b.ctx, nether, b.at(), { now: now + 4000 }), null)
  assert.equal(await post.heal(b.ctx, nether, b.ctx.getFeet(), { now: now + 4000 }), null)
  assert.equal(b.state.walks.length, 1)
  assert.equal(b.state.builds.length, 1)
  // The second time the column is passed over, and the post rests a minute: the next column has the same way.
  // A refused way gives the fight its turn back at once (fight-yield.js): no walk, and no sword, was three deaths.
  b.ctx.shared.gateRetreat = { until: Date.now() + 6000 }
  await post.step(b.ctx, nether, b.at(), { now: now += post.APPROACH_MS + 500 })
  assert.equal(b.ctx.shared.gateRetreat, undefined)
  assert.deepEqual(b.ctx.shared.netherBlazePost.skip, [{ column: '1993,2115', until: now + post.SKIP_MS }])
  assert.match(b.state.lines.at(-1), /穴の場所（1993, 67, 2115）は 2 回使えなかったため、10 分は別の場所にします（NO_ROUTE）/)
  assert.equal(await post.step(b.ctx, nether, b.at(), { now: now + 30000 }), null)
  assert.equal(b.state.walks.length, 2)
  const next = await post.step(b.ctx, nether, b.at(), { now: now += post.REST_MS + 500 })
  assert.notEqual(nether.blazePost.x + ',' + nether.blazePost.z, '1993,2115')
  assert.match(next.reason, /穴を掘れる場所/)
  // Ten minutes on the column is a place again.
  assert.deepEqual(post.site(w.getBlock, SPAWNER, b.at(), []), { x: 1993, y: 67, z: 2115 })
  const later = bot(world(), { x: 1990, y: 67, z: 2114 }), n4 = { blazeSpawner: SPAWNER }
  later.ctx.shared.netherBlazePost = { skip: [{ column: '1993,2115', until: 5000 }, '1993,2116'], tries: {}, rods: {} }
  await post.step(later.ctx, n4, later.at(), { now: 4000 })
  assert.notEqual(n4.blazePost.x + ',' + n4.blazePost.z, '1993,2115')
  delete n4.blazePost
  later.state.feet = { x: 1990, y: 67, z: 2114 }
  await post.step(later.ctx, n4, later.at(), { now: 6000 })
  assert.equal(n4.blazePost.x + ',' + n4.blazePost.z, '1993,2115')
  assert.deepEqual(later.ctx.shared.netherBlazePost.skip, [])
  // A dig a fight cut short goes on from the depth reached…
  const cutShort = bot(world(), TOP, { dig: 'half' })
  const n1 = { blazeSpawner: SPAWNER }
  assert.match((await post.step(cutShort.ctx, n1, cutShort.at(), { now: 1000 })).reason, /穴を掘っています/)
  assert.equal(cutShort.at().y, 66)
  cutShort.state.digs = -9 // the hand is free again
  assert.match((await post.step(cutShort.ctx, n1, cutShort.at(), { now: 2500 })).reason, /掘った穴に入りました/)
  assert.deepEqual(cutShort.at(), BOTTOM)
  // …and one that gets no deeper is counted once in three seconds (a fight holds the hand for seconds at a time);
  // the fourth time the Bot goes up by the pillar step and the column is passed over.
  const half = bot(world(), TOP, { dig: 'half' })
  const n2 = { blazeSpawner: SPAWNER }
  await post.step(half.ctx, n2, half.at(), { now: 1000 })
  assert.equal(half.at().y, 66)
  let at = 1000
  for (const [gap, tries] of [[1500, 1], [500, 1], [3000, 2], [3000, 3]]) {
    assert.match((await post.step(half.ctx, n2, half.at(), { now: at += gap })).reason, /掘り直します/)
    assert.equal(half.at().y, 66)
    assert.equal(half.ctx.shared.netherBlazePost.tries['1993,2115'], tries)
  }
  assert.match((await post.step(half.ctx, n2, half.at(), { now: at += 3000 })).reason, /掘り直します/)
  assert.equal(half.at().y, 67)
  assert.deepEqual(half.ctx.shared.netherBlazePost.skip, [{ column: '1993,2115', until: at + post.SKIP_MS }])
  assert.match(half.state.lines.at(-1), /4 回使えなかったため、10 分は別の場所にします（MINE_STOPPED:WEAPON_CHANGED）/)
  // A wall of the column gone since it was chosen (lava behind it could be next): not dug.
  const holed = bot(world({ open: [[1992, 65, 2115]] }), TOP), n5 = { blazeSpawner: SPAWNER, blazePost: { ...TOP, spawner: '1995,67,2117' } }
  assert.match((await post.step(holed.ctx, n5, holed.at(), { now: 1000 })).reason, /穴を掘っています/)
  assert.equal(holed.at().y, 66)
  assert.match((await post.step(holed.ctx, n5, holed.at(), { now: 2500 })).reason, /掘り直します/)
  assert.equal(holed.state.digs, 1)
  assert.match(holed.state.lines.at(-1), /穴の場所（1993, 67, 2115）を足元 Y66 から掘り進められません（1\/4 回目・OPEN_WALL）/)
  // Every column passed over: one line, a minute of the hunt as before.
  const none = bot(world({ open: Array.from({ length: 49 }, (_, i) => [SPAWNER.x - 3 + i % 7, 64, SPAWNER.z - 3 + Math.floor(i / 7)]) }), TOP)
  const n3 = { blazeSpawner: SPAWNER }
  assert.equal(await post.step(none.ctx, n3, none.at(), { now: 1000 }), null)
  // The line says why, column by column: here the brick under the platform is two thick over air.
  assert.match(none.state.lines.at(-1), /の横に、深さ 3 の穴を掘れる場所がありません（調べた列 24・NOT_DIGGABLE:air 24）。60 秒はこれまでどおりスポナーのそばで待ちます/)
  assert.equal(post.siteWhy(world().getBlock, SPAWNER, ['1993,2115']), 'READY 23、PASSED_OVER 1')
  assert.equal(await post.step(none.ctx, n3, none.at(), { now: 30000 }), null)
  assert.equal(none.state.lines.length, 1)
})

test('shot from out of the sword\'s reach the pit is shut for 15 s; a block the cover laid in the door is kept as long', async () => {
  const { w, b, nether } = await dugIn()
  let now = 100000
  const high = [blazeAt(1996.5, 71, 2115.5)]
  await post.step(b.ctx, nether, b.at(), { now })
  await post.step(b.ctx, nether, b.at(), { now: now += 500, blazes: high })
  // Hit by the blaze at its door: the fight's, the door stays open.
  b.ctx.shared.travelLastDamageAt = now
  let out = await post.step(b.ctx, nether, b.at(), { now: now += 500, blazes: [blazeAt(1994.5, 65.1, 2115.5)] })
  assert.match(out.reason, /穴の底で/)
  // Hit by the one above: shut.
  b.ctx.shared.travelLastDamageAt = now
  out = await post.step(b.ctx, nether, b.at(), { now: now += 500, blazes: high })
  assert.match(out.reason, /剣の届かないところから撃たれているため、穴を閉じます/)
  assert.equal(solid(w, DOOR), true)
  out = await post.step(b.ctx, nether, b.at(), { now: now += 5000, blazes: high })
  assert.match(out.reason, /あと 10 秒はそのまま待ちます/)
  out = await post.step(b.ctx, nether, b.at(), { now: now += post.LID_HOLD_MS, blazes: high })
  assert.match(out.reason, /出入口を開けて/)
  assert.equal(solid(w, DOOR), false)
  // The cover from an archer lays a block in the open door: not mined at the next step.
  await post.step(b.ctx, nether, b.at(), { now: now += 1500, blazes: high })
  w.blocks.set(k(...DOOR), 'minecraft:netherrack')
  out = await post.step(b.ctx, nether, b.at(), { now: now += 1500, blazes: high })
  assert.match(out.reason, /あと 15 秒はそのまま待ちます/)
  assert.equal(solid(w, DOOR), true)
})

// The real mining rule (actions/mining.js), not the fake hands above: the platform is nether brick, which the hands'
// own `descend` (`pillar_descent`: dirt and cobblestone alone) refuses. The post names the block under the feet the
// way the long trip's covered pit does, and only while the allowance it sets runs.
test('the mining rule takes the nether brick under the feet as the post names it, and only under the allowance', t => {
  const { createMining } = require('../src/actions/mining')
  const pick = { slot: 0, name: 'minecraft:stone_pickaxe', count: 1, networkId: 1, metadata: 0, stackId: 7, durability: { remaining: 100, max: 131 } }
  const state = { phase: 'spawned', profile: 'bot', realm: { id: '42' }, connectionId: 'connection', startedAt: '2026-11-05T01:30:00.000Z', runtimeEntityId: '41', dimension: 'nether', lifecycle: { deathId: 3 }, gameMode: 'survival', health: 20, hunger: 20, position: { x: TOP.x + 0.5, y: TOP.y + 1.62, z: TOP.z + 0.5 }, inventory: { known: true, items: [pick] }, heldItem: pick, selectedSlot: 0, onGround: true }
  const w = world()
  const getBlock = (x, y, z) => { const b = w.getBlock(x, y, z); return { ...b, position: { x, y, z }, runtimeId: b.boundingBox === 'block' ? 5 : 0, properties: {}, extra: [] } }
  const input = { lookAt () {}, start () {}, stop () {}, sendAction () {}, stats: () => ({ running: false }) }
  const shared = {}
  const mining = createMining({ getState: () => state, world: { getBlock }, getInput: () => input, travelDownAllowance: () => Date.now() < (shared.travelDownUntil ?? 0) })
  t.after(() => mining.stop('cleanup'))
  const under = { x: LID[0], y: LID[1], z: LID[2], accessPreparation: 'travel_down' }
  assert.match(String(mining.preview([under]).errors?.[0] ?? ''), /only during long travel/)
  assert.throws(() => mining.preview([{ ...under, accessPreparation: 'pillar_descent', expectedName: 'minecraft:nether_brick' }]), /Pillar descent mines only the dirt/)
  shared.travelDownUntil = Date.now() + 40000
  assert.equal(mining.preview([under]).ready, true)
})
