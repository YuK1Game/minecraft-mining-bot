'use strict'

// The site search of the planned branch mine, joined: the actual nextMine, planner, survey, Host World,
// terrain requester, observation walk and mine ports (helpers/branch-mine-observation-world.js).
// Stand-ins: the peer's terrain and position receipts, and the long trip (ctx.travelTo). The trip here moves
// the pose and has the peer announce the columns around the new place, which is what arriving does.
//
// Live 2026-11-22 17:50 JST - 2026-11-23 06:53 JST: 17 centres, 8 rejected, 9 deferred as unreceivable from
// where the Bot stood, then MINE_OBSERVATION_EXHAUSTED for thirteen hours. Nothing moved the Bot.
const test = require('node:test'), assert = require('node:assert/strict')
const { observationWorld } = require('./helpers/branch-mine-observation-world')
const { nextMine, originAt } = require('../src/modes/mining/mine-sites')
const { createMineGeometry } = require('../src/modes/mining/mine-geometry')
const { mineWorldScope } = require('../src/modes/mining/mine-state')
const { MAX_VISITS } = require('../src/modes/mining/mine-site-visit')

const tick = async f => { f.advance(10000); return nextMine(f.ctx, 'raw_iron', 1) }
// No level walk leaves the home: the frontier around the feet is stone or unreceived.
const walled = f => { for (const [x, z] of [[1, 0], [0, 1], [0, -1]]) f.put({ x, y: 64, z }, 'stone') }
const spend = async (f, limit = 80) => { let out; for (let i = 0; i < limit; i++) { out = await tick(f); if (out.branch || /EXHAUSTED|SITE_VISIT/.test(out.result?.code ?? '')) break } return out }

function trips (f, { arrive = () => true } = {}) {
  const made = [], logs = []
  f.ctx.log = line => logs.push(line)
  f.ctx.travelTo = async ({ destination }) => {
    made.push({ ...destination })
    if (!arrive(destination)) return { phase: 'failed', reason: 'CHUNK_TRAVEL_NO_ROUTE', ended: 'finished' }
    f.receiveSite(Math.floor(destination.x / 16), Math.floor(destination.z / 16))
    // The long trip counts 20 m as arrived.
    f.setFeet({ x: destination.x + 12.5, y: 64, z: destination.z + 0.5 })
    return { phase: 'arrived', ended: 'finished' }
  }
  return { made, logs }
}

test('without a way to go there, a spent search stays spent (the live state)', async () => {
  const f = observationWorld({ index: 0 }); walled(f)
  const out = await spend(f)
  assert.equal(out.result.code, 'MINE_OBSERVATION_EXHAUSTED')
  const search = f.ctx.memory.early.mine.search
  assert.equal(search.index, 9); assert.ok(Object.keys(search.deferred).length >= 8)
  for (let i = 0; i < 4; i++) assert.equal((await tick(f)).result.code, 'MINE_OBSERVATION_EXHAUSTED')
  assert.equal(f.walks.length, 0)
})

test('a spent search goes to the nearest deferred centre, receives it there and plans a real site', async () => {
  const f = observationWorld({ index: 0 }); walled(f)
  const { made, logs } = trips(f)
  let out
  for (let i = 0; i < 80; i++) { out = await tick(f); if (out.branch) break }
  assert.ok(out.branch, JSON.stringify(out.result))
  assert.deepEqual(made, [{ x: 48, z: 0 }], 'one trip, to the centre itself')
  assert.ok(out.branch.plan.site.anchor.x > 20, 'the site is at the visited centre')
  assert.ok(out.branch.plan.evaluation.availableTargetOre >= 1)
  assert.equal(f.ctx.memory.early.mine.search, undefined)
  assert.ok(logs.some(line => /採掘候補 2\/9 は、ここからは地形を受信できないため、その場所 \(48, 0\) へ行って調べます/.test(line)), logs.join('\n'))
  assert.ok(logs.some(line => /採掘候補 2\/9 の場所に着きました/.test(line)))
  assert.ok(logs.some(line => /採掘場を計画しました/.test(line)))
})

test('each deferred centre is visited once; trips that do not arrive end the search as before', async () => {
  const f = observationWorld({ index: 0 }); walled(f)
  const { made, logs } = trips(f, { arrive: () => false })
  let out
  for (let i = 0; i < 120; i++) { out = await tick(f); if (out.result?.code === 'MINE_OBSERVATION_EXHAUSTED') break }
  assert.equal(out.result.code, 'MINE_OBSERVATION_EXHAUSTED')
  const search = f.ctx.memory.early.mine.search, far = Object.keys(search.deferred).filter(index => Number(index) > 0)
  assert.equal(made.length, far.length * MAX_VISITS); assert.equal(new Set(made.map(p => `${p.x},${p.z}`)).size, made.length)
  assert.ok(far.every(index => search.visited[index] === MAX_VISITS))
  assert.ok(logs.some(line => /の場所へ着けませんでした（残り \d+m、CHUNK_TRAVEL_NO_ROUTE）/.test(line)))
  for (let i = 0; i < 6; i++) assert.equal((await tick(f)).result.code, 'MINE_OBSERVATION_EXHAUSTED')
  assert.equal(made.length, far.length * MAX_VISITS, 'no trip is repeated')
  assert.equal(f.walks.length, 0)
})

test('a centre that rejects after its visit leaves the next one its own visit', async () => {
  const f = observationWorld({ index: 0 }); walled(f)
  // The first visited place has no ore: its plan is rejected from received terrain. The second has ore.
  const made = [], logs = []
  f.ctx.log = line => logs.push(line)
  f.ctx.travelTo = async ({ destination }) => {
    made.push({ ...destination })
    const cx = Math.floor(destination.x / 16), cz = Math.floor(destination.z / 16)
    // The host asks for a view distance of 4 chunks (host.js), so the columns 4 chunks round the arrival are
    // announced; a 64-block site with its 8-block shift reaches 44 blocks from the centre.
    if (made.length === 1) { for (let x = cx - 4; x <= cx + 4; x++) for (let z = cz - 4; z <= cz + 4; z++) { f.announce(x, z); for (let y = 0; y <= 5; y++) f.section(x, y, z, y >= 4 ? 'air' : 'stone') } } else f.receiveSite(cx, cz)
    f.setFeet({ x: destination.x + 12.5, y: 64, z: destination.z + 0.5 })
    return { phase: 'arrived', ended: 'finished' }
  }
  let out
  for (let i = 0; i < 160; i++) { out = await tick(f); if (out.branch) break }
  assert.ok(out.branch, JSON.stringify(out.result) + '\n' + logs.join('\n'))
  assert.equal(made.length, 2); assert.notDeepEqual(made[0], made[1])
  assert.ok(logs.some(line => /採掘候補 2\/9: .*MINE_/.test(line)), 'the first centre is rejected with its reason')
})

test('a far centre is not walked toward eight steps at a time; it is deferred for its visit', async () => {
  const f = observationWorld({ index: 5 }) // (48, 48): 68 m from the home, open ground around the feet
  let out
  for (let i = 0; i < 12; i++) { out = await tick(f); if (f.ctx.memory.early.mine.search.deferred?.[5]) break }
  assert.ok(f.ctx.memory.early.mine.search.deferred?.[5], JSON.stringify(out.result))
  assert.equal(f.walks.length, 0)
})

test('a search saved at the end of the two inner rings continues into the outer rings', async () => {
  const f = observationWorld({ index: 17 }), mine = f.ctx.memory.early.mine
  mine.sites = [{ plan: createMineGeometry({ scope: mineWorldScope(f.current), anchor: { x: 0, z: 0 }, direction: 'east', surfaceY: 64, upperY: 48, width: 16, length: 16 }) }]
  mine.search.origin = { x: 0.5, y: 64, z: 0.5 }; mine.search.exhaustedRevision = 1; mine.search.entranceSurveyed = true
  f.receiveSite(9, 0) // (144, 0): the first centre of the third ring
  const out = await tick(f)
  assert.ok(out.branch, JSON.stringify(out.result))
  assert.ok(out.branch.plan.site.anchor.x > 110)
})

test('a centre whose own column is a pond takes its height from a column beside it', () => {
  const f = observationWorld(); f.receiveSite(3, 0)
  f.put({ x: 48, y: 63, z: 0 }, 'water')
  assert.deepEqual(originAt(f.ctx, 1, [], { x: 0.5, y: 64, z: 0.5 }).origin, { x: 52.5, y: 64, z: 0.5 })
  // Received and nowhere to stand in any of the columns: nothing to ask for, the centre is rejected.
  for (const r of [4, 8, 12]) for (const [x, z] of [[r, 0], [0, r], [-r, 0], [0, -r], [r, r], [-r, r], [-r, -r], [r, -r]]) f.put({ x: 48 + x, y: 63, z }, 'water')
  assert.deepEqual(originAt(f.ctx, 1, [], { x: 0.5, y: 64, z: 0.5 }), { unknown: [] })
})

// Live 2026-12-02 19:57-20:43 JST: the lower layer's probe cells lay 85-130 m south of the shaft, never received from
// the mine, and the search waited 45 minutes on 「下層の受信が変わるまで観測移動を繰り返しません」.
test('lower-layer cells too far to be received from the mine are visited once, over the middle of those still unknown', async () => {
  const { visitUnknownCells } = require('../src/modes/mining/mine-site-visit')
  const known = new Set()
  let feet = { x: 0, y: 64, z: 0 }
  const trips = []
  const cells = [{ x: 100, y: -56, z: 120 }, { x: 140, y: -56, z: 120 }, { x: 0, y: -56, z: 0 }]
  known.add('0,-56,0')
  const f = observationWorld({ index: 0 })
  const ctx = Object.assign(Object.create(Object.getPrototypeOf(f.ctx)), f.ctx, {
    getFeet: () => feet, getBlock: (x, y, z) => ({ known: known.has(`${x},${y},${z}`) }), log: () => {},
    travelTo: async ({ destination }) => { trips.push(destination); feet = { x: destination.x, y: 64, z: destination.z }; return { ok: true } },
    minePorts: { ...f.ctx.minePorts, observe: async ({ cells: asked }) => { observed.push(asked.length); known.add('100,-56,120'); known.add('140,-56,120'); return { status: 'completed' } } }
  })
  const branch = {}, observed = []
  const out = await visitUnknownCells(ctx, branch, cells)
  assert.equal(out.status, 'partial', JSON.stringify(out))
  assert.deepEqual(trips, [{ x: 120, z: 120 }])
  assert.deepEqual(out.progress, { unknownBefore: 2, unknownAfter: 0 })
  assert.deepEqual(observed, [2], 'the deep sections are asked for once there')
  feet = { x: 0, y: 64, z: 0 }; known.delete('100,-56,120'); known.delete('140,-56,120')
  assert.equal(await visitUnknownCells(ctx, branch, cells), null, 'one visit per place')
  assert.equal(trips.length, 1)
})

// Live 2026-12-02 21:00-21:41 JST: each 「立つ場所を変えます」 after a standstill made every deferred candidate ready again;
// they were deferred again one by one and the visit that brings a far centre's terrain never came.
test('a stand a few blocks over does not reopen the deferred candidates of a spent search', async () => {
  const f = observationWorld({ index: 0 }); walled(f)
  assert.equal((await spend(f)).result.code, 'MINE_OBSERVATION_EXHAUSTED')
  const feet = f.ctx.getFeet()
  f.setFeet({ x: feet.x + 1, y: feet.y, z: feet.z + 1 })
  for (let i = 0; i < 3; i++) assert.equal((await tick(f)).result.code, 'MINE_OBSERVATION_EXHAUSTED')
})

// Live 2026-12-02 21:48-21:59 JST: a deferred candidate taken up again for new evidence sent the search on from its
// index over all the deferred ones after it (index 22 back to 15, 31 deferred), and the visits never came.
test('a deferred candidate taken up again is one candidate: the search goes back to its end, not into a new sweep', async () => {
  const f = observationWorld({ index: 0 }); walled(f)
  assert.equal((await spend(f)).result.code, 'MINE_OBSERVATION_EXHAUSTED')
  const search = f.ctx.memory.early.mine.search, deferred = Object.keys(search.deferred).length
  for (let round = 0; round < 4; round++) {
    // The next chunk over and back: received ground on both sides.
    f.setFeet({ x: round % 2 ? 0.5 : 16.5, y: 64, z: 0.5 })
    const indices = []
    let out
    for (let i = 0; i < 40; i++) { out = await tick(f); indices.push(search.index); if (out.result?.code === 'MINE_OBSERVATION_EXHAUSTED') break }
    assert.equal(out.result.code, 'MINE_OBSERVATION_EXHAUSTED', `round ${round}: ${indices}`)
    for (let i = 1; i < indices.length; i++) if (indices[i] !== indices[i - 1]) assert.ok(indices[i] === 9 || indices[i - 1] === 9, `round ${round}: a sweep ${indices}`)
    assert.equal(Object.keys(search.deferred).length, deferred)
    if (round >= 2) assert.ok(indices.every(index => index === 9), `round ${round}: taken up again past its limit ${indices}`)
  }
})

// User 2026-12-02 22:57 JST (「両方ゆるめる」): a retired site keeps what it dug, not the surface over its whole box
// (live 2026-12-02 22:16-22:33 JST: entrances protected:true at (15349,80,11546), (15222,76,11577)).
test('a retired site keeps its corridors and shaft, not the surface over its box', () => {
  const { protectedByWorkings, protectedBySites } = require('../src/modes/mining/mine-sites')
  const scope = { profile: 'p', realmId: 'r', dimension: 'overworld' }
  const plan = createMineGeometry({ scope, anchor: { x: 0, z: 0 }, direction: 'south', surfaceY: 80, upperY: 32, width: 64, length: 64 })
  // A site that reached its level and dug three steps of it (what it dug: mine-kept.js).
  const sites = [{ plan, bounds: require('../src/modes/mining/mine-sites').footprint(plan), shaft: { depth: plan.shaft.bottomY, landings: { upper: true }, entry: true }, progress: { upper: { cursor: 3, confirmedSteps: 3 } } }]
  const kept = protectedByWorkings(sites, scope), box = protectedBySites(sites, scope)
  const middle = { x: -20, y: 80, z: 40 }
  assert.equal(box(middle), true, 'the old rule kept the surface')
  assert.equal(kept(middle), false)
  assert.equal(kept({ ...middle, y: 60 }), false, 'rock above the corridors')
  const main = plan.segments.find(s => s.kind === 'main'), cell = { ...main.from, y: main.from.y }
  assert.equal(kept(cell), true)
  const column = plan.shaft.columns[0]
  for (const y of [plan.shaft.bottomY, 60, plan.shaft.topY, plan.shaft.topY + 1]) assert.equal(kept({ ...column, y }), true)
})

// Live 2026-12-09 11:43-11:54 JST: candidates 80 m off at y -20, 48 cells all unknown; each was held 2-4 minutes on
// MINE_TERRAIN_REQUESTED until the stall release deferred it. The second unsent ask defers a far centre.
test('a far centre whose terrain does not come is deferred on its second unsent ask', async () => {
  const f = observationWorld({ index: 5 })
  let out
  for (let i = 0; i < 12; i++) { out = await tick(f); if (f.ctx.memory.early.mine.search.deferred?.[5]) break }
  const deferred = f.ctx.memory.early.mine.search.deferred?.[5]
  assert.ok(deferred, JSON.stringify(out.result))
  assert.ok(deferred.observation.attempts <= 2, `asked ${deferred.observation.attempts} times`)
  assert.equal(deferred.deferCode, 'MINE_OBSERVATION_DEFERRED')
  assert.equal(f.walks.length, 0)
})
