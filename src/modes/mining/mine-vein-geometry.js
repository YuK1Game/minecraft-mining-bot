'use strict'

const {classifyMineCell,mineSteps,stepCells}=require('./mine-geometry')
const NATURAL=/^(?:minecraft:)(?:stone|deepslate|tuff|calcite|dripstone_block|smooth_basalt|andesite|diorite|granite|dirt|grass_block|(?:deepslate_)?(?:coal|iron|gold|diamond|copper|emerald|lapis|redstone)_ore|lit_(?:deepslate_)?redstone_ore)$/
const isMineNaturalBlock=block=>block?.known===true && block.natural!==false && !block.protected && !block.protectionSource && !block.extra?.length && NATURAL.test(block.name??'')

// The cells of branch steps the plan closed for a hazard beside them (mine-plan.js `closed`): no tunnel will reach them,
// so an ore there is a vein's, not the tunnel's. Read as tunnel, the iron at the closed end of upper:branch-14-right,
// face to face with the dug cell, stood unmined (live 2026-11-30 09:43 JST, (15253, 32-33, 11555); the gravel that closed
// the line lay two cells further, at x 15250-15251). The vein's own dig check still refuses a cell beside a hazard.
const closedCache=new WeakMap(),cellKey=p=>p.x+','+p.y+','+p.z
function closedCells (plan) {
  const ids=plan?.closed??[],sig=ids.join('|'),hit=closedCache.get(plan)
  if(hit?.sig===sig)return hit.cells
  const wanted=new Set(ids),cells=new Set()
  if(wanted.size)for(const step of mineSteps(plan))if(wanted.has(step.id))for(const p of stepCells(plan,step).clear??[])cells.add(cellKey(p))
  closedCache.set(plan,{sig,cells})
  return cells
}

// Shared by expected yield and execution. Only a two-high pocket adjoining the currently open frontier is
// reachable; an observed ore behind unrelated intervening rock is not a license to tunnel towards it.
function pocketOf(plan,{layer,anchor,position,frontier}){
  const level=plan.layers.find(p=>p.id===layer),radius=Math.min(3,plan.vein?.radius??3)
  if(!level || !anchor || !position || !Array.isArray(frontier) || ![level.y,level.y+1].includes(position.y) || Math.abs(position.x-anchor.x)+Math.abs(position.z-anchor.z)>radius)return null
  const base={x:position.x,y:level.y,z:position.z},head={...base,y:level.y+1},floor={...base,y:level.y-1}
  const neighbours=frontier.filter(p=>p.y===level.y && Math.abs(p.x-base.x)+Math.abs(p.z-base.z)===1)
  if(!neighbours.length)return null
  if([base,head].some(p=>{const role=classifyMineCell(plan,p);return role.protected || role.role!=='vein_candidate' && !closedCells(plan).has(cellKey(p))}))return null
  return {base,head,floor,cells:[head,base],neighbours}
}

module.exports={pocketOf,isMineNaturalBlock,closedCells}
