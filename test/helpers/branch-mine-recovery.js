'use strict'

const assert=require('node:assert/strict')
const {mineSteps,stepCells}=require('../../src/modes/mining/mine-geometry')
const {requestMine}=require('../../src/modes/mining/mine-controller')
const {cargo,occupied}=require('../../src/modes/mining/mine-carry')
const {crowded}=require('../../src/modes/dragon-pack-room')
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

function fillNonCargo(w){
  let kept=false
  for(const row of w.items)if(row.name==='minecraft:cobblestone'){row.count=kept?0:64;kept=true}
  const names=['oak_planks','birch_planks','spruce_planks','jungle_planks','acacia_planks','dark_oak_planks','mangrove_planks','cherry_planks','bamboo_planks','pale_oak_planks','wheat','wheat_seeds','carrot','potato','beetroot','beetroot_seeds','melon_slice','pumpkin_seeds','apple','bread','cooked_beef','cooked_porkchop','cooked_chicken','cooked_mutton','feather','leather','bone','string','white_wool','black_wool']
  for(const name of names){if(occupied(w.inv)>=35)break;w.give(name,1)}
  assert.equal(occupied(w.inv),35);assert.equal(crowded(w.inv),true)
  assert.deepEqual(cargo(w.inv,{raw_iron:1}),[])
}

module.exports={held,upper,fillNonCargo}
