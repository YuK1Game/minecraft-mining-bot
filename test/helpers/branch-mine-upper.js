'use strict'

const assert = require('node:assert/strict')
const { createMineWorld } = require('./branch-mine-world')
const { requestMine } = require('../../src/modes/mining/mine-controller')
const { mineSteps, stepCells } = require('../../src/modes/mining/mine-geometry')

async function upper(t){
  const w=createMineWorld(t),step=mineSteps(w.plan,{layer:'upper'}).filter(p=>p.kind==='main')[1],cells=stepCells(w.plan,step)
  w.put(cells.clear.findLast(p=>p.y===66),'iron_ore')
  let out
  for(let i=0;i<30;i++){out=await requestMine(w.ctx,{resource:'raw_iron',targetHeld:1});if(out.done)break;assert.ok(['partial','completed'].includes(out.result?.status),JSON.stringify(out))}
  assert.equal(out.done,true,JSON.stringify(out))
  return w
}

module.exports = { upper }
