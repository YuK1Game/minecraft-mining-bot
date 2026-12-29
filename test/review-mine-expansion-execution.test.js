'use strict'

// Real planner -> controller -> shaft/navigation/lighting/chests. The local
// peer supplies received terrain, positions and consumed inventory, no Realm.
const test = require('node:test'), assert = require('node:assert/strict')
const { createMineWorld } = require('./helpers/branch-mine-world')
const { planMine } = require('../src/modes/mining/mine-plan')
const { createMineState } = require('../src/modes/mining/mine-state')
const { requestMine } = require('../src/modes/mining/mine-controller')
const { point } = require('../src/modes/mining/mine-geometry')
const { protectedBySites, compactSite } = require('../src/modes/mining/mine-sites')
const { revivable, nearest, nearerSite, reviveSite, SWITCH_M } = require('../src/modes/mining/mine-revive')
const held = (w, name) => w.items.filter(item => item.name === 'minecraft:' + name).reduce((n, item) => n + item.count, 0)

async function upper (t) {
  const w = createMineWorld(t), world = w.ctx.runtime.host().world
  let lowerReceived = false
  const getBlock = (x, y, z) => !lowerReceived && y < 46 ? { known: false } : w.getBlock(x, y, z)
  world.getBlock = getBlock; w.ctx.getBlock = getBlock
  // This execution peer has no announced lower columns until receiveLower;
  // it reports the zero-request state instead of claiming a dispatched scan.
  w.ctx.runtime.mineObserve = async () => require('../src/modes/return/return-result').blocked('MINE_TERRAIN_UNREQUESTABLE', { kind: 'position_changed' }, { evidence: { requested: 0, packets: 0, reason: 'unannounced_or_pending' } })
  for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) w.put({ x, y: 48, z }, 'iron_ore')
  const planned = await planMine({ world, getState: () => w.ctx.runtime.mineState(), origin: { x: 0.5, y: 70, z: 0.5 }, resource: 'raw_iron', targetCount: 100,
    width: 12, length: 12, searchRadius: 0, upperYs: [48], maxCandidates: 4 })
  assert.equal(planned.status, 'planned', JSON.stringify(planned))
  assert.equal(planned.plan.layers.length, 1)
  // The peer's pair registry follows the controller's saved plan, exactly as
  // a real server determines adjacent chests from the placed coordinates.
  for (const key of Object.keys(w.plan)) delete w.plan[key]
  Object.assign(w.plan, planned.plan)
  w.branch.progress = { upper: createMineState(w.plan, { layer: 'upper' }) }
  w.setFeet(w.plan.shaft.approach)
  const save = w.ctx.saveMine
  w.ctx.saveMine = async () => {
    if (w.branch.plan !== w.plan) {
      const current = w.branch.plan
      for (const key of Object.keys(w.plan)) delete w.plan[key]
      Object.assign(w.plan, structuredClone(current))
    }
    return save()
  }
  let out
  for (let i = 0; i < 65; i++) {
    out = await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 100 })
    assert.ok(['partial', 'completed'].includes(out.result?.status), JSON.stringify({ i, out, feet: w.feet(), shaft: w.branch.shaft, intent: w.branch.intent }))
    if (w.branch.lobbyReady?.upper && !w.branch.segmentTask) break
  }
  assert.ok(w.branch.lobbyReady?.upper, JSON.stringify(out))
  assert.ok(w.branch.storage?.pairs?.['upper:supply'])
  assert.ok(held(w, 'raw_iron') > 0)
  const delivered = await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: held(w, 'raw_iron') })
  assert.equal(delivered.done, true, JSON.stringify(delivered)); assert.equal(w.feet().y, 70)
  return { ...w, receiveLower: () => { lowerReceived = true; w.put({ x: 30, y: 40, z: 30 }, 'stone') } }
}

test('a short surveyed iron route at a second shaft beats hours of blind cuts and stays selected on revival', () => {
  const { createMineGeometry, extendMineGeometry, mineSteps } = require('../src/modes/mining/mine-geometry')
  const { selectedLayer } = require('../src/modes/mining/mine-layers')
  const scope = { profile: 'p', realmId: 'r', dimension: 'overworld' }
  function make (x) {
    const top = createMineGeometry({ scope, direction: 'east', anchor: { x, z: 0 }, surfaceY: 70, upperY: 48, lowerY: -44, width: 32, length: 32, progressive: true })
    const plan = extendMineGeometry(top, { lowerY: -56, stacked: true, resource: 'raw_iron' })
    const layer = plan.layers.at(-1)
    layer.resources = ['raw_iron']
    const progress = Object.fromEntries(plan.layers.map(l => [l.id, createMineState(plan, { layer: l.id })]))
    const route = mineSteps(plan, { layer: layer.id })
    const step = route.find(s => s.kind === 'branch')
    layer.oreRoute = { resource: 'raw_iron', ends: { [step.segmentId]: step.offset }, start: 0 }
    progress[layer.id].cursor = route.indexOf(step)
    return { plan, progress, shaft: { landings: { [layer.id]: true } } }
  }
  const far = make(150), local = make(0), home = local.plan.shaft.approach
  const id = far.plan.layers.at(-1).id
  local.progress[id].cursor++
  assert.equal(nearerSite([far], scope, home, local.plan, 'raw_iron', local), far)
  assert.equal(nearerSite([local], scope, home, far.plan, 'raw_iron', far), null)
  assert.equal(selectedLayer(reviveSite(far), 'raw_iron').id, id)
  far.progress[id].cursor++
  assert.equal(nearerSite([far], scope, home, local.plan, 'raw_iron', local), null)
})

test('a spent diamond survey preserves iron work and can resume its own cursor if the search runs out', async t => {
  const w = await upper(t)
  const { nextMine, retireMine, searchKey, MAX_SITES } = require('../src/modes/mining/mine-sites')
  const { scope } = require('../src/modes/mining/mine-common')
  const mine = w.ctx.memory.early.mine, branch = mine.branch
  const cursor = branch.progress.upper.cursor
  const { extendMineGeometry } = require('../src/modes/mining/mine-geometry')
  branch.plan = extendMineGeometry(branch.plan, { lowerY: -55 })
  branch.progress.lower = createMineState(branch.plan, { layer: 'lower' })
  branch.request = { resource: 'diamond', layer: 'lower', targetHeld: 8, requester: 'stronghold' }
  const out = await retireMine(w.ctx, branch, 'MINE_DIAMOND_SURVEY')
  assert.equal(out.code, 'MINE_SITE_RETIRED')
  const site = mine.sites[0]
  assert.equal(revivable(site, branch.plan.scope, 'diamond'), false)
  assert.equal(revivable(site, branch.plan.scope, 'raw_iron'), true)
  mine.search = { requestKey: searchKey('diamond', 8, scope(w.ctx)), index: MAX_SITES, entranceSurveyed: true }
  const resumed = await nextMine(w.ctx, 'diamond', 8)
  assert.equal(resumed.branch?.diamondSurveyed, true)
  assert.equal(resumed.branch.progress.upper.cursor, cursor)
  assert.deepEqual(resumed.branch.storage.pairs, branch.storage.pairs)
  assert.equal(mine.sites.length, 0)
  const old = compactSite(resumed.branch), fresh = structuredClone(old)
  delete fresh.diamondSurveyed
  fresh.plan.shaft.approach.x += SWITCH_M + 50
  const home = old.plan.shaft.approach, world = old.plan.scope
  assert.equal(nearerSite([fresh], world, home, old.plan, 'diamond', old), fresh)
  assert.equal(nearerSite([old], world, home, fresh.plan, 'diamond', fresh), null)
  assert.equal(nearerSite([old], world, home, fresh.plan, 'raw_iron', fresh), old)
  assert.equal(nearest([old, fresh], world, home, 'diamond')[0], fresh)
})

test('upper iron is actually built and delivered before lower observation; the same received mine later delivers diamond without resetting upper work', async t => {
  const w = await upper(t), branch = w.branch, previous = structuredClone(branch)
  const digs = w.digs.length, climbs = w.climbs.length
  const unknown = await requestMine(w.ctx, { resource: 'diamond', targetHeld: 1 })
  assert.equal(unknown.result.code, 'MINE_TERRAIN_UNREQUESTABLE', JSON.stringify(unknown))
  assert.equal(w.ctx.memory.early.mine.branch, branch)
  assert.equal(branch.plan.layers.length, 1); assert.deepEqual(branch.progress.upper, previous.progress.upper)
  assert.equal(w.digs.length, digs); assert.equal(w.climbs.length, climbs)
  w.receiveLower()
  w.put(point(w.plan, 9, 42, 5), 'diamond_ore')
  let out
  for (let i = 0; i < 45; i++) {
    out = await requestMine(w.ctx, { resource: 'diamond', targetHeld: 1 })
    if (out.done) break
    assert.ok(['partial', 'completed'].includes(out.result?.status), JSON.stringify({ i, out, feet: w.feet(), shaft: branch.shaft, intent: branch.intent }))
  }
  assert.equal(out.done, true, JSON.stringify(out)); assert.equal(w.feet().y, 70)
  assert.equal(held(w, 'diamond'), 1)
  assert.equal(branch.plan.id, previous.plan.id)
  assert.equal(branch.plan.layers.length, 2); assert.equal(branch.plan.revision, 2)
  assert.deepEqual(branch.plan.site, previous.plan.site)
  assert.deepEqual(branch.progress.upper, previous.progress.upper)
  for (const [id, pair] of Object.entries(previous.storage.pairs)) assert.deepEqual(branch.storage.pairs[id], pair)
  assert.equal(w.digs.slice(digs).some(row => row.name === 'minecraft:cobblestone_slab' && row.target.y === 47), false, 'extending a shaft preserves the existing upper slab doorway')
  assert.ok(w.climbs.slice(climbs).some(move => move.to.y < 48))
})

test('a fully observed impossible lower layer safely archives the upper mine and advances finite site search; unknown lower keeps it active', async t => {
  const w = await upper(t), branch = w.branch, before = structuredClone(branch)
  const waiting = await requestMine(w.ctx, { resource: 'diamond', targetHeld: 1 })
  assert.equal(waiting.result.code, 'MINE_TERRAIN_UNREQUESTABLE')
  assert.equal(w.ctx.memory.early.mine.branch, branch)
  assert.equal(w.ctx.memory.early.mine.sites, undefined)
  w.receiveLower()
  const retired = await requestMine(w.ctx, { resource: 'diamond', targetHeld: 1 })
  assert.equal(retired.result.code, 'MINE_SITE_RETIRED', JSON.stringify(retired))
  assert.equal(retired.result.status, 'partial'); assert.equal(retired.done, false)
  const mine = w.ctx.memory.early.mine
  assert.equal(w.feet().y, 70); assert.equal(mine.branch, undefined)
  assert.equal(mine.sites.length, 1); assert.equal(mine.sites[0].plan.id, before.plan.id)
  assert.equal(mine.sites[0].progress.upper.confirmedSteps, before.progress.upper.confirmedSteps)
  assert.deepEqual(mine.sites[0].storage, before.storage)
  assert.equal(protectedBySites(mine.sites, before.plan.scope)(point(before.plan, 4, 48, 5)), true)
  // The retired site is not taken up again for diamond (deepTried); the next request starts a new site. Since
  // PLAN_RULES 11 a safe Y=-55 diamond layout may be planned straight away instead of searching further centres.
  await requestMine(w.ctx, { resource: 'diamond', targetHeld: 1 })
  assert.equal(mine.sites[0].deepTried, true)
  assert.ok(mine.branch ? !mine.branch.revived && mine.branch.plan.id !== before.plan.id : mine.search.index >= 1, JSON.stringify(Object.keys(mine)))
})

// Owner 2026-12-01 22:23 JST: with the level worked out, a level five or so above or below in the same mine has iron too.
// Before: the mine was left and a new one surveyed and built 150 m away (about fifty minutes that evening).
test('iron with the upper level worked out stacks a second level in the same shaft, works it, and leaves the mine only when none can be planned', async t => {
  const w = await upper(t), branch = w.branch, before = structuredClone(branch)
  branch.progress.upper = { ...branch.progress.upper, cursor: branch.progress.upper.stepCount }
  const waiting = await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 200 })
  assert.notEqual(waiting.result.code, 'MINE_SITE_RETIRED', 'unreceived rock under the mine is not a reason to leave it')
  assert.equal(w.ctx.memory.early.mine.branch, branch)
  w.receiveLower()
  for (let u = 7; u <= 10; u++) for (let v = 4; v <= 6; v++) w.put(point(w.plan, u, 41, v), 'iron_ore')
  w.put(point(w.plan, 9, 20, 5), 'iron_ore') // far below: not the level a stack takes
  const had = held(w, 'raw_iron')
  let out
  for (let i = 0; i < 80; i++) {
    out = await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: had + 1 })
    if (out.done) break
    assert.ok(['partial', 'completed'].includes(out.result?.status), JSON.stringify({ i, out, feet: w.feet(), shaft: branch.shaft, intent: branch.intent }))
  }
  assert.equal(out.done, true, JSON.stringify(out))
  assert.ok(held(w, 'raw_iron') > had)
  assert.equal(w.ctx.memory.early.mine.branch, branch, 'the same mine')
  assert.equal(w.ctx.memory.early.mine.sites, undefined)
  assert.equal(branch.plan.id, before.plan.id); assert.equal(branch.plan.layers.length, 2)
  const lower = branch.plan.layers[1]
  assert.equal(lower.stacked, true)
  assert.ok(lower.y <= 48 - 6 && lower.y >= 48 - 12, `level ${lower.y}`)
  assert.deepEqual(branch.plan.site, before.plan.site)
  for (const [id, pair] of Object.entries(before.storage.pairs)) assert.deepEqual(branch.storage.pairs[id], pair)

  // The already-built second level is iron's, not a diamond shortcut. A
  // subsequent request extends the same shaft to the preferred deep level.
  const ironPlan = structuredClone(branch.plan), ironProgress = structuredClone(branch.progress), digIndex = w.digs.length
  w.put(point(w.plan, 9, -54, 5), 'deepslate_diamond_ore')
  w.give('ladder', 128); w.give('chest', 4); w.give('cobblestone_slab', 128)
  for (let i = 0; i < 60; i++) {
    out = await requestMine(w.ctx, { resource: 'diamond', targetHeld: 1 })
    if (out.done) break
    assert.ok(['partial', 'completed'].includes(out.result?.status), JSON.stringify({ i, out, feet: w.feet(), shaft: branch.shaft, intent: branch.intent }))
  }
  assert.equal(out.done, true, JSON.stringify(out)); assert.equal(held(w, 'diamond'), 1)
  assert.equal(w.feet().y, 70); assert.equal(branch.request.layer, 'layer-2')
  assert.equal(branch.plan.layers.length, 3); assert.equal(branch.plan.layers[2].y, -55)
  assert.deepEqual(branch.plan.layers.slice(0, 2), ironPlan.layers)
  assert.deepEqual(branch.progress.upper, ironProgress.upper); assert.deepEqual(branch.progress.lower, ironProgress.lower)
  assert.equal(branch.plan.id, ironPlan.id)
  assert.equal(w.digs.slice(digIndex).some(row => row.name === 'minecraft:cobblestone_slab' && [47, lower.y - 1].includes(row.target.y)), false)
  assert.equal(branch.shaft.landings['layer-2'], true)
  assert.ok(w.climbs.some(move => move.to.y <= -55), 'the new deep shaft is actually traversed by ladder')
})

test('with nothing to stack under a worked-out upper level the mine is left as before', async t => {
  const w = await upper(t), branch = w.branch
  branch.progress.upper = { ...branch.progress.upper, cursor: branch.progress.upper.stepCount }
  w.receiveLower()
  let out
  for (let i = 0; i < 6; i++) { out = await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 200 }); if (out.result?.code === 'MINE_SITE_RETIRED') break }
  assert.equal(out.result.code, 'MINE_SITE_RETIRED', JSON.stringify(out))
  assert.equal(w.ctx.memory.early.mine.branch, undefined)
})

// Live 2026-12-01: the mine 50 m from the base was left at 20:59 JST with its upper level worked out; the next one was
// surveyed and built 150 m away. Owner 23:39 JST: such a mine is taken up again and a level added.
test('a mine left with its shaft and stores is taken up again for iron and a level stacked in it, instead of a search for a new site', async t => {
  const w = await upper(t), mine = w.ctx.memory.early.mine, before = structuredClone(w.branch)
  w.branch.progress.upper = { ...w.branch.progress.upper, cursor: w.branch.progress.upper.stepCount }
  w.branch.request = { resource: 'raw_iron', targetHeld: 2, layer: 'upper' }
  mine.sites = [compactSite(w.branch)]; delete mine.branch
  assert.equal(revivable(mine.sites[0], w.plan.scope), true)
  // What the upper level still shows is taken first; none is left here, so the request needs the stacked level.
  for (let x = -8; x <= 20; x++) for (let z = -8; z <= 20; z++) for (let y = 45; y <= 52; y++) if (w.getBlock(x, y, z)?.name === 'minecraft:iron_ore') w.put({ x, y, z }, 'stone')
  w.receiveLower()
  for (let u = 7; u <= 10; u++) for (let v = 4; v <= 6; v++) w.put(point(w.plan, u, 41, v), 'iron_ore')
  // The peer's chest-pair registry follows the plan of the mine in hand (upper() ties it to the first branch object;
  // the mine taken up again is a new one).
  const saveFirst = w.ctx.saveMine
  w.ctx.saveMine = async () => {
    const saved = await saveFirst(), current = mine.branch?.plan
    if (current) { for (const key of Object.keys(w.plan)) delete w.plan[key]; Object.assign(w.plan, structuredClone(current)) }
    return saved
  }
  const had = held(w, 'raw_iron')
  let out
  for (let i = 0; i < 120; i++) {
    out = await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: had + 1 })
    if (out.done) break
    assert.ok(['partial', 'completed'].includes(out.result?.status), JSON.stringify({ i, out, feet: w.feet(), shaft: mine.branch?.shaft, intent: mine.branch?.intent }))
  }
  assert.equal(out.done, true, JSON.stringify(out))
  assert.ok(held(w, 'raw_iron') > had)
  assert.equal(mine.sites.length, 0, 'the left mine is the mine in hand again')
  assert.equal(mine.branch.plan.id, before.plan.id)
  assert.equal(mine.branch.plan.layers.length, 2); assert.equal(mine.branch.plan.layers[1].stacked, true)
  assert.equal(mine.branch.progress.upper.cursor, before.progress.upper.stepCount)
  assert.ok(w.lines.some(line => /再利用します/.test(line)), w.lines.slice(-3).join(' | '))
})

test('which left mine is taken up: one layer, shaft and stores recorded, no stack refused, not left for a broken shaft; the nearest the home; a mine in hand is put by only for one much nearer', () => {
  const scope = { profile: 'p', realmId: 'r', dimension: 'overworld' }
  const site = (x, over = {}) => ({ plan: { id: 'plan' + x, scope, layers: [{ id: 'upper', y: 31 }], shaft: { approach: { x: x + 0.5, y: 70, z: 0.5 } } }, shaft: { depth: 31 }, storage: { pairs: { 'upper:supply': { slots: 54 } } }, progress: { upper: { cursor: 3, confirmedSteps: 3, status: 'building' } }, ...over })
  assert.equal(revivable(site(50), scope), true)
  assert.equal(revivable(site(50, { stackTried: true }), scope), false)
  assert.equal(revivable(site(50, { retireReason: 'MINE_SHAFT_LANDING_UNSUPPORTED' }), scope), false)
  assert.equal(revivable(site(50, { storage: { pairs: {} } }), scope), false)
  assert.equal(revivable(site(50, { shaft: null }), scope), false)
  assert.equal(revivable(site(50), { ...scope, realmId: 'other' }), false)
  const two = site(50); two.plan.layers.push({ id: 'lower', y: 20, stacked: true })
  assert.equal(revivable(two, scope), false, 'its second level is already there')
  const home = { x: 0, y: 70, z: 0 }, sites = [site(150), site(50), site(90, { stackTried: true })]
  assert.deepEqual(nearest(sites, scope, home).map(s => s.plan.id), ['plan50', 'plan150'])
  assert.deepEqual(nearest(sites, scope, null), [])
  assert.equal(nearerSite(sites, scope, home, site(150).plan)?.plan.id, 'plan50')
  assert.equal(nearerSite(sites, scope, home, site(50 + SWITCH_M - 2).plan), null, 'not for a few metres')
  assert.equal(nearerSite([site(150)], scope, home, site(50).plan), null, 'never for a farther one')
})

test('a mine taken up again keeps its plan, shaft, stores and cursor, and its progress is a state the controller resumes', async t => {
  const w = await upper(t), saved = compactSite(w.branch)
  const branch = reviveSite(saved)
  assert.equal(branch.plan.id, w.plan.id)
  assert.deepEqual(branch.shaft, w.branch.shaft); assert.deepEqual(branch.storage, w.branch.storage)
  assert.equal(branch.progress.upper.cursor, w.branch.progress.upper.cursor)
  assert.equal(branch.progress.upper.stepCount, w.branch.progress.upper.stepCount)
  const { resumeMineState } = require('../src/modes/mining/mine-state')
  assert.equal(resumeMineState(branch.progress.upper, { plan: branch.plan, scope: branch.plan.scope }).cursor, branch.progress.upper.cursor)
})
