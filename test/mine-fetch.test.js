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

test('the gold trip also picks up the one iron for ignition and stone in the same registered chest', async t => {
  const w = createMineWorld(t)
  await upper(w)
  w.ctx.memory.stage = 'early'
  w.ctx.memory.early.reserveReady = true
  for (const row of w.items) if (['minecraft:raw_iron', 'minecraft:cobblestone'].includes(row.name)) row.count = 0
  w.give('cobblestone', 60)
  const pair = w.plan.storage[0].pairs.find(p => w.branch.storage.pairs[p.id])
  const box = slots('raw_gold', 4), p = pair.positions[0]
  box[1] = { ...slots('raw_iron', 7)[0], slot: 1 }
  box[2] = { ...slots('cobblestone', 60)[0], slot: 2 }
  w.boxes.set(pair.id, box)
  w.ctx.shared.playerChestMemory = { seen: new Map([[[p.x, p.y, p.z].join(), box]]) }
  const stone = held(w, 'cobblestone')
  for (let i = 0; i < 10 && held(w, 'raw_gold') < 4; i++) await fetchMine(w.ctx, { name: 'raw_gold', target: 4 })
  assert.equal(held(w, 'raw_gold'), 4)
  assert.equal(held(w, 'raw_iron'), 1)
  assert.equal(box[1].count, 6)
  assert.equal(held(w, 'cobblestone'), Math.min(128, stone + 60))
})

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
  const activity=[]
  w.ctx.activity = text => activity.push(text)
  let out=null
  for(let i=0;i<60;i++){out=await fetchMine(w.ctx,{name:'gravel',target:16});if(out?.result?.code==='MINE_FETCH_DONE' || !out)break}
  assert.equal(out?.result?.code,'MINE_FETCH_DONE',JSON.stringify({out,lines:w.lines.slice(-6)}))
  assert.equal(held(w,'gravel'),16)
  const level='Y'+w.plan.layers.find(row=>row.id==='upper').y
  assert.ok(w.lines.some(line=>line.includes('gravel') && line.includes(level)),w.lines.slice(-6).join('\n'))
  assert.ok(activity.some(line=>line.includes('gravel') && line.includes(level)))
  assert.equal(insideMine(w.ctx,w.branch),false,'back on the surface')
  // A room that gave all that was asked still holds the rest, and a later need goes back for it (live 2026-12-11
  // 12:15-12:30 JST, the helmet's leather sought far off while 5 sat in the room the leggings' came from). Read short,
  // it is not asked again for the item.
  w.ctx.shared.playerChestMemory.seen.set(`${p.x},${p.y},${p.z}`,slots('gravel',2))
  for(let i=0;i<60;i++){out=await fetchMine(w.ctx,{name:'gravel',target:32});if(out?.result?.code==='MINE_FETCH_DONE' || !out)break}
  assert.equal(out?.result?.code,'MINE_FETCH_DONE',JSON.stringify({out,lines:w.lines.slice(-6)}))
  assert.equal(held(w,'gravel'),18)
  assert.equal(await fetchMine(w.ctx,{name:'gravel',target:32}),null,'a room read short is read once per deposit revision')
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

test('raw_gold banked in an old mine is fetched while the new mine holds an open gold segment (stockFirst)',async t=>{
  const {compactSite}=require('../src/modes/mining/mine-sites')
  const {freeze}=require('../src/common/checkpoint-parts')
  const w=createMineWorld(t);await upper(w)
  const pair=w.plan.storage.find(r=>r.layer==='upper').pairs.find(p=>w.branch.storage?.pairs?.[p.id])
  w.boxes.set(pair.id,slots('raw_gold',4))
  const p=pair.positions[0]
  w.ctx.shared.playerChestMemory={seen:new Map([[`${p.x},${p.y},${p.z}`,slots('raw_gold',4)]])}
  const archived=freeze(compactSite(w.branch))
  w.ctx.memory.early.mine.sites=freeze([archived])
  const fresh=structuredClone(w.branch)
  fresh.plan.id='new-mine';fresh.storage={pairs:{}};fresh.segmentTask={layer:'upper'}
  fresh.request={resource:'raw_gold',targetHeld:2,layer:'upper',requester:'early'}
  w.ctx.memory.early.mine.branch=fresh
  assert.equal(await fetchMine(w.ctx,{name:'raw_gold',target:2}),null,'the open segment holds a plain trip')
  let out=null
  for(let i=0;i<60;i++){out=await fetchMine(w.ctx,{name:'raw_gold',target:2,stockFirst:true});if(out?.result?.code==='MINE_FETCH_DONE' || !out)break}
  assert.equal(out?.result?.code,'MINE_FETCH_DONE',JSON.stringify({out,lines:w.lines.slice(-6)}))
  assert.equal(held(w,'raw_gold'),2)
})

// Live 2026-12-07 22:06-22:17 JST: the mine's iron pickaxe broke with a vein's fill unfinished; the Bot stood on the
// surface while the raw_iron for the new pickaxe lay in the mine's own room.
test('ore banked in the mine is fetched from the surface while a vein fill waits (stockFirst)',async t=>{
  const w=createMineWorld(t);await upper(w)
  const pair=w.plan.storage.find(r=>r.layer==='upper').pairs.find(p=>w.branch.storage?.pairs?.[p.id])
  w.boxes.set(pair.id,slots('raw_iron',4))
  const p=pair.positions[0]
  w.ctx.shared.playerChestMemory={seen:new Map([[`${p.x},${p.y},${p.z}`,slots('raw_iron',4)]])}
  w.branch.vein={layer:'upper',anchor:{x:0,y:0,z:0},frontier:[],opened:[],mined:0}
  const inside=require('../src/modes/mining/mine-location').insideMine(w.ctx,w.branch)
  if(inside){t.skip('fixture starts inside the mine');return}
  assert.equal(await fetchMine(w.ctx,{name:'raw_iron',target:3}),null,'a plain trip still waits for the vein')
  let out=null
  for(let i=0;i<60;i++){out=await fetchMine(w.ctx,{name:'raw_iron',target:3,stockFirst:true});if(out?.result?.code==='MINE_FETCH_DONE' || !out)break}
  assert.equal(out?.result?.code,'MINE_FETCH_DONE',JSON.stringify({out,lines:w.lines.slice(-6)}))
  assert.equal(held(w,'raw_iron'),3)
})

// Live 2026-12-08 19:05-19:32 JST: a finished log trip (17:17) left in shared.mineFetch kept raw_gold 4 in a mine's
// room while the Bot dug another mine for gold (「site:upper:4・stockFirst,trip:log」).
test('a finished trip for another item does not turn the next fetch away',async t=>{
  const w=createMineWorld(t);await upper(w)
  const pair=w.plan.storage.find(r=>r.layer==='upper').pairs.find(p=>w.branch.storage?.pairs?.[p.id])
  w.boxes.set(pair.id,slots('gravel',18))
  const p=pair.positions[0]
  w.ctx.shared.playerChestMemory={seen:new Map([[`${p.x},${p.y},${p.z}`,slots('gravel',18)]])}
  w.ctx.shared.mineFetch={name:'log',target:1,key:'old',mine:w.branch,isBranch:true,done:true}
  let out=null
  for(let i=0;i<60;i++){out=await fetchMine(w.ctx,{name:'gravel',target:16});if(out?.result?.code==='MINE_FETCH_DONE' || !out)break}
  assert.equal(out?.result?.code,'MINE_FETCH_DONE',JSON.stringify({out,lines:w.lines.slice(-6)}))
  assert.equal(held(w,'gravel'),16)
})
