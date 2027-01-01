'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const {createMineWorld}=require('./helpers/branch-mine-world')
const {requestMine,stepLayer}=require('../src/modes/mining/mine-controller')
const {mineSteps,stepCells}=require('../src/modes/mining/mine-geometry')
const {depositMine,stockIsChecked}=require('../src/modes/mining/mine-stock')
const { upper } = require('./helpers/branch-mine-upper')
const {workVein}=require('../src/modes/mining/mine-veins')

test('the pre-existing stock revision survives per-floor invalidation and a saved restart', () => {
  const { recordDeposit, depositRevision } = require('../src/modes/mining/mine-deposits')
  const storage = { lastDeposit: { revision: 3, layer: 'lower' } }
  recordDeposit(storage, 'layer-3', 498)
  recordDeposit(storage, 'layer-2', 12)
  const saved = JSON.parse(JSON.stringify(storage))
  assert.equal(depositRevision(saved, 'layer-2'), 5)
  assert.equal(depositRevision(saved, 'layer-3'), 4)
  assert.equal(depositRevision(saved, 'lower'), 3)
  assert.equal(depositRevision(saved, 'upper'), 3)
  assert.equal(depositRevision({ lastDeposit: { revision: 9 } }, 'upper'), 9)
})

test('stored ore is read once per request and again after an actual deposit, then returned without new excavation',async t=>{
  const w=await upper(t)
  let out=await requestMine(w.ctx,{resource:'coal',targetHeld:3})
  assert.equal(out.done,false)
  const checked=w.opened.length
  out=await requestMine(w.ctx,{resource:'coal',targetHeld:3})
  assert.equal(w.opened.length,checked,'the same request does not open every chest on every mining tick')
  w.give('coal',5)
  const elsewhere = 'lower'
  w.branch.stockCheckedOther = { [elsewhere]: JSON.stringify(['coal',3,elsewhere,require('../src/modes/mining/mine-common').scope(w.ctx),0]) }
  assert.equal(stockIsChecked(w.ctx,w.branch,elsewhere),true)
  const deposited=await depositMine(w.ctx,w.branch,'upper',{coal:0})
  assert.equal(deposited.code,'MINE_CARGO_STORED',JSON.stringify(deposited))
  assert.equal(w.branch.storage.lastDeposit.revision,1)
  assert.equal(stockIsChecked(w.ctx,w.branch,'upper'),false)
  assert.equal(stockIsChecked(w.ctx,w.branch,elsewhere),true,'a deposit does not invalidate unchanged rooms on other floors')
  assert.equal(w.items.filter(i=>i.name==='minecraft:coal').reduce((n,i)=>n+i.count,0),0)
  const digs=w.digs.length
  out=await requestMine(w.ctx,{resource:'coal',targetHeld:3})
  assert.equal(out.done,true,JSON.stringify(out))
  assert.equal(w.items.filter(i=>i.name==='minecraft:coal').reduce((n,i)=>n+i.count,0),3)
  assert.ok(w.opened.length>checked)
  assert.equal(w.digs.length,digs)
  assert.equal(w.feet().y,70)
})

test('capacity relief rechecks the changed chest before the miner walks back to the face', async t => {
  const w = await upper(t)
  const request = { resource: 'coal', targetHeld: 3 }
  await requestMine(w.ctx, request)
  assert.equal(stockIsChecked(w.ctx, w.branch, 'upper'), true)
  const occupied = () => require('../src/modes/mining/mine-carry').occupied(w.inv)
  w.give('raw_gold', (33 - occupied()) * 64)
  assert.equal(occupied(), 33)
  const before = w.branch.storage.lastDeposit?.revision ?? 0
  const out = await requestMine(w.ctx, request)
  assert.ok(w.branch.storage.lastDeposit?.revision > before, JSON.stringify(out))
  assert.ok(occupied() < 33)
  assert.equal(stockIsChecked(w.ctx, w.branch, 'upper'), true)
  const opened = w.opened.length
  await requestMine(w.ctx, request)
  assert.equal(w.opened.length, opened, 'no second round trip with the same stock')
})

test('consecutive diamond recipes share a fully observed empty room, never a partial read or a changed deposit or life', async t => {
  const w = await upper(t)
  const { checkStock } = require('../src/modes/mining/mine-stock')
  w.ctx.shared.expeditionStarterOnly = true
  w.branch.request = { requester: 'early', resource: 'diamond', targetHeld: 3, layer: 'lower' }
  const first = await checkStock(w.ctx, w.branch, 'upper')
  assert.equal(first.code, 'MINE_STOCK_CHECKED')
  assert.equal(first.evidence.absent, true)
  const before = w.opened.length
  w.branch.request.targetHeld = 2
  assert.equal(stockIsChecked(w.ctx, w.branch, 'upper'), true)
  assert.equal((await checkStock(w.ctx, w.branch, 'upper')).code, 'MINE_STOCK_PREVIOUSLY_CHECKED')
  assert.equal(w.opened.length, before)
  // On resuming another surveyed seam the same room changes from
  // a stop en route to the target room, and vice versa.
  w.branch.request.layer = 'upper'
  assert.equal((await checkStock(w.ctx, w.branch, 'upper')).code, 'MINE_STOCK_PREVIOUSLY_CHECKED')
  w.branch.stockChecked = w.branch.stockCheckedOther.upper
  delete w.branch.stockCheckedOther.upper
  w.branch.request.layer = 'lower'
  assert.equal((await checkStock(w.ctx, w.branch, 'upper')).code, 'MINE_STOCK_PREVIOUSLY_CHECKED')
  assert.equal(w.opened.length, before)
  w.raw.lifecycle.deathId++
  assert.equal(stockIsChecked(w.ctx, w.branch, 'upper'), false)
  w.raw.lifecycle.deathId--
  const slot = [...w.boxes.values()][0][0]
  slot.known = false
  const partial = await w.ctx.minePorts.storage.withdraw(w.plan, { layer: 'upper', resource: 'diamond', targetHeld: 3 })
  assert.notEqual(partial.evidence?.absent, true)
  slot.known = true
  w.give('diamond', 5)
  const stored = await depositMine(w.ctx, w.branch, 'upper', { diamond: 0 })
  assert.equal(stored.code, 'MINE_CARGO_STORED')
  assert.equal(stockIsChecked(w.ctx, w.branch, 'upper'), false)
  const got = await checkStock(w.ctx, w.branch, 'upper')
  assert.equal(got.code, 'MINE_STOCK_RECEIVED')
  w.branch.request.targetHeld = 8
  assert.equal(stockIsChecked(w.ctx, w.branch, 'upper'), false)
})

// Live 2027-01-01 11:53-12:02 JST: a creeper took the shaft's top rungs and the landing beside them; the look at the
// stored ore was refused at the entrance with no end, never counted as the mine's way in being shut.
test('a stock visit refused twice at a cratered entrance retires the mine as the way in does', async t => {
  const w = await upper(t)
  const { topStand } = require('../src/modes/mining/mine-shaft')
  const top = topStand(w.plan), shaft = w.plan.shaft
  for (const y of [top.y - 1, top.y - 2]) {
    w.put({ x: Math.floor(top.x), y, z: Math.floor(top.z) }, 'air')
    w.put({ x: shaft.ladder.x, y, z: shaft.ladder.z }, 'air')
  }
  const request = { resource: 'coal', targetHeld: 3 }
  const first = await requestMine(w.ctx, request)
  assert.equal(first.result?.code, 'MINE_ENTRY_UNREACHABLE', JSON.stringify(first))
  assert.equal(w.ctx.memory.early.mine.branch, w.branch, 'once is a look')
  await requestMine(w.ctx, request)
  assert.equal(w.ctx.memory.early.mine.branch, undefined)
  assert.equal(w.ctx.memory.early.mine.sites.at(-1).retireReason, 'MINE_ENTRY_UNREACHABLE')
})

// Live 2027-01-01 12:24-12:31 JST: the room of a reused mine's upper level had the Bot's own pillar through it.
test('an own pillar through a planned storage room is dug, one holding back water or outside the room is not', async t => {
  const w = createMineWorld(t), { inspectDig } = require('../src/modes/mining/mine-excavate')
  const step = mineSteps(w.plan, { layer: 'upper' }).find(p => p.kind === 'storage'), cells = stepCells(w.plan, step)
  const { classifyMineCell } = require('../src/modes/mining/mine-geometry')
  const p = cells.clear.find(c => classifyMineCell(w.plan, c).role === 'storage')
  for (let y = p.y - 3; y <= p.y + 4; y++) w.put({ ...p, y }, 'cobbled_deepslate')
  assert.equal(inspectDig(w.ctx, p, w.branch, 'corridor').clear, false)
  const outside = { ...p, y: p.y + 4 }
  assert.equal(inspectDig(w.ctx, outside, w.branch, 'corridor').code, 'MINE_PROTECTED_OR_UNSAFE')
  w.put({ ...p, x: p.x + 1 }, 'water')
  assert.notEqual(inspectDig(w.ctx, p, w.branch, 'corridor').clear, false)
  let out
  w.put({ ...p, x: p.x + 1 }, 'stone')
  for (let i = 0; i < 40 && !w.branch.lobbyReady?.upper; i++) out = await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 1 })
  assert.ok(w.branch.lobbyReady?.upper, JSON.stringify(out))
})

test('a stored unstarted site with obstructed backing preserves its entry and continues the survey', async t => {
  const w = createMineWorld(t), { shaft } = w.plan
  const getBlock = w.ctx.getBlock
  w.ctx.getBlock = (x, y, z) => x === shaft.ladder.support.x && y === shaft.topY && z === shaft.ladder.support.z
    ? { known: true, name: 'minecraft:leaf_litter', boundingBox: 'empty', extra: [] }
    : getBlock(x, y, z)
  w.branch.shaft = { entry: true, depth: shaft.topY, landings: {} }
  w.put(shaft.entryTorch.position, 'torch')
  const out = await requestMine(w.ctx, { resource: 'diamond', targetHeld: 3 })
  const mine = w.ctx.memory.early.mine
  assert.equal(out.result.code, 'MINE_SITE_RETIRED', JSON.stringify(out))
  assert.equal(mine.branch, undefined)
  assert.equal(mine.sites[0].retireReason, 'MINE_SHAFT_ENTRY_BACKING_BLOCKED')
  assert.equal(mine.search.index, 0)
  assert.equal(w.getBlock(shaft.entryTorch.position.x, shaft.topY, shaft.entryTorch.position.z).name, 'minecraft:torch')
  assert.equal(w.digs.length, 0)
  assert.equal(w.places.length, 0)
})

test('an interrupted exit from an exhausted site resumes retirement without descending again',async t=>{
  const w=await upper(t),progress=w.branch.progress.upper
  progress.cursor=progress.stepCount;progress.status='completed'
  const landing=w.plan.shaft.landings.find(item=>item.layer==='upper')
  w.setFeet(landing.stand)
  const move=w.ctx.runtime.mineLadderMove
  let corrections=0,descending=0
  w.ctx.runtime.mineLadderMove=async request=>{
    if(request.to.y<request.from.y)descending++
    if(request.to.y===w.plan.shaft.topY && request.from.y<request.to.y && corrections===0){
      corrections++
      w.setFeet(w.plan.shaft.approach)
      return {status:'interrupted',code:'LADDER_SERVER_CORRECTION'}
    }
    return move(request)
  }
  const request={resource:'raw_iron',targetHeld:2}
  const first=await requestMine(w.ctx,request)
  assert.equal(first.result.code,'LADDER_SERVER_CORRECTION',JSON.stringify(first))
  assert.equal(w.feet().y,w.plan.shaft.topY)
  assert.equal(w.branch.retiring,true)
  assert.ok(w.saved.some(entry=>entry.branch?.retiring))
  const chestReads=w.opened.length
  const second=await requestMine(w.ctx,request)
  assert.equal(second.result.code,'MINE_SITE_RETIRED',JSON.stringify(second))
  assert.equal(descending,0,'no ladder descent is sent after the interrupted exit')
  assert.equal(w.opened.length,chestReads)
  assert.equal(w.ctx.memory.early.mine.sites[0].plan.id,w.plan.id)
})

test('diamonds over an adjoining wall pocket are mined from below, then the pocket is sealed', async t => {
  const w = await upper(t)
  const cells = stepCells(w.plan, mineSteps(w.plan, { layer: 'upper' }).filter(s => s.kind === 'main')[1])
  w.branch.request = { resource: 'diamond', requester: 'early', layer: 'upper', targetHeld: 4 }
  w.ctx.shared.expeditionStarterOnly = true
  w.setFeet({ x: 9.5, y: 65.5, z: 6.5 })
  const get = y => w.getBlock(9, y, 7).name
  const put = (y, name) => w.put({ x: 9, y, z: 7 }, name)
  put(68, 'diamond_ore')
  put(69, 'gravel')
  const before = w.digs.length
  assert.equal((await workVein(w.ctx, w.branch, cells)).code, 'MINE_NO_VEIN')
  assert.equal(w.digs.length, before, 'no wall opened below a falling block')
  put(69, 'diamond_ore')
  let out = await workVein(w.ctx, w.branch, cells)
  for (let i = 0; i < 12 && w.branch.vein; i++) out = await workVein(w.ctx, w.branch)
  assert.equal(out.code, 'MINE_VEIN_CLOSED', JSON.stringify(out))
  assert.equal(w.branch.vein, undefined)
  assert.equal(w.items.filter(i => i.name === 'minecraft:diamond').reduce((n, i) => n + i.count, 0), 2)
  for (const y of [66, 67, 68, 69]) assert.equal(get(y), 'minecraft:cobblestone')
  assert.equal(get(65), 'minecraft:stone')
})

test('the dashboard leaves the storage phase before the first walk toward the next working section', async t => {
  const w = await upper(t)
  const id = 'upper', cursor = w.branch.progress[id].cursor, line = []
  w.setFeet(w.plan.shaft.landings.find(l => l.layer === id).stand)
  w.branch.request = { resource: 'raw_iron', requester: 'nether', targetHeld: 8, layer: id }
  const walk = w.ctx.minePorts.walk
  w.ctx.activity = s => line.push(s)
  w.ctx.minePorts.walk = async (...args) => { line.push('walk'); return walk(...args) }
  await stepLayer(w.ctx, w.branch, id)
  assert.ok(line.indexOf('walk') > 0, JSON.stringify(line))
  assert.match(line[0], new RegExp('Y66.*第' + (cursor + 1) + '区間.*向か'))
})

test('a resumed iron order checks the completed night cut before leaving its layer or commissioning another chest', async t => {
  const w = await upper(t), { ctx, branch } = w
  const steps = mineSteps(w.plan, { layer: 'upper' })
  const end = steps.indexOf(steps.filter(s => s.kind === 'main')[1])
  assert.ok(branch.progress.upper.cursor > end)
  branch.request = { resource: 'raw_iron', requester: 'nether', layer: 'upper', targetHeld: 10 }
  branch.resumedIron = { layer: 'upper', end }
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.stage = 'nether'
  ctx.memory.nether = { roundTrip: true }
  w.put({ x: 9, y: 68, z: 7 }, 'iron_ore')
  w.put({ x: 9, y: 69, z: 7 }, 'iron_ore')
  const start = branch.progress.upper.cursor
  const before = () => w.items.filter(i => i.name === 'minecraft:raw_iron').reduce((n, i) => n + i.count, 0)
  const total = before()
  for (let i = 0; i < 18 && (branch.resumedIron || branch.vein); i++) {
    await requestMine(ctx, { resource: 'raw_iron', targetHeld: 10, requester: 'nether' })
  }
  assert.equal(before(), total + 2)
  assert.equal(branch.progress.upper.cursor, start)
  assert.equal(branch.resumedIron, undefined)
  assert.equal(branch.vein, undefined)
})

test('a received ore pocket beside a completed section is worked before further corridors',async t=>{
  const w=await upper(t),cursor=w.branch.progress.upper.cursor
  const leftover={x:9,y:66,z:7}
  w.put(leftover,'iron_ore')
  let out, rounded=false
  for(let i=0;i<12;i++){
    out=await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2})
    if(w.branch.vein && !rounded){
      w.branch.vein.returnTo.y-=1e-12
      rounded=true
    }
    if(out.done)break
    assert.ok(['partial','completed'].includes(out.result.status),JSON.stringify(out))
  }
  assert.equal(out.done,true,JSON.stringify(out))
  assert.equal(rounded,true)
  assert.equal(w.branch.progress.upper.cursor,cursor)
  assert.equal(w.digs.some(row=>row.target.x===leftover.x && row.target.y===leftover.y && row.target.z===leftover.z && row.name==='minecraft:iron_ore'),true)
  assert.equal(w.getBlock(leftover.x,leftover.y,leftover.z).name,'minecraft:cobblestone')
  assert.equal(w.branch.vein,undefined)
  assert.equal(w.feet().y,70)
})

test('a vein closes its existing pocket before opening one it cannot refill with carried cobblestone',async t=>{
  const w=await upper(t),step=mineSteps(w.plan,{layer:'upper'}).filter(p=>p.kind==='main')[1],cells=stepCells(w.plan,step)
  w.setFeet({x:9.5,y:65.5,z:6.5});w.branch.request={resource:'raw_iron',targetHeld:10,layer:'upper'}
  for(const item of w.items)if(item.name==='minecraft:cobblestone')item.count=0
  w.give('cobblestone',2)
  const first={x:9,y:66,z:7},next={...first,z:8}
  w.put(first,'iron_ore');w.put(next,'iron_ore')
  const opened=await workVein(w.ctx,w.branch,cells)
  assert.equal(opened.code,'MINE_VEIN_ADVANCED',JSON.stringify(opened))
  assert.equal(w.branch.vein.opened.length,2)
  const closed=await workVein(w.ctx,w.branch)
  assert.equal(closed.code,'MINE_VEIN_CLOSED',JSON.stringify(closed))
  assert.equal(w.branch.vein,undefined)
  assert.equal(w.getBlock(next.x,next.y,next.z).name,'minecraft:iron_ore')
  assert.equal(w.getBlock(first.x,first.y,first.z).name,'minecraft:cobblestone')
  assert.equal(w.getBlock(first.x,first.y+1,first.z).name,'minecraft:cobblestone')
})

test('three failed attempts cannot skip a branch whose opening still needs finishing',async t=>{
  const w=await upper(t),steps=mineSteps(w.plan,{layer:'upper'}),index=steps.findIndex(step=>step.kind==='branch'),step=steps[index],cells=stepCells(w.plan,step)
  w.branch.progress.upper.cursor=index
  w.branch.request={resource:'coal',targetHeld:3,layer:'upper'}
  w.setFeet(cells.approach)
  const p=cells.clear.find(p=>p.y===66)
  w.put(p,'air');w.put({...p,x:p.x+1,y:p.y+1},'water',{liquid_depth:0})
  for(let i=0;i<3;i++){
    const out=await stepLayer(w.ctx,w.branch,'upper')
    assert.equal(out.code,'MINE_HAZARD',JSON.stringify(out))
  }
  assert.equal(w.branch.progress.upper.cursor,index)
  assert.equal(w.branch.segmentTask.stepId,step.id)
  assert.equal(w.branch.progress.upper.blocked.length,0)
  // On the 4th MINE_HAZARD attempt, the opened cell is refilled solid and only then is the branch skipped.
  const closed=await stepLayer(w.ctx,w.branch,'upper')
  assert.equal(closed.code,'MINE_SEGMENT_CLOSED',JSON.stringify(closed))
  assert.equal(w.getBlock(p.x,p.y,p.z).name,'minecraft:cobblestone')
  assert.ok(w.branch.progress.upper.cursor>index)
  assert.equal(w.branch.segmentTask,undefined)
  assert.ok(w.branch.progress.upper.blocked.length>0)
})

test('an opened branch that hits MINE_CAVE_BOUNDARY_UNSAFE refills its opened cells and skips after 4 attempts',async t=>{
  const w=await upper(t),steps=mineSteps(w.plan,{layer:'upper'}),index=steps.findIndex(step=>step.kind==='branch'),step=steps[index],cells=stepCells(w.plan,step)
  w.branch.progress.upper.cursor=index
  w.branch.request={resource:'coal',targetHeld:3,layer:'upper'}
  w.setFeet(cells.approach)
  // Open all clear cells and place a non-closed water block on the ceiling boundary so finish() returns MINE_CAVE_BOUNDARY_UNSAFE.
  for(const p of cells.clear)w.put(p,'air')
  const top=cells.clear.reduce((best,p)=>p.y>best.y?p:best,cells.clear[0])
  w.put({...top,y:top.y+1},'water',{liquid_depth:0})
  for(let i=0;i<3;i++){
    const out=await stepLayer(w.ctx,w.branch,'upper')
    assert.equal(out.code,'MINE_CAVE_BOUNDARY_UNSAFE',JSON.stringify(out))
  }
  assert.equal(w.branch.progress.upper.cursor,index)
  assert.equal(w.branch.segmentTask.stepId,step.id)
  const closed=await stepLayer(w.ctx,w.branch,'upper')
  assert.equal(closed.code,'MINE_SEGMENT_CLOSED',JSON.stringify(closed))
  for(const p of cells.clear)assert.equal(w.getBlock(p.x,p.y,p.z).name,'minecraft:cobblestone',`cell ${p.x},${p.y},${p.z} must be sealed`)
  assert.ok(w.branch.progress.upper.cursor>index)
  assert.equal(w.branch.segmentTask,undefined)
  assert.ok(w.branch.progress.upper.blocked.length>0)
})

// Live 2026-12-03 11:27 JST: 「鉱脈の処理が止まっています（code=MINE_WALK_REFUSED・理由=No safe route found）」 at every look.
test('an ore whose stand cannot be walked to rests, and the vein goes on to close instead of asking the same walk again',async t=>{
  const w=await upper(t),step=mineSteps(w.plan,{layer:'upper'}).filter(p=>p.kind==='main')[1],cells=stepCells(w.plan,step)
  w.setFeet({x:9.5,y:65.5,z:6.5});w.branch.request={resource:'raw_iron',targetHeld:10,layer:'upper'}
  w.give('cobblestone',20)
  const first={x:9,y:66,z:7},next={...first,z:8}
  w.put(first,'iron_ore');w.put(next,'iron_ore')
  const opened=await workVein(w.ctx,w.branch,cells)
  assert.equal(opened.code,'MINE_VEIN_ADVANCED',JSON.stringify(opened))
  const movement=w.ctx.operations?.movement ?? w.ctx.hands
  assert.ok(movement,'the world has a movement port')
  const refuse=async()=>{throw new Error('No safe route found')}
  if(w.ctx.operations?.movement)w.ctx.operations.movement.start=refuse
  if(w.ctx.hands?.walk)w.ctx.hands.walk=refuse
  const codes=[]
  for(let i=0;i<6 && w.branch.vein;i++)codes.push((await workVein(w.ctx,w.branch)).code)
  assert.ok(codes.filter(code=>code==='MINE_WALK_REFUSED').length<=4,codes.join(' '))
  assert.ok(codes.includes('MINE_VEIN_LEFT_OPEN') || codes.includes('MINE_VEIN_CLOSED'),codes.join(' '))
  assert.equal(w.branch.vein,undefined)
})
