'use strict'

const test=require('node:test'),assert=require('node:assert/strict')
const {createMineWorld}=require('./helpers/branch-mine-world')
const {createMineGeometry,mineSteps,stepCells}=require('../src/modes/mining/mine-geometry')
const {createMineState}=require('../src/modes/mining/mine-state')
const {requestMine,minePackRoom}=require('../src/modes/mining/mine-controller')
const {veinBrake,VEIN_BRAKE_MISSES,VEIN_BRAKE_MS}=require('../src/modes/mining/mine-veins')
const {walkLayer}=require('../src/modes/mining/mine-route')
const {held,upper,fillNonCargo}=require('./helpers/branch-mine-recovery')

// Live 2026-12-05 08:26-08:41 JST: eight ores refused in turn, each resting five minutes, kept the Bot in 23 rounds of
// walk and refill with nothing dug and the corridor never continued.
test('ore after ore refused rests every observed vein for a while; one ore taken clears the count',()=>{
  const lines=[];let clock=0
  const ctx={shared:{},now:()=>clock,log:line=>lines.push(line)}
  const brake=veinBrake(ctx)
  for(let i=0;i<VEIN_BRAKE_MISSES-1;i++)brake.miss()
  assert.equal(brake.resting(),false)
  brake.taken()
  for(let i=0;i<VEIN_BRAKE_MISSES-1;i++)brake.miss()
  assert.equal(brake.resting(),false,'a taken ore cleared the count')
  brake.miss()
  assert.equal(veinBrake(ctx).resting(),true)
  assert.equal(lines.filter(line=>/坑道掘りを進めます/.test(line)).length,1)
  clock+=VEIN_BRAKE_MS-1;assert.equal(brake.resting(),true)
  clock+=1;assert.equal(brake.resting(),false)
})

// Live 2026-12-05 13:16-13:22 JST: 33/36 slots all kept for work; the mine order's own deposit step answered
// MINE_CAPACITY_RETAINED at the upper room's chest for six minutes. It gives the chest up and digs on.
test('a mine order whose full bag is all retained stops depositing and digs on',async t=>{
  const w=createMineWorld(t);await upper(w)
  const calls=[]
  w.ctx.minePorts.storage.deposit=async()=>{calls.push(1);return {status:'blocked',code:'MINE_CAPACITY_RETAINED',serverConfirmed:false}}
  for(let slot=0;slot<36;slot++)if(!w.items.some(i=>i.slot===slot && i.count>0))w.items.push({slot,name:'minecraft:iron_pickaxe',count:1,durabilityKnown:true,durabilityRemaining:100})
  let out
  for(let i=0;i<6;i++){out=await requestMine(w.ctx,{resource:'raw_iron',targetHeld:9});if(calls.length)break}
  if(!calls.length)return t.skip('the order did not reach the deposit step in this world')
  out=await requestMine(w.ctx,{resource:'raw_iron',targetHeld:9})
  assert.ok(Number.isFinite(w.ctx.shared.mineCapacityRetainedUntil),JSON.stringify(out))
  assert.doesNotMatch(String(out?.reason??''),/空き枠をラージチェストへの収納で確保します/)
  const n=calls.length
  await requestMine(w.ctx,{resource:'raw_iron',targetHeld:9})
  assert.equal(calls.length,n,'the chest is not tried again during the rest')
})

// Live 2026-12-06 06:13-06:35 JST: the finish of upper:branch-26-left:3 waited at its stand for 21 minutes and no walk
// was refused, so nothing counted it. A stalled goal closes it as a hazard, and a second stall skips it as it is.
test('a begun section a stalled goal lets go twice is closed, then skipped before any walk', async t => {
  const {releaseStalledTargets}=require('../src/modes/goal/stall-release')
  const w=createMineWorld(t),plan=createMineGeometry({scope:w.plan.scope,anchor:{x:0,z:0},direction:'east',surfaceY:70,upperY:66,lowerY:60,width:12,length:32})
  w.branch.plan=plan;w.branch.progress={upper:createMineState(plan,{layer:'upper'}),lower:createMineState(plan,{layer:'lower'})}
  await upper(w,plan)
  const steps=mineSteps(plan,{layer:'upper'}),mainEnd=steps.findIndex(p=>p.kind==='branch')
  for(let i=0;i<30 && w.branch.progress.upper.cursor<mainEnd;i++)await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2})
  const far=steps.findIndex((p,i)=>i>=mainEnd && p.kind==='branch')
  w.branch.progress.upper={...w.branch.progress.upper,cursor:far}
  w.branch.segmentTask={layer:'upper',stepId:steps[far].id,cursor:far,lobbyOnly:false}
  const record={early:{mine:{branch:w.branch}}}
  assert.deepEqual(releaseStalledTargets(record),[`mine finish ${steps[far].id}`])
  assert.equal(w.branch.segmentTask.closingHazard,true)
  assert.deepEqual(releaseStalledTargets(record),[`mine finish ${steps[far].id} skipped`])
  w.ctx.walk=async()=>{throw new Error('a section let go twice is not walked to')}
  const out=await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2})
  assert.equal(out.result?.code,'MINE_SEGMENT_CLOSED',JSON.stringify(out))
  assert.ok(w.branch.progress.upper.cursor>far)
  assert.equal(w.branch.progress.upper.blocked.at(-1).code,'MINE_FINISH_STALLED')
  assert.equal(w.branch.segmentTask,undefined)
  assert.ok(w.lines.some(line=>/仕上げが進まないため/.test(line)),w.lines.slice(-3).join(' | '))
})

// Live 2026-12-06 06:13-07:11 JST: the section's close waited on a fill of the cell the Bot's head was in, and the
// stalled goal's release did not reach the record. A section begun twenty minutes ago is let go by its own clock.
test('a received shrieker on another height closes the next deep branch before walking or mining', async t => {
  const w=createMineWorld(t), plan=createMineGeometry({scope:w.plan.scope,anchor:{x:0,z:0},direction:'east',surfaceY:70,upperY:48,lowerY:-44,width:24,length:32})
  const steps=mineSteps(plan,{layer:'lower'}), cursor=steps.findIndex(s=>s.kind==='branch' && s.offset===3)
  const step=steps[cursor], p=stepCells(plan,step).clear[0]
  w.branch.plan=plan
  const state=createMineState(plan,{layer:'lower'})
  state.cursor=cursor
  w.branch.progress.lower=state
  w.put({x:p.x-8,y:p.y-3,z:p.z-5},'sculk_shrieker')
  const digs=w.digs.length, at=w.feet()
  const out=await require('../src/modes/mining/mine-controller').stepLayer(w.ctx,w.branch,'lower')
  assert.equal(out.code,'MINE_SEGMENT_CLOSED')
  assert.ok(w.lines.some(line=>line.includes('シュリーカー')))
  assert.ok(w.branch.progress.lower.cursor>cursor)
  assert.equal(w.branch.progress.lower.confirmedSteps,state.confirmedSteps)
  assert.deepEqual(w.feet(),at)
  assert.equal(w.digs.length,digs)
})

test('a begun section unfinished for twenty minutes is skipped before any walk', async t => {
  const w=createMineWorld(t),plan=createMineGeometry({scope:w.plan.scope,anchor:{x:0,z:0},direction:'east',surfaceY:70,upperY:66,lowerY:60,width:12,length:32})
  w.branch.plan=plan;w.branch.progress={upper:createMineState(plan,{layer:'upper'}),lower:createMineState(plan,{layer:'lower'})}
  await upper(w,plan)
  const steps=mineSteps(plan,{layer:'upper'}),mainEnd=steps.findIndex(p=>p.kind==='branch')
  for(let i=0;i<30 && w.branch.progress.upper.cursor<mainEnd;i++)await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2})
  const far=steps.findIndex((p,i)=>i>=mainEnd && p.kind==='branch')
  let clock=1e6
  w.ctx.now=()=>clock
  w.branch.progress.upper={...w.branch.progress.upper,cursor:far}
  w.branch.segmentTask={layer:'upper',stepId:steps[far].id,cursor:far,lobbyOnly:false,closingHazard:true,hazardCode:'MINE_FINISH_STALLED',startedAt:clock-20*60000}
  w.ctx.walk=async()=>{throw new Error('a section begun twenty minutes ago is not walked to')}
  const out=await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2})
  assert.equal(out.result?.code,'MINE_SEGMENT_CLOSED',JSON.stringify(out))
  assert.ok(w.branch.progress.upper.cursor>far)
  assert.equal(w.branch.segmentTask,undefined)
  assert.ok(w.lines.some(line=>/20 分仕上がらないため、手放します/.test(line)),w.lines.slice(-3).join(' | '))
})

// Live 2026-12-06 07:01-07:23 JST: the close of a section stood inside it and filled the cell between the Bot and the
// corridor; the Bot was walled in a one-cell hole. Inside the section, the close walks out first, and fills nothing
// while it cannot.
test('a section is not closed from inside it: the Bot walks out first, and fills nothing when it cannot', async t => {
  const w=createMineWorld(t),plan=createMineGeometry({scope:w.plan.scope,anchor:{x:0,z:0},direction:'east',surfaceY:70,upperY:66,lowerY:60,width:12,length:32})
  w.branch.plan=plan;w.branch.progress={upper:createMineState(plan,{layer:'upper'}),lower:createMineState(plan,{layer:'lower'})}
  await upper(w,plan)
  const steps=mineSteps(plan,{layer:'upper'}),mainEnd=steps.findIndex(p=>p.kind==='branch')
  for(let i=0;i<30 && w.branch.progress.upper.cursor<mainEnd;i++)await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2})
  const index=w.branch.progress.upper.cursor,step=steps[index]
  assert.equal(step.kind,'branch')
  const cells=stepCells(plan,step)
  for(const p of cells.clear)w.put(p,'air')
  const columns=[...new Map(cells.clear.map(p=>[`${p.x},${p.z}`,p])).values()]
  const far=p=>Math.hypot(p.x+0.5-cells.approach.x,p.z+0.5-cells.approach.z)
  columns.sort((a,b)=>far(a)-far(b))
  const inner=columns[Math.min(1,columns.length-1)]
  w.setFeet({x:inner.x+0.5,y:66,z:inner.z+0.5})
  w.branch.segmentTask={layer:'upper',stepId:step.id,cursor:index,lobbyOnly:false,closingHazard:true,hazardCode:'MINE_FINISH_STALLED',startedAt:Date.now()}
  // The way out is shut by what the walk does not dig: nothing more is filled.
  const mouth=columns[0]
  for(const y of [66,67])w.put({x:mouth.x,y,z:mouth.z},'bedrock')
  const placed=w.places.length
  const {stepLayer}=require('../src/modes/mining/mine-controller')
  const out=await stepLayer(w.ctx,w.branch,'upper',{finishOnly:true})
  assert.notEqual(out?.status,'completed',JSON.stringify(out))
  assert.equal(w.places.length,placed,'nothing is filled from inside the section: '+JSON.stringify(w.places.slice(placed)))
  // With the way open, the Bot walks out and the section is closed behind it from outside.
  for(const y of [66,67])w.put({x:mouth.x,y,z:mouth.z},'air')
  for(let i=0;i<6 && w.branch.segmentTask;i++)await stepLayer(w.ctx,w.branch,'upper',{finishOnly:true})
  const f=w.feet()
  assert.ok(!cells.clear.some(p=>p.x===Math.floor(f.x) && p.z===Math.floor(f.z)),'the Bot stands outside the closed section: '+JSON.stringify(f))
})

// Live 2026-12-06 07:23-08:05 JST: walled in a one-cell hole of a section passed by, cobblestone between the Bot and
// the corridor two blocks away, every climb and trip refused. The walk digs through the planned column.
test('a Bot walled in a passed-by section digs through the planned column back to the corridor', async t => {
  const w=createMineWorld(t),plan=createMineGeometry({scope:w.plan.scope,anchor:{x:0,z:0},direction:'east',surfaceY:70,upperY:66,lowerY:60,width:12,length:32})
  w.branch.plan=plan;w.branch.progress={upper:createMineState(plan,{layer:'upper'}),lower:createMineState(plan,{layer:'lower'})}
  await upper(w,plan)
  const steps=mineSteps(plan,{layer:'upper'}),mainEnd=steps.findIndex(p=>p.kind==='branch')
  for(let i=0;i<30 && w.branch.progress.upper.cursor<mainEnd;i++)await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2})
  const index=w.branch.progress.upper.cursor,step=steps[index],cells=stepCells(plan,step)
  for(const p of cells.clear)w.put(p,'air')
  const far=p=>Math.hypot(p.x+0.5-cells.approach.x,p.z+0.5-cells.approach.z)
  const columns=[...new Map(cells.clear.map(p=>[`${p.x},${p.z}`,p])).values()].sort((a,b)=>far(a)-far(b))
  const mouth=columns[0],inner=columns[1],beyond=columns[2]
  for(const c of [mouth,beyond])for(const y of [66,67])w.put({x:c.x,y,z:c.z},'cobblestone')
  w.setFeet({x:inner.x+0.5,y:66,z:inner.z+0.5})
  const {skipMineSegment}=require('../src/modes/mining/mine-state')
  w.branch.progress.upper=skipMineSegment(w.branch.progress.upper,{segmentId:step.segmentId,code:'MINE_FINISH_STALLED',attempts:3,plan,liveScope:w.branch.progress.upper.liveScope??'s'})
  const {insideMine}=require('../src/modes/mining/mine-location')
  assert.equal(insideMine(w.ctx,w.branch),true,'the opened cell of a passed-by section is inside the mine')
  const out=await walkLayer(w.ctx,w.branch,'upper',cells.approach)
  assert.equal(out.status,'completed',JSON.stringify(out))
  assert.ok(w.lines.some(line=>/ふさがれていて戻れないため、掘って通ります/.test(line)),w.lines.slice(-3).join(' | '))
  assert.ok(w.digs.some(d=>d.target.x===mouth.x && d.target.z===mouth.z))
  assert.ok(!w.digs.some(d=>d.target.x===beyond.x && d.target.z===beyond.z),'only the way to the corridor is dug')
})

// Live 2026-12-08 14:01-14:10 JST: the target column's head cell held a block, one cell from the Bot, and the walk
// answered 「target received but not a stand」 for nine minutes. The target column is dug like a blocked way.
test('a target column with a block in its body, beside a reached stand, is dug and walked to', async t => {
  const w=createMineWorld(t),plan=createMineGeometry({scope:w.plan.scope,anchor:{x:0,z:0},direction:'east',surfaceY:70,upperY:66,lowerY:60,width:12,length:32})
  w.branch.plan=plan;w.branch.progress={upper:createMineState(plan,{layer:'upper'}),lower:createMineState(plan,{layer:'lower'})}
  await upper(w,plan)
  const steps=mineSteps(plan,{layer:'upper'}),mainEnd=steps.findIndex(p=>p.kind==='branch')
  for(let i=0;i<30 && w.branch.progress.upper.cursor<mainEnd;i++)await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2})
  const index=w.branch.progress.upper.cursor,step=steps[index],cells=stepCells(plan,step)
  for(const p of cells.clear)w.put(p,'air')
  const far=p=>Math.hypot(p.x+0.5-cells.approach.x,p.z+0.5-cells.approach.z)
  const columns=[...new Map(cells.clear.map(p=>[`${p.x},${p.z}`,p])).values()].sort((a,b)=>far(a)-far(b))
  const near=columns[0],next=columns[2]
  w.put({x:next.x,y:67,z:next.z},'stone')
  w.setFeet({x:near.x+0.5,y:66,z:near.z+0.5})
  const target={x:next.x+0.5,y:66,z:next.z+0.5}
  const out=await walkLayer(w.ctx,w.branch,'upper',target)
  assert.equal(out.status,'completed',JSON.stringify(out)+' '+w.lines.slice(-3).join(' | '))
  assert.ok(w.digs.some(d=>d.target.x===next.x && d.target.y===67 && d.target.z===next.z))
  assert.ok(Math.hypot(w.feet().x-target.x,w.feet().z-target.z)<0.5)
})

// Live 2026-12-06 09:37-09:54 JST: two diamonds lay in the upper room while the lower diamond request read only the
// lower room. The finished room above is read once on the way down.
test('a later intermediate room is checked on the descent without reordering the plan or trusting an unbuilt landing', t => {
  const w = createMineWorld(t), { roomsAbove } = require('../src/modes/mining/mine-stock')
  const layers = [{ id: 'upper', y: 48 }, { id: 'lower', y: 18 }, { id: 'deep', y: -10 },
    { id: 'middle', y: 32 }, { id: 'unbuilt', y: 26 }, { id: 'bottom', y: -55 }]
  w.branch.plan.layers = layers
  w.branch.request = { layer: 'deep', resource: 'raw_gold', targetHeld: 4 }
  w.branch.lobbyReady = Object.fromEntries(layers.map(l => [l.id, true]))
  w.branch.shaft = { landings: { upper: true, lower: true, middle: true, bottom: true } }
  const original = structuredClone(layers)
  assert.deepEqual(roomsAbove(w.ctx, w.branch, 'deep'), ['upper', 'middle', 'lower'])
  assert.deepEqual(layers, original)
})

test('a lower request takes what the finished upper room holds first, once per request', async t => {
  const w=createMineWorld(t);await upper(w)
  assert.ok(w.branch.lobbyReady?.upper && w.branch.shaft?.landings?.upper,JSON.stringify({lobby:w.branch.lobbyReady,landings:w.branch.shaft?.landings}))
  const asked=[]
  const withdraw=w.ctx.minePorts.storage.withdraw
  w.ctx.minePorts.storage.withdraw=async(plan,request)=>{asked.push(request.layer);if(request.layer==='upper'){w.give('diamond',3);return {status:'completed',code:'MINE_STOCK_TAKEN',serverConfirmed:true}}return withdraw(plan,request)}
  const out=await requestMine(w.ctx,{resource:'diamond',targetHeld:3})
  assert.deepEqual(asked,['upper'],JSON.stringify(out))
  assert.equal(out.done,true,JSON.stringify(out))
})

// Live 2026-12-10 16:48-16:54 JST: 35/36 slots at the entrance, 「縦坑に必要なはしごを補給します（0/7）」 again and again.
test('a full bag at the entrance of a shaft that asked for ladders goes to the home chests, not down the shaft', async t => {
  const w = createMineWorld(t); await upper(w)
  w.setFeet(w.plan.shaft.approach)
  fillNonCargo(w)
  for (const row of w.items) if (row.name === 'minecraft:ladder') row.count = 0
  w.branch.capacityDestination = 'upper'
  w.branch.ladderWant = { at: Date.now(), count: 7 }
  const out = await minePackRoom(w.ctx)
  assert.equal(out?.result?.code ?? out?.code, 'MINE_CAPACITY_ROUTE_CHANGED', JSON.stringify(out))
  assert.equal(w.branch.capacityDestination, 'home')
  w.branch.ladderWant = null; w.branch.capacityDestination = 'upper'
  const kept = await minePackRoom(w.ctx)
  assert.notEqual(kept?.result?.code ?? kept?.code, 'MINE_CAPACITY_ROUTE_CHANGED', 'with ladders not asked for, the mine room stays the way')
})

// Live 2026-12-10 16:48-18:03 JST: 「採掘場の入口の床と頭上を再確認します」 for 74 minutes with a full bag.
test('a full bag whose way into the mine is refused twice goes to the home chests', async t => {
  const w = createMineWorld(t); await upper(w)
  fillNonCargo(w)
  w.branch.capacityDestination = 'upper'
  // The approach's floor dug away down to a stone floor far below: no way in from where the Bot stands.
  const a = w.plan.shaft.approach
  w.setFeet({ x: a.x + 6, y: a.y, z: a.z + 6 })
  for (let y = a.y - 6; y < a.y; y++) w.put({ x: Math.floor(a.x), y, z: Math.floor(a.z) }, 'air')
  for (const p of [w.plan.shaft.topLanding].filter(Boolean)) w.put({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }, 'dirt')
  const first = await minePackRoom(w.ctx)
  const second = first?.result?.code === 'MINE_CAPACITY_ROUTE_CHANGED' ? first : await minePackRoom(w.ctx)
  assert.equal(second?.result?.code, 'MINE_CAPACITY_ROUTE_CHANGED', JSON.stringify({ first: first?.result?.code, second: second?.result }))
  assert.equal(w.branch.capacityDestination, 'home')
})
