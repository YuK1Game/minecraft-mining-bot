'use strict'

// Exposed valuable ores along finished corridors are taken and stored even when nothing asks for them
// (owner 2026-12-05 07:09 JST; four diamonds left exposed after the diamond armour at 08:56 JST).
const test=require('node:test'),assert=require('node:assert/strict')
const {createMineWorld}=require('./helpers/branch-mine-world')
const {mineSteps,stepCells}=require('../src/modes/mining/mine-geometry')
const {requestMine,sweepMine}=require('../src/modes/mining/mine-controller')
const {exposedValuables,sweepTarget}=require('../src/modes/mining/mine-sweep')
const held=(w,name)=>w.items.filter(i=>i.name==='minecraft:'+name && i.count>0).reduce((n,i)=>n+i.count,0)

async function upper(w){
  const step=mineSteps(w.plan,{layer:'upper'}).filter(p=>p.kind==='main')[1]
  w.put(stepCells(w.plan,step).clear.findLast(p=>p.y===66),'iron_ore')
  let out
  for(let i=0;i<40;i++){out=await requestMine(w.ctx,{resource:'raw_iron',targetHeld:1});if(out.done)break}
  assert.equal(out.done,true,JSON.stringify(out))
}

test('an exposed gold ore by a finished corridor is taken, stored, and the Bot climbs out; it is not looked for again',async t=>{
  const w=createMineWorld(t);await upper(w)
  assert.equal(w.branch.request.delivered,true)
  assert.equal(await sweepMine(w.ctx),null,'nothing exposed, nothing to do')
  const gold={x:9,y:66,z:7}
  w.put(gold,'gold_ore');delete w.ctx.shared.mineSweepScan
  assert.deepEqual(exposedValuables(w.ctx,w.branch).map(o=>[o.x,o.y,o.z,o.resource]),[[9,66,7,'raw_gold']])
  let out=null
  for(let i=0;i<60;i++){out=await sweepMine(w.ctx);if(out?.result?.code==='MINE_SWEEP_DONE' || !out)break}
  assert.equal(out?.result?.code,'MINE_SWEEP_DONE',JSON.stringify({out,lines:w.lines.slice(-6)}))
  assert.notEqual(w.getBlock(gold.x,gold.y,gold.z).name,'minecraft:gold_ore')
  assert.equal(held(w,'raw_gold'),0,'stored in the chest, not carried')
  assert.equal(w.branch.request.delivered,true)
  assert.ok(w.lines.some(line=>/露出した gold_ore/.test(line)),w.lines.slice(-6).join('\n'))
  delete w.ctx.shared.mineSweepScan
  assert.equal(await sweepMine(w.ctx),null,'done until a new ore is seen')
})

test('an exposed ore on the obsidian trip is stored without climbing out of the mine', async t => {
  const w = createMineWorld(t)
  await upper(w)
  w.ctx.memory.stage = 'early'
  w.ctx.memory.early.reserveReady = true
  w.ctx.shared.activeSupply = { name: 'obsidian', target: 10, at: w.ctx.now() }
  w.give('water_bucket')
  w.put({ x: 9, y: 66, z: 7 }, 'gold_ore')
  let out
  for (let i = 0; i < 24; i++) {
    out = await sweepMine(w.ctx)
    if (out?.result?.code === 'MINE_SWEEP_DONE' || !out) break
  }
  assert.equal(out?.result?.code, 'MINE_SWEEP_DONE')
  assert.equal(held(w, 'raw_gold'), 0)
  assert.equal(require('../src/modes/mining/mine-location').insideMine(w.ctx, w.branch), true)
})

test('an ore seen at the last sweep does not pull the Bot down again, nor while another order is open',t=>{
  const w=createMineWorld(t)
  w.branch.request={resource:'raw_iron',targetHeld:1,layer:'upper',delivered:true}
  w.branch.progress.upper.cursor=3
  const cells=stepCells(w.plan,mineSteps(w.plan,{layer:'upper'})[2])
  const wall=cells.clear.find(p=>p.y===66)
  const ore=[{...wall,x:wall.x+1},{...wall,x:wall.x-1},{...wall,z:wall.z+1},{...wall,z:wall.z-1}].find(p=>!cells.clear.some(c=>c.x===p.x && c.z===p.z))
  w.put(ore,'deepslate_diamond_ore')
  assert.equal(sweepTarget(w.ctx,w.branch)?.resource,'diamond')
  w.branch.sweepLeft=[`${ore.x},${ore.y},${ore.z}:deepslate_diamond_ore`];w.branch.sweepRev=2
  delete w.ctx.shared.mineSweepScan
  assert.equal(sweepTarget(w.ctx,w.branch),null)
  w.branch.request={resource:'raw_iron',targetHeld:5,layer:'upper'}
  w.branch.sweepLeft=[]
  assert.equal(sweepTarget(w.ctx,w.branch),null,'never while another order is open')
})

// Live 2026-12-05 09:19 JST: the sweep went down with no stone in the bag and gave up five of seven ores.
test('with no fill in the bag the sweep takes stone from the layer chest before working the ore',async t=>{
  const w=createMineWorld(t)
  for(const pair of w.plan.storage.find(r=>r.layer==='upper').pairs)w.boxes.set(pair.id,Array.from({length:54},(_,slot)=>slot===0?{known:true,slot,count:40,name:'minecraft:cobblestone'}:{known:true,slot,count:0,name:null}))
  await upper(w)
  for(const item of w.items)if(/cobblestone$|cobbled_deepslate$/.test(item.name))item.count=0
  const gold={x:9,y:66,z:7}
  w.put(gold,'gold_ore');delete w.ctx.shared.mineSweepScan
  let out=null
  for(let i=0;i<60;i++){out=await sweepMine(w.ctx);if(out?.result?.code==='MINE_SWEEP_DONE' || !out)break}
  assert.equal(out?.result?.code,'MINE_SWEEP_DONE',JSON.stringify({out,lines:w.lines.slice(-6)}))
  assert.notEqual(w.getBlock(gold.x,gold.y,gold.z).name,'minecraft:gold_ore',w.lines.slice(-8).join('\n'))
})

// Live 2026-12-05 09:46-09:51 JST: a vein left a hole two deep across a branch floor, the Bot on its far side.
test('a hole left in a finished corridor floor near the Bot is filled from where it stands, lowest cell first',async t=>{
  const {patchHoles}=require('../src/modes/mining/mine-sweep')
  const w=createMineWorld(t);await upper(w)
  const cells=stepCells(w.plan,mineSteps(w.plan,{layer:'upper'}).filter(p=>p.kind==='main')[1])
  const floor=cells.floor[1].position
  w.put(floor,'air');w.put({...floor,y:floor.y-1},'air')
  w.setFeet({x:floor.x+0.5,y:floor.y+1,z:floor.z+1.5})
  const placed=await patchHoles(w.ctx,w.branch)
  assert.equal(placed,2,JSON.stringify(w.lines.slice(-4)))
  assert.notEqual(w.getBlock(floor.x,floor.y-1,floor.z).name,'minecraft:air')
  assert.notEqual(w.getBlock(floor.x,floor.y,floor.z).name,'minecraft:air')
})

// Live 2026-12-08 17:16-17:27 JST: the sweep banked the four raw gold the golden boots waited on (raw_gold 4 → 0) and
// the Bot went down to mine gold again. What the expedition is gathering stays carried on every deposit.
test('the sweep keeps carried what the active supply chain needs',async t=>{
  const w=createMineWorld(t);await upper(w)
  w.ctx.shared.activeSupply={name:'golden_boots',target:1,at:Date.now()}
  const gold={x:9,y:66,z:7}
  w.put(gold,'gold_ore');delete w.ctx.shared.mineSweepScan
  let out=null
  for(let i=0;i<60;i++){out=await sweepMine(w.ctx);if(out?.result?.code==='MINE_SWEEP_DONE' || !out)break}
  assert.notEqual(w.getBlock(gold.x,gold.y,gold.z).name,'minecraft:gold_ore')
  assert.equal(held(w,'raw_gold'),1,JSON.stringify({out,lines:w.lines.slice(-6)}))
})
