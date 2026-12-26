'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { upper } = require('./helpers/branch-mine-upper')
const { requestMine } = require('../src/modes/mining/mine-controller')
const {protectedBySites,MAX_BYTES,MAX_SITES}=require('../src/modes/mining/mine-sites')

test('exhausted requests archive protected geometry and storage, then wait on new observation instead of the old area',async t=>{
  const w=await upper(t),progress=w.branch.progress.upper
  progress.cursor=progress.stepCount;progress.status='completed'
  w.branch.plan.evaluation={oreUnion:Array(2000).fill({position:{x:10,y:16,z:10},resource:'raw_iron'})}
  const out=await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2})
  assert.equal(out.result.code,'MINE_SITE_RETIRED',JSON.stringify(out))
  const mine=w.ctx.memory.early.mine,site=mine.sites[0]
  assert.equal(mine.branch,undefined)
  assert.equal(site.plan.id,w.plan.id)
  assert.equal(site.plan.evaluation,undefined)
  assert.equal(site.storage.pairs['upper:supply'].slots,54)
  assert.equal(w.feet().y,70)
  const protectedAt=protectedBySites(mine.sites,w.plan.scope)
  assert.equal(protectedAt({x:4,y:66,z:5}),true)
  assert.equal(protectedAt({x:200,y:66,z:200}),false)
  assert.ok(Buffer.byteLength(JSON.stringify(Array(MAX_SITES).fill(site)))<MAX_BYTES)
  const world=w.ctx.runtime.host().world,read=world.getBlock;let reads=0,missing=true
  world.getBlock=(x,y,z)=>{reads++;return missing && x===0 && y===32 && z===0?{known:false}:read(x,y,z)}
  w.ctx.getBlock=(...args)=>world.getBlock(...args)
  const first=await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2}),observed=reads
  assert.equal(first.done,false)
  assert.notEqual(first.result.code,'MINE_AREA_EXHAUSTED')
  assert.ok(observed>0,'the next plan uses current received terrain')
  const second=await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2})
  assert.equal(second.done,false)
  assert.ok(reads-observed<200,'an unchanged observation rechecks bounded receipt cells without restarting the expensive plan scan')
  assert.equal(mine.sites.length,1)
  missing=false;w.put({x:0,y:32,z:0},'stone')
  await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2})
  assert.equal(mine.search.index,1,'a fully observed empty region advances to the next survey centre')
  await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2})
  assert.equal(mine.search.index,2,'the next fully observed empty region is not retried forever')
})
