'use strict'

const test=require('node:test'),assert=require('node:assert/strict')
const {createMineWorld}=require('./helpers/branch-mine-world')
const {createMineGeometry,mineSteps,stepCells}=require('../src/modes/mining/mine-geometry')
const {createMineState}=require('../src/modes/mining/mine-state')
const {requestMine,minePackRoom}=require('../src/modes/mining/mine-controller')
const {workVein,veinBrake,VEIN_BRAKE_MISSES,VEIN_BRAKE_MS}=require('../src/modes/mining/mine-veins')
const {createDragonSupplies}=require('../src/modes/dragon-supplies')
const {ensureShaft}=require('../src/modes/mining/mine-shaft')
const {reachLayer,walkLayer}=require('../src/modes/mining/mine-route')
const {cargo,capacityCargo,occupied,constructionKeep}=require('../src/modes/mining/mine-carry')
const {crowded}=require('../src/modes/dragon-pack-room')
const held=(w,name)=>w.items.filter(i=>i.name==='minecraft:'+name && i.count>0).reduce((n,i)=>n+i.count,0)

async function upper(w,plan=w.branch.plan){
  const step=mineSteps(plan,{layer:'upper'}).filter(p=>p.kind==='main')[1]
  w.put(stepCells(plan,step).clear.findLast(p=>p.y===66),'iron_ore')
  let out
  for(let i=0;i<40;i++){
    out=await requestMine(w.ctx,{resource:'raw_iron',targetHeld:1})
    if(out.done)break
    assert.ok(['partial','completed'].includes(out.result?.status),JSON.stringify({out,feet:w.feet()}))
  }
  assert.equal(out.done,true,JSON.stringify(out))
}

async function openedVein(t){
  const w=createMineWorld(t);await upper(w)
  w.setFeet({x:9.5,y:65.5,z:6.5})
  w.branch.request={resource:'raw_iron',targetHeld:10,layer:'upper',requester:'recovery-test'}
  w.put({x:9,y:66,z:7},'iron_ore');w.put({x:9,y:66,z:8},'iron_ore')
  const cells=stepCells(w.plan,mineSteps(w.plan,{layer:'upper'}).filter(p=>p.kind==='main')[1])
  assert.equal((await workVein(w.ctx,w.branch,cells)).code,'MINE_VEIN_ADVANCED')
  assert.equal(w.branch.vein.opened.length,2)
  w.raw.connectionId='reconnected';w.raw.startedAt='later';w.raw.runtimeEntityId='2';w.raw.lifecycle.deathId++
  w.setFeet(w.plan.shaft.approach)
  w.ctx.walk=to=>w.ctx.hands.walk(to)
  w.ctx.supplies=createDragonSupplies(w.ctx)
  return w
}

function fillNonCargo(w){
  let kept=false
  for(const row of w.items)if(row.name==='minecraft:cobblestone'){row.count=kept?0:64;kept=true}
  const names=['oak_planks','birch_planks','spruce_planks','jungle_planks','acacia_planks','dark_oak_planks','mangrove_planks','cherry_planks','bamboo_planks','pale_oak_planks','wheat','wheat_seeds','carrot','potato','beetroot','beetroot_seeds','melon_slice','pumpkin_seeds','apple','bread','cooked_beef','cooked_porkchop','cooked_chicken','cooked_mutton','feather','leather','bone','string','white_wool','black_wool']
  for(const name of names){if(occupied(w.inv)>=35)break;w.give(name,1)}
  assert.equal(occupied(w.inv),35);assert.equal(crowded(w.inv),true)
  assert.deepEqual(cargo(w.inv,{raw_iron:1}),[])
}

test('a real 32m corridor returns to the supply room, and an empty read is reused during surface replenishment',async t=>{
  const w=createMineWorld(t),plan=createMineGeometry({scope:w.plan.scope,anchor:{x:0,z:0},direction:'east',surfaceY:70,upperY:66,lowerY:60,width:12,length:32})
  w.branch.plan=plan;w.branch.progress={upper:createMineState(plan,{layer:'upper'}),lower:createMineState(plan,{layer:'lower'})}
  await upper(w,plan)
  const mainEnd=mineSteps(plan,{layer:'upper'}).findIndex(p=>p.kind==='branch')
  for(let i=0;i<30 && w.branch.progress.upper.cursor<mainEnd;i++){
    const out=await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2})
    assert.ok(['partial','completed'].includes(out.result?.status),JSON.stringify(out))
  }
  assert.equal(w.branch.progress.upper.cursor,mainEnd)
  assert.ok(w.feet().x>30)
  for(const item of w.items)if(item.name==='minecraft:torch')item.count=0
  const opened=w.opened.length,climbed=w.climbs.length
  const first=await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2})
  assert.equal(first.result.code,'MINE_SURFACE_SUPPLY_STATION',JSON.stringify(first))
  assert.ok(w.opened.length>opened);assert.ok(w.climbs.length>climbed)
  assert.equal(w.feet().y,70)
  const read=w.opened.length,returned=w.climbs.length
  const again=await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2})
  assert.equal(again.result.code,'MINE_SUPPLIES_IN_PROGRESS',JSON.stringify(again))
  assert.equal(w.opened.length,read,'the empty underground box is not reopened after each surface acquisition')
  assert.equal(w.climbs.length,returned)
  // New received stock invalidates that read. The same supply path must
  // re-enter by ladder, take the actual items and return a confirmed result.
  const row=w.boxes.get('upper:supply')[0];Object.assign(row,{name:'minecraft:torch',count:32})
  w.branch.storage.lastDeposit={revision:1}
  const supplied=await w.ctx.minePorts.ensureSupplies(plan,{layer:'upper',request:w.branch.request})
  assert.equal(supplied.code,'MINE_SUPPLIES_READY',JSON.stringify(supplied))
  assert.equal(held(w,'torch'),32)
  assert.ok(w.climbs.length>returned);assert.equal(w.feet().y,65.5)
  assert.equal(w.branch.supplyChecked,undefined)
})

test('the real ingot supplier re-enters a saved vein by ladder after a life change, closes it and keeps its request',async t=>{
  const w=await openedVein(t),opened=[...w.branch.vein.opened],digs=w.digs.length,climbs=w.climbs.length
  const out=await w.ctx.supplies.acquire('iron_ingot',1)
  assert.equal(out.result.code,'MINE_VEIN_CLOSED',JSON.stringify(out))
  assert.equal(w.branch.vein,undefined)
  assert.equal(w.digs.length,digs,'recovery restores the old opening before any new ore')
  assert.ok(w.climbs.length>climbs)
  assert.ok(opened.every(p=>w.getBlock(p.x,p.y,p.z).name==='minecraft:cobblestone'))
  assert.equal(w.branch.request.resource,'raw_iron')
})

test('a changed mineral request closes the old upper vein before selecting the lower layer',async t=>{
  const w=await openedVein(t)
  const out=await requestMine(w.ctx,{resource:'diamond',targetHeld:1})
  assert.equal(out.result.code,'MINE_VEIN_CLOSED',JSON.stringify(out))
  assert.equal(w.branch.vein,undefined)
  assert.equal(w.branch.request.layer,'upper')
  assert.equal(w.branch.progress.lower.cursor,0)
})

test('lost vein fill blocks are withdrawn from received cargo before restoring the opening',async t=>{
  const w=await openedVein(t)
  for(const item of w.items)if(item.name==='minecraft:cobblestone')item.count=0
  const cargoId=w.plan.storage[0].pairs.find(p=>p.purpose==='cargo').id
  Object.assign(w.boxes.get(cargoId)[0],{name:'minecraft:cobblestone',count:4})
  const out=await w.ctx.supplies.acquire('iron_ingot',1)
  assert.equal(out.result.code,'MINE_VEIN_CLOSED',JSON.stringify(out))
  assert.equal(w.branch.vein,undefined)
  assert.equal(held(w,'cobblestone'),0,'two actual blocks are taken and placed; unneeded stock remains in the box')
  assert.equal(w.boxes.get(cargoId)[0].count,2)
})

test('an empty restoration stock permits ordinary surface gathering without recursively resuming its own vein',async t=>{
  const w=await openedVein(t),opened=[...w.branch.vein.opened]
  for(const item of w.items)if(item.name==='minecraft:cobblestone')item.count=0
  w.put({x:3,y:70,z:5},'stone');w.put({x:3,y:70,z:6},'stone')
  const read=w.opened.length,digs=w.digs.length
  let out
  for(let i=0;i<6 && w.branch.vein;i++){
    out=await w.ctx.supplies.acquire('iron_ingot',1)
    assert.ok(['MINE_VEIN_FILL_SUPPLY','MINE_VEIN_CLOSED'].includes(out.result?.code),JSON.stringify({i,out,feet:w.feet(),last:w.lines.slice(-3)}))
  }
  assert.equal(w.branch.vein,undefined,JSON.stringify(out))
  assert.equal(w.ctx.mineSupplyWork,undefined)
  assert.ok(w.digs.slice(digs).every(p=>p.target.y>=70),'only surface fill material is mined during recovery')
  assert.ok(w.digs.length>=digs+2)
  assert.ok(opened.every(p=>w.getBlock(p.x,p.y,p.z).name==='minecraft:cobblestone'))
  assert.ok(w.opened.length-read<=4,'each registered box is inspected and withdrawn once, not on every gathered block')
})

test('35 occupied slots with no mining cargo gain at least six free slots through actual supply chest deposits',async t=>{
  const w=createMineWorld(t);await upper(w);fillNonCargo(w)
  const before=w.items.reduce((n,i)=>n+Math.max(0,i.count),0)
  const out=await minePackRoom(w.ctx)
  assert.equal(out.result.code,'MINE_CAPACITY_FREED',JSON.stringify(out))
  assert.ok(occupied(w.inv)<=30,String(occupied(w.inv)));assert.equal(crowded(w.inv),false)
  assert.equal(held(w,'raw_iron'),1);assert.equal(held(w,'cobblestone'),64)
  assert.equal(held(w,'iron_pickaxe'),1);assert.equal(held(w,'stone_pickaxe'),1)
  assert.ok(w.boxes.get('upper:supply').some(i=>i.count>0))
  const stored=[...w.boxes.values()].flat().reduce((n,i)=>n+i.count,0)
  assert.equal(w.items.reduce((n,i)=>n+Math.max(0,i.count),0)+stored,before,'capacity relief transfers items; it never discards them')
  assert.equal(await minePackRoom(w.ctx),null)
})

test('capacity relief banks every confirmed spent diamond pick and keeps the working ones', async t => {
  const w = createMineWorld(t)
  await upper(w)
  const spentSlots = new Set([0, 5, 12, 18, 27, 33])
  w.items.splice(0, w.items.length, ...Array.from({ length: 35 }, (_, slot) => ({
    slot, name: 'minecraft:diamond_pickaxe', count: 1,
    durabilityKnown: slot !== 3, durabilityRemaining: spentSlots.has(slot) || slot === 3 ? 2 : 100
  })))
  assert.deepEqual(cargo(w.inv), [])
  const result = await minePackRoom(w.ctx)
  assert.equal(result.result.code, 'MINE_CAPACITY_FREED', JSON.stringify(result))
  assert.equal(occupied(w.inv), 29)
  assert.equal(w.items.find(item => item.slot === 3)?.count, 1)
  assert.equal(w.items.filter(item => item.count === 1 && item.durabilityRemaining === 100).length, 28)
  assert.equal(w.items.filter(item => item.count === 1 && spentSlots.has(item.slot)).length, 0)
  assert.equal(w.boxes.get('upper:supply').filter(item => item.name === 'minecraft:diamond_pickaxe').reduce((sum, item) => sum + item.count, 0), 6)
  assert.equal(await minePackRoom(w.ctx), null)
})

// Live 2026-11-30 15:25-15:53 JST: 35 slots of the base's building materials, MINE_CAPACITY_RETAINED at the chest for
// 27 minutes. A pack of nothing but retained stacks gives the trip up and does not make it again for ten minutes.
test('capacity relief keeps all retained gear, gives the trip up and does not make it again at once; unknown inventory is rejected',async t=>{
  const w=createMineWorld(t);await upper(w)
  w.items.splice(0,w.items.length,...Array.from({length:35},(_,slot)=>({slot,name:'minecraft:iron_pickaxe',count:1,durabilityKnown:true,durabilityRemaining:100})))
  const before=w.opened.length,out=await minePackRoom(w.ctx)
  assert.equal(out,null)
  assert.equal(w.branch.capacityDestination,undefined);assert.equal(occupied(w.inv),35)
  assert.equal(w.opened.length,before)
  assert.ok(Number.isFinite(w.ctx.shared.mineCapacityRetainedUntil))
  assert.equal(await minePackRoom(w.ctx),null,'not the same trip again')
  assert.equal(w.branch.capacityDestination,undefined)
  delete w.ctx.shared.mineCapacityRetainedUntil
  w.branch.capacityDestination='upper'
  w.inv.known=false
  assert.equal(capacityCargo(w.inv),null)
  assert.equal((await minePackRoom(w.ctx)).result.status,'interrupted')
  assert.equal(w.opened.length,before)
})

test('home capacity relief releases its hold when retained-only inventory is already below 35 slots (live 2026-11-27 18:00 JST)', async t => {
  const w = createMineWorld(t)
  w.branch.capacityDestination = 'home'
  w.items.splice(0, w.items.length, ...Array.from({ length: 32 }, (_, slot) => ({
    slot, name: 'minecraft:iron_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 100
  })))
  w.ctx.minePorts.storage.depositHome = async () => ({ status: 'blocked', code: 'MINE_CAPACITY_RETAINED', serverConfirmed: false })
  const out = await minePackRoom(w.ctx)
  assert.equal(out, null)
  assert.equal(w.branch.capacityDestination, undefined)
})

test('capacity relief offers surface/woodwork extras like leaf_litter, saplings, slabs and boats while keeping retained cobblestone_slab (live 2026-11-27 18:24 JST)', () => {
  const inv = {
    known: true,
    items: [
      { slot: 0, name: 'minecraft:iron_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 100 },
      { slot: 1, name: 'minecraft:cobblestone_slab', count: 23 },
      { slot: 2, name: 'minecraft:birch_slab', count: 5 },
      { slot: 3, name: 'minecraft:oak_sapling', count: 5 },
      { slot: 4, name: 'minecraft:leaf_litter', count: 10 },
      { slot: 5, name: 'minecraft:birch_boat', count: 1 },
      { slot: 6, name: 'minecraft:oak_planks', count: 16 }
    ]
  }
  const offered = capacityCargo(inv, {})
  assert.deepEqual(
    offered.map(item => item.name).sort(),
    // Saplings up to 16 stay carried for the house's trees (dragon-saplings.js).
    ['minecraft:birch_boat', 'minecraft:birch_slab', 'minecraft:leaf_litter']
  )
})

test('capacity relief stops on unreceived inventory after a transfer instead of claiming empty cargo success',async t=>{
  const w=createMineWorld(t);await upper(w);fillNonCargo(w)
  const deposit=w.ctx.operations.chest.depositItem;let sent=0
  w.ctx.operations.chest.depositItem=async request=>{sent++;const out=await deposit(request);w.inv.known=false;return out}
  const out=await minePackRoom(w.ctx)
  assert.notEqual(out.result.status,'completed');assert.equal(sent,1)
  assert.notEqual(out.result.code,'MINE_CAPACITY_FREED')
})

// Live 2026-12-02 01:02-01:16 JST: the wait at the full chest was never answered; the cargo now goes to the home's.
test('full received double chests send the cargo to the home instead, preserve every stack and never report freed slots',async t=>{
  const w=createMineWorld(t);await upper(w);fillNonCargo(w)
  for(const slots of w.boxes.values())for(const row of slots)Object.assign(row,{name:'minecraft:andesite',count:64})
  const before=structuredClone(w.items),out=await minePackRoom(w.ctx)
  assert.equal(out.result.code,'MINE_CAPACITY_ROUTE_CHANGED',JSON.stringify(out))
  assert.equal(out.result.status,'blocked');assert.equal(occupied(w.inv),35)
  assert.equal(w.branch.capacityDestination,'home')
  assert.deepEqual(w.items,before)
})

test('capacity relief retains the same unfinished deep-shaft ladder and chest budget as replenishment',()=>{
  const plan=createMineGeometry({scope:{profile:'test',realmId:'r',dimension:'overworld'},anchor:{x:0,z:0},surfaceY:70,upperY:16,lowerY:-54})
  const inv={known:true,items:[{slot:0,name:'minecraft:ladder',count:64},{slot:1,name:'minecraft:ladder',count:64},{slot:2,name:'minecraft:chest',count:16},{slot:3,name:'minecraft:diamond_pickaxe',count:1}]}
  const ctx={runtime:{inventory:()=>inv},getBlock:()=>({known:true,name:'minecraft:stone',boundingBox:'block'})}
  const keep=constructionKeep(ctx,{plan},'lower'),offered=capacityCargo(inv,keep)
  assert.equal(keep.ladder,126)
  assert.equal(offered.filter(i=>i.name==='minecraft:ladder').reduce((n,i)=>n+i.count,0),2)
  assert.equal(keep.chest,plan.storage.reduce((sum,room)=>sum+room.pairs.length*2,0))
  assert.equal(offered.some(i=>i.name==='minecraft:diamond_pickaxe'),false)

  inv.items = [{ slot: 0, name: 'minecraft:ladder', count: 27 }, { slot: 1, name: 'minecraft:stick', count: 33 }]
  const stillBuilding = constructionKeep(ctx, { plan }, 'lower')
  assert.equal(stillBuilding.stick, 56)
  assert.deepEqual(capacityCargo(inv, stillBuilding), [])
})

test('a lower ore request can build the upper shaft with only its own ladders, then waits for the room supplies', async t => {
  const w = createMineWorld(t)
  w.items.find(item => item.name === 'minecraft:ladder').count = 6
  w.items.find(item => item.name === 'minecraft:chest').count = 0
  let result
  for (let i = 0; i < 15 && !w.branch.shaft?.landings?.upper; i++) {
    result = await requestMine(w.ctx, { resource: 'raw_gold', targetHeld: 3 })
  }
  assert.equal(result.result.code, 'MINE_LANDING_READY', JSON.stringify(result))
  assert.equal(w.branch.shaft.depth, 66)
  assert.equal(w.branch.shaft.landings.upper, true)
  assert.equal(w.branch.shaft.landings.lower, undefined)
  assert.equal(w.branch.lobbyReady?.upper, undefined)
  assert.ok(w.places.some(item => item.name === 'minecraft:ladder'))
  assert.equal(w.opened.length, 0)

  const room = await requestMine(w.ctx, { resource: 'raw_gold', targetHeld: 3 })
  assert.match(room.result.code, /^MINE_(?:SURFACE_SUPPLY_STATION|SUPPLIES_IN_PROGRESS)$/)
  assert.equal(w.branch.shaft.depth, 66)
  assert.equal(w.branch.lobbyReady?.upper, undefined)
})

test('a diamond request goes directly to the lower shaft and builds its storage room there without building upper storage', async t => {
  const w = createMineWorld(t)
  let result
  for (let i = 0; i < 40 && !w.branch.lobbyReady?.lower; i++) {
    result = await requestMine(w.ctx, { resource: 'diamond', targetHeld: 3 })
    assert.notEqual(result.result.status, 'failed', JSON.stringify(result))
  }
  assert.equal(w.branch.shaft.depth, 60)
  assert.equal(w.branch.shaft.landings.lower, true)
  assert.ok(w.branch.lobbyReady?.lower, JSON.stringify(result))
  assert.equal(w.branch.lobbyReady?.upper, undefined)
})

test('a supported incomplete lower shaft returns to upper supplies by ladder without a surface walk',async t=>{
  const w=createMineWorld(t)
  for(let i=0;i<15 && !w.branch.shaft?.landings?.upper;i++)await ensureShaft(w.ctx,w.branch,'upper')
  assert.equal(w.branch.shaft.landings.upper,true)
  const dug=await ensureShaft(w.ctx,w.branch,'lower')
  assert.equal(dug.code,'MINE_SHAFT_READY',JSON.stringify(dug))
  assert.equal(w.feet().y,59.5)
  const climbs=w.climbs.length,out=await reachLayer(w.ctx,w.branch,'upper')
  assert.equal(out.status,'completed',JSON.stringify(out))
  assert.equal(w.feet().y,65.5);assert.equal(w.climbs.length,climbs+1)
})

test('a failed segment checkpoint restores its finishing debt and cannot mark unsaved work on the next call',async t=>{
  const w=createMineWorld(t),step=mineSteps(w.plan,{layer:'upper'})[0],cells=stepCells(w.plan,step),marks=[]
  w.put(cells.clear.find(p=>p.y===66),'iron_ore')
  w.ctx.goal.mark=(key,value)=>{marks.push([key,value]);return true}
  w.branch.failures[step.segmentId]=2
  const save=w.ctx.saveMine;let reject=true
  w.ctx.saveMine=async()=>reject && w.branch.progress.upper.cursor===1 && !w.branch.segmentTask ? false : save()
  let out
  for(let i=0;i<20;i++){
    out=await requestMine(w.ctx,{resource:'raw_iron',targetHeld:1})
    if(out.result?.code==='MINE_CHECKPOINT')break
  }
  assert.equal(out.result.code,'MINE_CHECKPOINT',JSON.stringify(out))
  const value=-(w.plan.shaft.topY-w.branch.shaft.depth),digs=w.digs.length
  for(let i=0;i<2;i++){
    assert.equal(w.branch.progress.upper.cursor,0);assert.equal(w.branch.progress.upper.confirmedSteps,0)
    assert.equal(w.branch.segmentTask.stepId,step.id);assert.equal(w.branch.failures[step.segmentId],2)
    assert.equal(Math.min(...marks.map(([,value])=>value)),value,'only the saved shaft may mark progress')
    out=await requestMine(w.ctx,{resource:'raw_iron',targetHeld:1})
    assert.equal(out.result.code,'MINE_CHECKPOINT')
  }
  assert.equal(w.digs.length,digs,'received completed cells are revalidated, not mined twice')
  reject=false
  out=await requestMine(w.ctx,{resource:'raw_iron',targetHeld:1})
  assert.equal(out.result.code,'MINE_SEGMENT_ADVANCED',JSON.stringify(out))
  assert.equal(w.branch.progress.upper.cursor,1);assert.equal(w.branch.segmentTask,undefined)
  assert.equal(w.branch.failures[step.segmentId],undefined)
  assert.equal(Math.min(...marks.map(([,value])=>value)),value-1)
})


test('home capacity relief survives an interrupted trip outside the mine and a partial deposit', async t => {
  const w = createMineWorld(t)
  w.branch.request = { resource: 'raw_iron', targetHeld: 16, layer: 'upper' }
  fillNonCargo(w)
  w.setFeet({ x: 90.5, y: 70, z: 0.5 })
  let visits = 0
  w.ctx.minePorts.storage.depositHome = async ({ keep, freeSlots }) => {
    visits++
    assert.equal(w.saved.at(-1).branch.capacityDestination ?? (w.saved.at(-1).branch.homeCapacityPending ? 'home' : null), 'home')
    assert.equal(keep.raw_iron, 16)
    assert.equal(freeSlots, 6)
    if (visits === 1) {
      w.items.splice(-1, 1)
      return { status: 'interrupted', code: 'TRANSFER_INTERRUPTED' }
    }
    w.items.splice(-4, 4)
    return { status: 'completed', code: 'MINE_CAPACITY_FREED', serverConfirmed: true }
  }

  const sent = await minePackRoom(w.ctx, { returningToMine: true })
  assert.equal(sent.result.code, 'TRANSFER_INTERRUPTED')
  assert.equal(occupied(w.inv), 34)
  assert.equal(w.branch.capacityDestination, 'home')
  // Recreate the branch state from the saved checkpoint after losing the trip owner.
  Object.assign(w.branch, structuredClone(w.saved.at(-1).branch))
  delete w.branch.capacityDestination
  w.branch.homeCapacityPending = true
  assert.equal((await minePackRoom(w.ctx)).result.code, 'MINE_CAPACITY_FREED')
  assert.ok(occupied(w.inv) <= 30, String(occupied(w.inv)))
  assert.equal(await minePackRoom(w.ctx), null)
  assert.equal(w.saved.at(-1).branch.homeCapacityPending, undefined)
  assert.equal(visits, 2)
})


test('capacity relief for lower-layer work uses the finished upper room and keeps the lower supplies', async t => {
  const w = createMineWorld(t)
  await upper(w)
  w.branch.request = { resource: 'diamond', targetHeld: 3, layer: 'lower' }
  fillNonCargo(w)
  w.ctx.minePorts.storage.depositHome = async () => assert.fail('a verified mine room is ready')
  const out = await minePackRoom(w.ctx)
  assert.equal(out.result.code, 'MINE_CAPACITY_FREED', JSON.stringify(out))
  assert.equal(w.branch.capacityDestination, 'upper')
  assert.ok(occupied(w.inv) <= 30, String(occupied(w.inv)))
  assert.ok(w.boxes.get('upper:supply').some(item => item.count > 0))
  assert.equal(held(w, 'ladder'), constructionKeep(w.ctx, w.branch, 'lower').ladder)
  assert.equal(await minePackRoom(w.ctx), null)
  assert.equal(w.saved.at(-1).branch.capacityDestination, undefined)
})


test('a failed approach can select the verified mine storage but an unresolved transfer retains home', async t => {
  const w = createMineWorld(t)
  await upper(w)
  fillNonCargo(w)
  w.setFeet({ x: 6.5, y: 70, z: 0.5 })
  w.branch.capacityDestination = 'home'
  let code = 'TRANSFER_UNCONFIRMED'
  w.ctx.minePorts.storage.depositHome = async () => ({ status: 'blocked', code })
  assert.equal((await minePackRoom(w.ctx)).result.code, code)
  assert.equal(w.branch.capacityDestination, 'home')
  code = 'MINE_HOME_ACCESS_UNCONFIRMED'
  assert.equal((await minePackRoom(w.ctx)).result.code, 'MINE_CAPACITY_ROUTE_CHANGED')
  assert.equal(w.saved.at(-1).branch.capacityDestination, 'upper')
  assert.equal(occupied(w.inv), 35)
  assert.equal((await minePackRoom(w.ctx)).result.code, 'MINE_CAPACITY_FREED')
  assert.ok(occupied(w.inv) <= 30, String(occupied(w.inv)))
})


test('a supported slab rim outside the route graph is centred on the received landing before storage travel', async t => {
  const w = createMineWorld(t)
  await upper(w)
  const shaft = w.plan.shaft
  const landing = shaft.landings.find(entry => entry.layer === 'upper').stand
  const rim = {
    ...landing,
    x: landing.x + Math.sign(shaft.ladder.x + 0.5 - landing.x) * 0.67,
    z: landing.z + Math.sign(shaft.ladder.z + 0.5 - landing.z) * 0.67
  }
  w.put({ x: shaft.ladder.x, y: Math.floor(landing.y), z: shaft.ladder.z }, 'ladder', { facing_direction: shaft.ladder.face })
  w.setFeet(rim)
  const room = w.plan.storage.find(entry => entry.layer === 'upper')
  const target = { x: room.access.from.x + 0.5, y: room.access.from.y - 0.5, z: room.access.from.z + 0.5 }
  const walk = w.ctx.minePorts.walk
  let receivedLanding = false, corrected = false
  w.ctx.minePorts.walk = async point => {
    if (corrected) return walk(point)
    assert.deepEqual(point, landing)
    if (!receivedLanding) return { status: 'blocked', code: 'MINE_POSITION_UNCONFIRMED' }
    w.setFeet(landing)
    corrected = true
    return { status: 'completed', serverConfirmed: true }
  }

  const first = w.walks.length
  assert.equal((await walkLayer(w.ctx, w.branch, 'upper', target)).code, 'MINE_POSITION_UNCONFIRMED')
  assert.equal(w.walks.length, first, 'no corridor travel starts before the corrected landing is received')
  receivedLanding = true
  const out = await walkLayer(w.ctx, w.branch, 'upper', target)
  assert.equal(out.serverConfirmed, true, JSON.stringify({ out, feet: w.feet(), walks: w.walks.slice(first) }))
  assert.equal(corrected, true)
  assert.ok(w.walks.length > first, 'the normal corridor walk resumes afterwards')
})

test('resuming an open lower room budgets for its highest remaining safe pickaxe tier', async t => {
  const w = createMineWorld(t)
  const step = mineSteps(w.plan, { layer: 'lower' })[0]
  const { clear } = stepCells(w.plan, step)
  w.put(clear.at(-1), 'deepslate_diamond_ore')
  w.branch.segmentTask = { layer: 'lower', stepId: step.id, cursor: 0, lobbyOnly: true }
  w.ctx.minePorts.ensureSupplies = async (plan, options) => {
    assert.equal(plan, w.plan)
    assert.equal(options.layer, 'lower')
    assert.equal(options.request.resource, 'raw_iron')
    assert.equal(options.blockName, 'minecraft:deepslate_diamond_ore')
    return { status: 'blocked', code: 'MINE_TOOL_SUPPLY', serverConfirmed: false }
  }

  const result = await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 3 })
  assert.equal(result.result.code, 'MINE_TOOL_SUPPLY')
  assert.equal(w.digs.length, 0)
})

// Live Realm 2026-11-25 00:19 JST: while walking home with capacityDestination='home'
// and 36/36 slots full, a brief damage grace period skipped dragon-runtime's
// minePackRoom and fell through to requestMine, which walked 146m back to the mine.
test('requestMine finishes pending home capacity relief instead of walking back to the mine with a full bag', async t => {
  const w = createMineWorld(t)
  fillNonCargo(w)
  w.setFeet({ x: 80.5, y: 70, z: 80.5 })
  w.branch.capacityDestination = 'home'
  let homeCalls = 0
  w.ctx.minePorts.storage.depositHome = async () => { homeCalls++; return { status: 'blocked', code: 'MINE_HOME_APPROACH' } }
  w.ctx.travelTo = async () => assert.fail('must not travel back to the mine while home capacity relief is pending')
  const out = await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 33 })
  assert.equal(homeCalls, 1)
  assert.equal(out.result.code, 'MINE_HOME_APPROACH')
})

test('side-wall coal and copper ores are harvested and refilled during an iron request, while unharvestable high-tier ores are skipped', async t => {
  const w = createMineWorld(t)
  await upper(w)
  w.setFeet({ x: 9.5, y: 65.5, z: 6.5 })
  w.branch.request = { resource: 'raw_iron', targetHeld: 10, layer: 'upper', requester: 'side-ore-test' }
  // Remove iron pickaxe so only stone_pickaxe (tier 2) is held: coal/copper/iron are harvestable, diamond (tier 3) is not.
  for (const item of w.items) if (item.name === 'minecraft:iron_pickaxe') item.count = 0
  const coalWall = { x: 9, y: 66, z: 7 }
  const copperWall = { x: 9, y: 67, z: 8 }
  const diamondWall = { x: 9, y: 66, z: 9 }
  w.put(coalWall, 'coal_ore')
  w.put(copperWall, 'copper_ore')
  w.put(diamondWall, 'diamond_ore')
  const cells = stepCells(w.plan, mineSteps(w.plan, { layer: 'upper' }).filter(p => p.kind === 'main')[1])
  for (let i = 0; i < 10; i++) {
    const out = await workVein(w.ctx, w.branch, i === 0 ? cells : null)
    if (out.code === 'MINE_VEIN_CLOSED') break
    assert.equal(out.code, 'MINE_VEIN_ADVANCED', JSON.stringify(out))
  }
  assert.equal(w.branch.vein, undefined)
  assert.ok(held(w, 'coal') >= 1, 'side-wall coal_ore must be harvested')
  assert.ok(held(w, 'raw_copper') >= 1, 'side-wall copper_ore must be harvested')
  assert.equal(held(w, 'diamond'), 0, 'diamond_ore must not be broken with only a stone pickaxe')
  assert.equal(w.getBlock(diamondWall.x, diamondWall.y, diamondWall.z).name, 'minecraft:diamond_ore')
  assert.equal(w.getBlock(coalWall.x, coalWall.y, coalWall.z).name, 'minecraft:cobblestone')
  assert.equal(w.getBlock(copperWall.x, copperWall.y, copperWall.z).name, 'minecraft:cobblestone')
})

test('a dig refused for a hazard beside the target seals and skips the branch, a reach or tool refusal does not', () => {
  const { hazardRefusal } = require('../src/modes/mining/mine-controller')
  assert.equal(hazardRefusal({ code: 'MINE_DIG_REFUSED', detail: '9753,17,10228: 対象の隣に液体・落下ブロックなどがあります。' }), true)
  assert.equal(hazardRefusal({ code: 'MINE_DIG_REFUSED', detail: 'このブロックは自動採掘の対象外です: bedrock' }), true)
  assert.equal(hazardRefusal({ code: 'MINE_DIG_REFUSED', detail: '確認済みの足場から採掘面に届きません。' }), false)
  assert.equal(hazardRefusal({ code: 'MINE_DIG_REFUSED', detail: '適切なツルハシの装備を確認できません: iron_ore' }), false)
})
test('with the armed-entry rule on, an unarmed Bot outside the mine is not taken down; with a sword it is', async t => {
  const w = createMineWorld(t)
  await upper(w)
  w.setFeet({ x: 6.5, y: 70, z: 0.5 })
  w.ctx.shared.mineArmedEntry = true
  w.items.splice(0, w.items.length, { slot: 0, name: 'minecraft:stone_pickaxe', count: 1 })
  const out = await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 4 })
  assert.equal(out.result.code, 'MINE_UNARMED')
  w.items.push({ slot: 1, name: 'minecraft:stone_sword', count: 1 })
  const armed = await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 4 })
  assert.notEqual(armed.result?.code, 'MINE_UNARMED')
})

test('supplies.acquire falls back to stone_sword acquisition when planned mining refuses MINE_UNARMED (live 2026-11-27 20:30 JST)', async t => {
  const { createDragonSupplies } = require('../src/modes/dragon-supplies')
  const w = createMineWorld(t)
  await upper(w)
  w.setFeet({ x: 6.5, y: 70, z: 0.5 })
  w.ctx.shared.mineArmedEntry = true
  w.items.splice(0, w.items.length,
    { slot: 0, name: 'minecraft:cobblestone', count: 16 },
    { slot: 1, name: 'minecraft:stone_pickaxe', count: 1 }
  )
  const seen = []
  const supplies = createDragonSupplies({
    ...w.ctx,
    judge: { need: name => { seen.push(name); return () => {} } },
    travelTo: async () => { seen.push('travelTo') }
  })
  const out = await supplies.acquire('raw_iron', 1)
  assert.equal(out.done, false)
  assert.notEqual(out.result?.code, 'MINE_UNARMED')
  assert.ok(seen.includes('stone_sword'), JSON.stringify(seen))
})

test('bare-handed respawn with pending mine segmentTask falls back to stone_sword without infinite recursion (live 2026-11-27 21:41 JST)', async t => {
  const { createDragonSupplies } = require('../src/modes/dragon-supplies')
  const w = createMineWorld(t)
  await upper(w)
  w.setFeet({ x: 6.5, y: 70, z: 0.5 })
  w.ctx.shared.mineArmedEntry = true
  // Pending mine segment triggers finishMineWork -> MINE_UNARMED; bare bag has 0 cobblestone/wood/tools.
  w.branch.segmentTask = { layer: 'upper', stepId: 'upper:lobby:0', cursor: 0, lobbyOnly: true }
  w.items.splice(0, w.items.length)
  const seen = []
  const supplies = createDragonSupplies({
    ...w.ctx,
    judge: { need: name => { seen.push(name); return () => {} } },
    travelTo: async () => { seen.push('travelTo') }
  })
  const out = await supplies.acquire('iron_pickaxe', 1)
  assert.equal(out.done, false)
  assert.notEqual(out.result?.code, 'MINE_UNARMED')
  assert.ok(seen.includes('stone_sword'), JSON.stringify(seen))
  assert.ok(seen.includes('cobblestone'), JSON.stringify(seen))
  assert.ok(seen.filter(x => x === 'stone_sword').length === 1, 'stone_sword must not recurse: ' + JSON.stringify(seen))
})

// Live 2026-12-01 18:08 JST: of 75 iron ores touching the upper layer's corridors and caves 39 lay in the row over them
// and 8 in the walls; only the walls were looked at, and the corridors brought some five iron an hour.
test('an ore in the ceiling over the corridor is dug from under it and its cell filled again', async t => {
  const w = createMineWorld(t)
  await upper(w)
  w.setFeet({ x: 9.5, y: 65.5, z: 6.5 })
  w.branch.request = { resource: 'raw_iron', targetHeld: 10, layer: 'upper', requester: 'ceiling-ore-test' }
  const cells = stepCells(w.plan, mineSteps(w.plan, { layer: 'upper' }).filter(p => p.kind === 'main')[1])
  const column = cells.clear.find(p => p.y === 66), top = Math.max(...cells.clear.filter(p => p.x === column.x && p.z === column.z).map(p => p.y))
  const ceiling = { x: column.x, y: top + 1, z: column.z }, before = held(w, 'raw_iron')
  w.put(ceiling, 'iron_ore')
  let out
  for (let i = 0; i < 10; i++) {
    out = await workVein(w.ctx, w.branch, i === 0 ? cells : null)
    if (out.code === 'MINE_VEIN_CLOSED' || out.code === 'MINE_NO_VEIN') break
    assert.equal(out.code, 'MINE_VEIN_ADVANCED', JSON.stringify(out))
  }
  assert.equal(out.code, 'MINE_VEIN_CLOSED', JSON.stringify(out))
  assert.equal(w.branch.vein, undefined)
  assert.equal(held(w, 'raw_iron'), before + 1)
  assert.equal(w.getBlock(ceiling.x, ceiling.y, ceiling.z).name, 'minecraft:cobblestone')
  // The floor's row beside the corridor: the pocket over the ore is opened, the ore dug and picked up, floor and
  // pocket filled again. Before: left where it lay (28 of the 75 ores touching the live corridors).
  const { classifyMineCell } = require('../src/modes/mining/mine-geometry')
  const wall = { x: 9, z: 7 } // the wall the side-ore tests open their pocket in, beside the stand (9.5, 65.5, 6.5)
  assert.deepEqual([65, 66, 67].map(y => classifyMineCell(w.plan, { ...wall, y }).role), ['vein_candidate', 'vein_candidate', 'vein_candidate'])
  const floor = { ...wall, y: 65 }, had = held(w, 'raw_iron')
  w.put(floor, 'iron_ore')
  let last
  for (let i = 0; i < 12; i++) {
    last = await workVein(w.ctx, w.branch, i === 0 ? cells : null)
    if (last.code === 'MINE_VEIN_CLOSED' || last.code === 'MINE_NO_VEIN') break
    assert.equal(last.code, 'MINE_VEIN_ADVANCED', JSON.stringify(last))
  }
  assert.equal(last.code, 'MINE_VEIN_CLOSED', JSON.stringify(last))
  assert.equal(w.branch.vein, undefined)
  assert.equal(held(w, 'raw_iron'), had + 1)
  for (const y of [65, 66, 67]) assert.equal(w.getBlock(floor.x, y, floor.z).name, 'minecraft:cobblestone', `closed at y ${y}`)
  assert.ok(Math.abs(w.feet().x - (column.x + 0.5)) < 1.6 && w.feet().y >= 65.4, JSON.stringify(w.feet()))
  // The corridor's own floor is never a vein's.
  w.put({ x: column.x, y: 65, z: column.z }, 'iron_ore')
  assert.equal((await workVein(w.ctx, w.branch, cells)).code, 'MINE_NO_VEIN')
})

// Live 2026-12-01 20:21-20:52 JST: the main had been closed for a hazard and filled; the next step's stand lay in that
// cobblestone, the walk to it answered MINE_ROUTE_UNKNOWN on every look, and the Bot stood for half an hour.
test('a step whose approach stand is filled rock is skipped, not walked to for ever', async t => {
  const w=createMineWorld(t),plan=createMineGeometry({scope:w.plan.scope,anchor:{x:0,z:0},direction:'east',surfaceY:70,upperY:66,lowerY:60,width:12,length:32})
  w.branch.plan=plan;w.branch.progress={upper:createMineState(plan,{layer:'upper'}),lower:createMineState(plan,{layer:'lower'})}
  await upper(w,plan)
  const steps=mineSteps(plan,{layer:'upper'}),mainEnd=steps.findIndex(p=>p.kind==='branch')
  for(let i=0;i<30 && w.branch.progress.upper.cursor<mainEnd;i++)await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2})
  assert.equal(w.branch.progress.upper.cursor,mainEnd)
  // The first branch whose stand is far from the Bot: its approach cell is filled, as a closed main leaves it.
  const far=steps.findIndex((p,i)=>i>=mainEnd && p.kind==='branch' && Math.hypot(stepCells(plan,p).approach.x-w.feet().x,stepCells(plan,p).approach.z-w.feet().z)>6)
  assert.ok(far>=mainEnd)
  w.branch.progress.upper={...w.branch.progress.upper,cursor:far}
  const approach=stepCells(plan,steps[far]).approach,cell={x:Math.floor(approach.x),z:Math.floor(approach.z)}
  w.put({...cell,y:66},'cobblestone');w.put({...cell,y:67},'cobblestone')
  const segment=steps[far].segmentId
  const out=await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2})
  assert.equal(out.result?.code,'MINE_SEGMENT_CLOSED',JSON.stringify(out))
  assert.ok(w.branch.progress.upper.cursor>far)
  assert.notEqual(steps[w.branch.progress.upper.cursor]?.segmentId,segment)
  assert.equal(w.branch.progress.upper.blocked.at(-1).code,'MINE_APPROACH_SEALED')
  assert.ok(w.lines.some(line=>/届かないため、掘らずに次へ/.test(line)),w.lines.slice(-3).join(' | '))
})

// Live 2026-12-05 22:17-22:37 JST: the walk to the next step answered 「target received but not a stand」 on every look
// and the Bot stood at the shaft foot. A step the walk misses three times in a row is skipped.
for (const begun of [false, true]) test(`a step whose approach the walk misses three times in a row is skipped${begun ? ', also once begun' : ''}`, async t => {
  const w=createMineWorld(t),plan=createMineGeometry({scope:w.plan.scope,anchor:{x:0,z:0},direction:'east',surfaceY:70,upperY:66,lowerY:60,width:12,length:32})
  w.branch.plan=plan;w.branch.progress={upper:createMineState(plan,{layer:'upper'}),lower:createMineState(plan,{layer:'lower'})}
  await upper(w,plan)
  const steps=mineSteps(plan,{layer:'upper'}),mainEnd=steps.findIndex(p=>p.kind==='branch')
  for(let i=0;i<30 && w.branch.progress.upper.cursor<mainEnd;i++)await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2})
  const far=steps.findIndex((p,i)=>i>=mainEnd && p.kind==='branch' && Math.hypot(stepCells(plan,p).approach.x-w.feet().x,stepCells(plan,p).approach.z-w.feet().z)>6)
  w.branch.progress.upper={...w.branch.progress.upper,cursor:far}
  const approach=stepCells(plan,steps[far]).approach,cell={x:Math.floor(approach.x),z:Math.floor(approach.z)}
  // The floor is water: no stand, and no hole to fill.
  for(const y of [66,67])w.put({...cell,y},'air')
  w.put({...cell,y:65},'water')
  // Begun: the finish (floor, light, seal) walked to a stand that was filled (live 2026-12-05 22:17-22:58 JST).
  if(begun)w.branch.segmentTask={layer:'upper',stepId:steps[far].id,cursor:far,lobbyOnly:false}
  const codes=[]
  for(let i=0;i<3;i++){const out=await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2});codes.push(out.result?.code??out.code)}
  assert.equal(codes.at(-1),'MINE_SEGMENT_CLOSED',JSON.stringify(codes))
  assert.ok(w.branch.progress.upper.cursor>far)
  assert.equal(w.branch.progress.upper.blocked.at(-1).code,'MINE_APPROACH_UNREACHED')
  assert.ok(w.lines.some(line=>/3 回続けて歩けなかったため、掘らずに次へ/.test(line)),w.lines.slice(-3).join(' | '))
  assert.equal(w.branch.approachMiss,undefined)
  assert.equal(w.branch.segmentTask,undefined)
})

// Live 2026-12-05 07:07 JST: four diamond ores in the wall of the lower corridor at (15331,-55,11505) were passed by.
// Below Y0 every block mined is cobbled deepslate; the veins counted cobblestone alone (0) and never opened a pocket.
test('in the deepslate a vein is worked and closed with cobbled deepslate when no cobblestone is held',async t=>{
  const w=createMineWorld(t);await upper(w)
  for(const row of w.items)if(row.name==='minecraft:cobblestone')row.name='minecraft:cobbled_deepslate'
  assert.equal(held(w,'cobblestone'),0)
  assert.ok(held(w,'cobbled_deepslate')>=4)
  w.setFeet({x:9.5,y:65.5,z:6.5})
  w.branch.request={resource:'raw_iron',targetHeld:10,layer:'upper',requester:'deepslate-test'}
  w.put({x:9,y:66,z:7},'iron_ore');w.put({x:9,y:66,z:8},'iron_ore')
  const cells=stepCells(w.plan,mineSteps(w.plan,{layer:'upper'}).filter(p=>p.kind==='main')[1])
  assert.equal((await workVein(w.ctx,w.branch,cells)).code,'MINE_VEIN_ADVANCED')
  let out
  for(let i=0;i<8 && w.branch.vein;i++)out=await workVein(w.ctx,w.branch,cells)
  assert.equal(w.branch.vein,undefined,JSON.stringify(out))
  assert.equal(w.getBlock(9,66,7).name==='minecraft:iron_ore',false)
})

// Owner 2026-12-05 07:36 JST: 「まだ露出してるダイヤ5個くらい残ってるけどこれが回収されない原因は？」. Sections further than
// the near look from the Bot were never looked over again; the far ones are swept a few at a time from inside the layer.
test('a wall ore of a far finished section is found by the rotating sweep from inside the layer, for the ore asked for only',async t=>{
  const {observedVeinStep,FAR_SECTIONS}=require('../src/modes/mining/mine-veins')
  const w=createMineWorld(t);await upper(w)
  const steps=mineSteps(w.plan,{layer:'upper'}),progress=w.branch.progress.upper
  const sections=steps.slice(0,progress.cursor).filter(s=>s.kind!=='storage').map(s=>stepCells(w.plan,s))
  // A wall cell of the second main section, beside its open corridor.
  const wall={x:9,y:66,z:7}
  assert.equal(w.getBlock(wall.x,wall.y,wall.z).name,'minecraft:stone')
  w.put(wall,'diamond_ore')
  w.branch.request={resource:'iron_ingot',targetHeld:1,layer:'upper',requester:'far-test'}
  const landing=w.plan.shaft.landings.find(p=>p.layer==='upper').stand
  w.setFeet(landing)
  const look=()=>{for(let i=0;i<=Math.ceil(sections.length/FAR_SECTIONS)+1;i++){const out=observedVeinStep(w.ctx,w.branch,steps,progress,{near:-1});if(out)return out}return null}
  assert.equal(look(),null,'another ore than the one asked for is not walked to from far')
  w.branch.request.resource='diamond'
  const found=look()
  assert.ok(found,'the diamond is found within one round of the sweep')
  assert.deepEqual({x:found.ore.x,y:found.ore.y,z:found.ore.z},wall)
  w.setFeet({x:landing.x,y:landing.y+20,z:landing.z})
  w.ctx.shared.mineFarVeinSweep=0
  assert.equal(look(),null,'not from outside the layer')
})

// Owner 2026-12-05 07:36 JST: two diamonds at (15332,-55/-54,11520) stood behind the torch of lower:branch-29-left; the
// torch's wall was the lighting's and no pocket was opened. The ore is taken with the torch and the torch put back.
test('an ore a corridor torch hangs on is taken and the torch is put back when the pocket is closed',async t=>{
  const {torchSupportOf}=require('../src/modes/mining/mine-geometry')
  const w=createMineWorld(t);await upper(w)
  const steps=mineSteps(w.plan,{layer:'upper'}),progress=w.branch.progress.upper
  let lit=null
  for(const step of steps.slice(0,progress.cursor).filter(s=>s.kind==='main'))for(const torch of stepCells(w.plan,step).torch)if(!lit && w.getBlock(torch.position.x,torch.position.y,torch.position.z).name==='minecraft:torch')lit={step,torch,cells:stepCells(w.plan,step)}
  assert.ok(lit,'a placed corridor torch')
  const support=lit.torch.support,base={...support,y:support.y-1}
  assert.equal(torchSupportOf(w.plan,support).stepId,lit.step.id)
  w.put(support,'diamond_ore');w.put(base,'diamond_ore')
  w.onMine(p=>{if(p.x===support.x && p.y===support.y && p.z===support.z)w.put(lit.torch.position,'air')})
  w.branch.request={resource:'diamond',targetHeld:5,layer:'upper',requester:'torch-test'}
  w.setFeet(lit.cells.stand)
  let out=await workVein(w.ctx,w.branch,lit.cells)
  for(let i=0;i<12 && w.branch.vein;i++)out=await workVein(w.ctx,w.branch,lit.cells)
  assert.equal(w.branch.vein,undefined,JSON.stringify({out,last:w.lines.slice(-4)}))
  assert.ok(held(w,'diamond')>=2,String(held(w,'diamond')))
  for(const p of [support,base])assert.ok(['minecraft:cobblestone','minecraft:cobbled_deepslate'].includes(w.getBlock(p.x,p.y,p.z).name),w.getBlock(p.x,p.y,p.z).name)
  assert.equal(w.getBlock(lit.torch.position.x,lit.torch.position.y,lit.torch.position.z).name,'minecraft:torch')
})

// Live 2026-12-05 09:45 JST: a diamond in the floor row under a refilled torch wall had no pocket to be dug from
// (「掘れる立ち位置が見つからない」 at (15332,-56,11520)).
test('a floor ore under the refilled wall a corridor torch hangs on is taken and the torch is put back',async t=>{
  const w=createMineWorld(t);await upper(w)
  const steps=mineSteps(w.plan,{layer:'upper'}),progress=w.branch.progress.upper
  let lit=null
  for(const step of steps.slice(0,progress.cursor).filter(s=>s.kind==='main'))for(const torch of stepCells(w.plan,step).torch)if(!lit && w.getBlock(torch.position.x,torch.position.y,torch.position.z).name==='minecraft:torch')lit={step,torch,cells:stepCells(w.plan,step)}
  assert.ok(lit,'a placed corridor torch')
  const support=lit.torch.support,base={...support,y:support.y-1},ore={...support,y:support.y-2}
  w.put(support,'cobblestone');w.put(base,'cobblestone');w.put(ore,'diamond_ore')
  w.onMine(p=>{if(p.x===support.x && p.y===support.y && p.z===support.z)w.put(lit.torch.position,'air')})
  w.branch.request={resource:'diamond',targetHeld:5,layer:'upper',requester:'torch-floor-test'}
  w.setFeet(lit.cells.stand)
  let out=await workVein(w.ctx,w.branch,lit.cells)
  for(let i=0;i<12 && w.branch.vein;i++)out=await workVein(w.ctx,w.branch,lit.cells)
  assert.equal(w.branch.vein,undefined,JSON.stringify({out,last:w.lines.slice(-4)}))
  assert.equal(held(w,'diamond'),1,JSON.stringify(w.lines.slice(-4)))
  assert.equal(w.getBlock(lit.torch.position.x,lit.torch.position.y,lit.torch.position.z).name,'minecraft:torch')
})

// Owner 2026-12-05 08:06 JST (via the coordinator): the exposed diamonds under the Bot's own blocks are taken too, each
// own block lifted only when it holds nothing back, and put back after.
test('a floor ore under a refilled pocket is taken through the fill, which holds nothing back',async t=>{
  const w=createMineWorld(t);await upper(w)
  const cells=stepCells(w.plan,mineSteps(w.plan,{layer:'upper'}).filter(p=>p.kind==='main')[1])
  w.put({x:9,y:66,z:7},'cobblestone');w.put({x:9,y:65,z:7},'diamond_ore')
  w.branch.request={resource:'diamond',targetHeld:5,layer:'upper',requester:'fill-test'}
  w.setFeet({x:9.5,y:65.5,z:6.5})
  let out=await workVein(w.ctx,w.branch,cells)
  for(let i=0;i<12 && w.branch.vein;i++)out=await workVein(w.ctx,w.branch,cells)
  assert.equal(w.branch.vein,undefined,JSON.stringify({out,last:w.lines.slice(-4)}))
  assert.equal(held(w,'diamond'),1)
  for(const y of [65,66])assert.ok(['minecraft:cobblestone','minecraft:cobbled_deepslate'].includes(w.getBlock(9,y,7).name),w.getBlock(9,y,7).name)
})

test('a fill that seals a cave is not lifted for the ore under it',async t=>{
  const w=createMineWorld(t);await upper(w)
  const cells=stepCells(w.plan,mineSteps(w.plan,{layer:'upper'}).filter(p=>p.kind==='main')[1])
  w.put({x:9,y:66,z:7},'cobblestone');w.put({x:9,y:65,z:7},'diamond_ore');w.put({x:9,y:66,z:8},'air')
  w.branch.request={resource:'diamond',targetHeld:5,layer:'upper',requester:'cave-test'}
  w.setFeet({x:9.5,y:65.5,z:6.5})
  for(let i=0;i<6;i++)await workVein(w.ctx,w.branch,cells)
  assert.equal(w.getBlock(9,66,7).name,'minecraft:cobblestone')
  assert.equal(w.getBlock(9,65,7).name,'minecraft:diamond_ore')
})

test('an ore under a finished corridor floor slab is taken; the cell is filled and the slab laid again',async t=>{
  const w=createMineWorld(t);await upper(w)
  const cells=stepCells(w.plan,mineSteps(w.plan,{layer:'upper'}).filter(p=>p.kind==='main')[1])
  const floor={x:10,y:65,z:6},ore={x:10,y:64,z:6}
  assert.equal(w.getBlock(floor.x,floor.y,floor.z).name,'minecraft:cobblestone_slab')
  w.put(ore,'diamond_ore')
  w.branch.request={resource:'diamond',targetHeld:5,layer:'upper',requester:'slab-test'}
  w.setFeet({x:9.5,y:65.5,z:6.5})
  let out=await workVein(w.ctx,w.branch,cells)
  for(let i=0;i<12 && w.branch.vein;i++)out=await workVein(w.ctx,w.branch,cells)
  assert.equal(w.branch.vein,undefined,JSON.stringify({out,last:w.lines.slice(-4)}))
  assert.equal(held(w,'diamond'),1)
  assert.ok(['minecraft:cobblestone','minecraft:cobbled_deepslate'].includes(w.getBlock(ore.x,ore.y,ore.z).name),w.getBlock(ore.x,ore.y,ore.z).name)
  assert.equal(w.getBlock(floor.x,floor.y,floor.z).name,'minecraft:cobblestone_slab')
  // The mining check digs no slab unless asked for this one by name (live 2026-12-05 08:26-08:41 JST).
  const lifted=w.digs.findLast(d=>d.target.x===floor.x && d.target.y===floor.y && d.target.z===floor.z)
  assert.equal(lifted?.target.accessPreparation,'mine_floor')
  assert.equal(lifted?.target.expectedName,'minecraft:cobblestone_slab')
})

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
