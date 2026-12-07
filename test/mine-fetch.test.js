'use strict'

// What the mine banked is fetched back from its layer's chest when the surface needs it (owner 2026-12-05 07:09 JST;
// live 12:10-12:40 JST: 18 gravel in the lower room, flint wanted on the surface, gravel 0).
const test=require('node:test'),assert=require('node:assert/strict')
const {createMineWorld}=require('./helpers/branch-mine-world')
const {mineSteps,stepCells}=require('../src/modes/mining/mine-geometry')
const {requestMine,fetchMine}=require('../src/modes/mining/mine-controller')
const {storedLayer}=require('../src/modes/mining/mine-fetch')
const {insideMine}=require('../src/modes/mining/mine-location')
const {constructionKeep}=require('../src/modes/mining/mine-carry')
const held=(w,name)=>w.items.filter(i=>i.name==='minecraft:'+name && i.count>0).reduce((n,i)=>n+i.count,0)
const slots=(name,count)=>Array.from({length:54},(_,slot)=>slot===0?{known:true,slot,count,name:'minecraft:'+name}:{known:true,slot,count:0,name:null})

async function upper(w){
  const step=mineSteps(w.plan,{layer:'upper'}).filter(p=>p.kind==='main')[1]
  w.put(stepCells(w.plan,step).clear.findLast(p=>p.y===66),'iron_ore')
  let out
  for(let i=0;i<40;i++){out=await requestMine(w.ctx,{resource:'raw_iron',targetHeld:1});if(out.done)break}
  assert.equal(out.done,true,JSON.stringify(out))
}

test('gravel banked in the layer chest is fetched for flint, and the Bot climbs out with it',async t=>{
  const w=createMineWorld(t);await upper(w)
  assert.equal(insideMine(w.ctx,w.branch),false)
  assert.equal(await fetchMine(w.ctx,{name:'gravel',target:16}),null,'nothing recorded, no trip')
  const pair=w.plan.storage.find(r=>r.layer==='upper').pairs.find(p=>w.branch.storage?.pairs?.[p.id])
  w.boxes.set(pair.id,slots('gravel',18))
  const p=pair.positions[0]
  w.ctx.shared.playerChestMemory={seen:new Map([[`${p.x},${p.y},${p.z}`,slots('gravel',18)]])}
  assert.deepEqual(storedLayer(w.ctx,w.branch,'gravel'),{layer:'upper',stored:18})
  // An order met but left open (live 13:36-13:43 JST: coal 1/1, no delivered) does not hold the trip.
  w.branch.request={resource:'coal',targetHeld:1,layer:'upper',requester:'early'}
  let out=null
  for(let i=0;i<60;i++){out=await fetchMine(w.ctx,{name:'gravel',target:16});if(out?.result?.code==='MINE_FETCH_DONE' || !out)break}
  assert.equal(out?.result?.code,'MINE_FETCH_DONE',JSON.stringify({out,lines:w.lines.slice(-6)}))
  assert.equal(held(w,'gravel'),16)
  assert.equal(insideMine(w.ctx,w.branch),false,'back on the surface')
  assert.equal(await fetchMine(w.ctx,{name:'gravel',target:32}),null,'read once per deposit revision')
})

test('no trip while the mine sweeps; gravel is kept from deposits while flint is wanted',t=>{
  const w=createMineWorld(t)
  w.branch.request={resource:'raw_gold',targetHeld:5,layer:'upper',sweep:true}
  return fetchMine(w.ctx,{name:'gravel',target:16}).then(out=>{
    assert.equal(out,null)
    assert.equal(constructionKeep(w.ctx,w.branch,'upper',{waterguard:false}).gravel,undefined)
    w.ctx.shared.flintWantedAt=Date.now()
    assert.equal(constructionKeep(w.ctx,w.branch,'upper',{waterguard:false}).gravel,64)
  })
})

test('string banked in a frozen archived mine site is fetched without mutating intent on the frozen site',async t=>{
  const {compactSite}=require('../src/modes/mining/mine-sites')
  const {freeze}=require('../src/common/checkpoint-parts')
  const w=createMineWorld(t);await upper(w)
  const pair=w.plan.storage.find(r=>r.layer==='upper').pairs.find(p=>w.branch.storage?.pairs?.[p.id])
  w.boxes.set(pair.id,slots('string',2))
  const p=pair.positions[0]
  w.ctx.shared.playerChestMemory={seen:new Map([[`${p.x},${p.y},${p.z}`,slots('string',2)]])}
  const archived=freeze(compactSite(w.branch))
  w.ctx.memory.early.mine.sites=freeze([archived])
  delete w.ctx.memory.early.mine.branch
  let out=null
  for(let i=0;i<60;i++){out=await fetchMine(w.ctx,{name:'string',target:3});if(out?.result?.code==='MINE_FETCH_DONE' || !out)break}
  assert.equal(out?.result?.code,'MINE_FETCH_DONE',JSON.stringify({out,lines:w.lines.slice(-6)}))
  assert.equal(held(w,'string'),2)
  assert.equal(insideMine(w.ctx,archived),false,'back on the surface from archived site')
  assert.equal(Object.hasOwn(archived,'intent'),false,'archived site stayed frozen and untouched')
})

test('excludeBranch fetches cobblestone from an archived site without touching the active branch',async t=>{
  const {compactSite}=require('../src/modes/mining/mine-sites')
  const {freeze}=require('../src/common/checkpoint-parts')
  const w=createMineWorld(t);await upper(w)
  const pair=w.plan.storage.find(r=>r.layer==='upper').pairs.find(p=>w.branch.storage?.pairs?.[p.id])
  w.boxes.set(pair.id,slots('cobblestone',64))
  const p=pair.positions[0]
  w.ctx.shared.playerChestMemory={seen:new Map([[`${p.x},${p.y},${p.z}`,slots('cobblestone',64)]])}
  const archived=freeze(compactSite(w.branch))
  w.ctx.memory.early.mine.sites=freeze([archived])
  // Simulate another active branch with an open segmentTask; excludeBranch skips it and uses the archived site.
  w.ctx.memory.early.mine.branch={plan:{...w.plan,id:'other-active-mine'},shaft:{depth:w.plan.shaft.topY},storage:{pairs:{}},segmentTask:{layer:'lower',stepId:'x',cursor:0}}
  const before=held(w,'cobblestone')
  let out=null
  for(let i=0;i<60;i++){out=await fetchMine(w.ctx,{name:'cobblestone',target:before+48,excludeBranch:true});if(out?.result?.code==='MINE_FETCH_DONE' || !out)break}
  assert.equal(out?.result?.code,'MINE_FETCH_DONE',JSON.stringify({out,lines:w.lines.slice(-6)}))
  assert.ok(held(w,'cobblestone')>=before+48)
  assert.equal(insideMine(w.ctx,archived),false,'back on the surface from archived site')
})
