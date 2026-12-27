'use strict'

const {classifyMineCell,mineSteps,stepCells,torchSupportOf,prefixContains}=require('./mine-geometry')
const NATURAL=/^(?:minecraft:)(?:stone|deepslate|tuff|calcite|dripstone_block|smooth_basalt|andesite|diorite|granite|dirt|grass_block|(?:deepslate_)?(?:coal|iron|gold|diamond|copper|emerald|lapis|redstone)_ore|lit_(?:deepslate_)?redstone_ore)$/
const isMineNaturalBlock=block=>block?.known===true && block.natural!==false && !block.protected && !block.protectionSource && !block.extra?.length && NATURAL.test(block.name??'')

// The cells of branch steps the plan closed for a hazard beside them (mine-plan.js `closed`): no tunnel will reach them,
// so an ore there is a vein's, not the tunnel's. Read as tunnel, the iron at the closed end of upper:branch-14-right,
// face to face with the dug cell, stood unmined (live 2026-11-30 09:43 JST, (15253, 32-33, 11555); the gravel that closed
// the line lay two cells further, at x 15250-15251). The vein's own dig check still refuses a cell beside a hazard.
const closedCache=new WeakMap(),cellKey=p=>p.x+','+p.y+','+p.z
function closureIndex (plan) {
  const ids=plan?.closed??[],hit=closedCache.get(plan)
  // Saved plans have a frozen closure list. Comparing the actual entries
  // also keeps mutable planner candidates correct without allocating a
  // string of thousands of step IDs on every ore-face check.
  if(hit && (hit.ids===ids || hit.ids.length===ids.length && ids.every((id,i)=>id===hit.ids[i])))return hit
  const index={ids:Object.isFrozen(ids)?ids:ids.slice(),steps:new Set(ids)}
  closedCache.set(plan,index)
  return index
}
function closedCells (plan) {
  const index=closureIndex(plan)
  if(index.cells)return index.cells
  const cells=new Set()
  if(index.steps.size)for(const step of mineSteps(plan))if(index.steps.has(step.id))for(const p of stepCells(plan,step).clear??[])cells.add(cellKey(p))
  return index.cells=cells
}

// Shared by expected yield and execution. Only a two-high pocket adjoining the currently open frontier is
// reachable; an observed ore behind unrelated intervening rock is not a license to tunnel towards it.
// A wall cell a corridor torch hangs on is the lighting's, but an ore there is taken all the same: the torch comes off
// with it and the section's finish puts it back once the pocket is closed (mine-veins.js restoreVeinOnce). Two
// diamonds at (15332,-55/-54,11520) stood behind the torch of lower:branch-29-left (owner 2026-12-05 07:36 JST).
const ORE=/^minecraft:(?:lit_)?(?:deepslate_)?(?:lit_)?(?:coal|iron|copper|gold|diamond|redstone|lapis|emerald)_ore$/
// An approach sealed during construction also leaves unbuilt steps,
// but only the precise branch spans durably skipped before excavation.
// Do not infer an abandoned wall from a dig hazard or from nearby air.
const skippedCache = new WeakMap()
function sealedSteps (plan, state) {
  if (!state || state.planId !== plan.id || !state.layer) return null
  const cached = skippedCache.get(state)
  if (cached?.plan === plan && cached.cursor === state.cursor && cached.blocked === state.blocked) return cached.ids
  const spans = state.blocked?.filter(s => s.code === 'MINE_APPROACH_SEALED' && s.attempts >= 3 &&
    s.fromCursor >= 0 && s.toCursor <= state.cursor && s.toCursor > s.fromCursor)
  const ids = new Set()
  if (spans?.length) {
    const steps = mineSteps(plan, { layer: state.layer })
    for (const span of spans) {
      const part = steps.slice(span.fromCursor, span.toCursor)
      if (part.length === span.toCursor - span.fromCursor &&
          part.every(s => s.kind === 'branch' && s.segmentId === span.segmentId)) {
        for (const step of part) ids.add(step.id)
      }
    }
  }
  skippedCache.set(state, { plan, cursor: state.cursor, blocked: state.blocked, ids })
  return ids
}
function veinCell(plan,p,block=null,{overOre=false,progress=null}={}){
  const role=classifyMineCell(plan,p)
  if(!role.protected && role.role==='vein_candidate')return true
  // A single cell lookup must not expand every closed segment on all
  // twelve floors while the input owner is walking or breaking a block.
  if(!role.protected && role.layer && plan.closed?.length && prefixContains(plan,role.layer,closureIndex(plan).steps,p))return true
  if(!role.protected && role.role==='branch' && progress){
    const ids=sealedSteps(plan,progress[role.layer])
    if(ids?.size && prefixContains(plan,role.layer,ids,p))return true
  }
  // So is the rock or the Bot's own fill of such a wall over an ore under it (`overOre`, the floor row's ore): a diamond in the floor row beside a branch,
  // under the refilled torch wall of lower:branch-29-left, had no pocket to be dug from (live 2026-12-05 09:45 JST,
  // (15332,-56,11520) and (15323,-56,11502): 「掘れる立ち位置が見つからない」).
  return role.role==='lighting' && !!block && (ORE.test(block.name??'') || overOre && (FILL.test(block.name??'') || isMineNaturalBlock(block))) && !!torchSupportOf(plan,p)
}
const FILL=/^minecraft:(?:cobblestone|cobbled_deepslate)$/
function pocketOf(plan,{layer,anchor,position,frontier,read=null,overOre=false,progress=null}){
  const level=plan.layers.find(p=>p.id===layer),radius=Math.min(3,plan.vein?.radius??3)
  if(!level || !anchor || !position || !Array.isArray(frontier) || ![level.y,level.y+1].includes(position.y) || Math.abs(position.x-anchor.x)+Math.abs(position.z-anchor.z)>radius)return null
  const base={x:position.x,y:level.y,z:position.z},head={...base,y:level.y+1},floor={...base,y:level.y-1}
  const neighbours=frontier.filter(p=>p.y===level.y && Math.abs(p.x-base.x)+Math.abs(p.z-base.z)===1)
  if(!neighbours.length)return null
  if([base,head].some(p=>!veinCell(plan,p,read?.(p),{overOre,progress})))return null
  return {base,head,floor,cells:[head,base],neighbours}
}

module.exports={pocketOf,isMineNaturalBlock,closedCells,sealedSteps,veinCell}
