'use strict'

const { classifyMineCell, segmentPoint, stepCells, mineSteps, torchSupportOf, floorStepOf } = require('./mine-geometry')
const { at, air, open, solid, standY, key, centre, live, inventory, count, fillCount, received, save, scope, blocked, stopped, results } = require('./mine-common')
const { digCell, inspectDig, walkCell } = require('./mine-excavate')
const { fillCell } = require('./mine-shaft')
const { cellRest } = require('../supply-cell-rest')
const { pocketOf,isMineNaturalBlock,sealedSteps,veinCell } = require('./mine-vein-geometry')
const {prepareVeinReturn}=require('./mine-vein-access')
const { ceilingPocket, ceilingOrder } = require('./mine-ceiling-pocket')
const {insideMine}=require('./mine-location')
const {veinFillOrder,veinCellClosed}=require('./mine-vein-fill')
const { digTool } = require('../dig-tool')
const { bottomSlab } = require('./mine-observed')
const ORES={
  coal:/^(?:deepslate_)?coal_ore$/,
  raw_iron:/^(?:deepslate_)?iron_ore$/,
  raw_copper:/^(?:deepslate_)?copper_ore$/,
  raw_gold:/^(?:deepslate_)?gold_ore$/,
  diamond:/^(?:deepslate_)?diamond_ore$/,
  redstone:/^(?:lit_)?(?:deepslate_)?(?:lit_)?redstone_ore$/,
  lapis_lazuli:/^(?:deepslate_)?lapis_ore$/,
  emerald:/^(?:deepslate_)?emerald_ore$/
}
const ANY_ORE=/^(?:lit_)?(?:deepslate_)?(?:lit_)?(?:coal|iron|copper|gold|diamond|redstone|lapis|emerald)_ore$/
// A refit needs armour, gold for the Nether and fuel. A side pocket of
// copper can take another entire pick and the last inventory slot before
// the requested iron. Ordinary orders still work all reachable ores.
const KIT_ORE = /^(?:deepslate_)?(?:iron|gold|diamond)_ore$/
const KIT_WITH_FUEL = /^(?:deepslate_)?(?:iron|gold|diamond|coal)_ore$/
function sideOres (ctx, branch, resource, items) {
  // A pre-departure diamond order may have only the last few iron
  // pick uses. Keep those for the request rather than a redstone pocket.
  if (resource === 'diamond' && require('./mine-commissioning').refitDiamonds(ctx, branch.request)) return ORES.diamond
  if (resource !== 'raw_iron' || !require('./mine-commissioning').refitMetals(ctx, branch.request) ||
      !ctx.shared?.expeditionStarterOnly) return ANY_ORE
  const coal = items?.reduce((n, i) => i.name === 'minecraft:coal' ? n + Math.max(0, i.count ?? 0) : n, 0) ?? 0
  return coal >= require('./mine-carry').RETAIN.coal ? KIT_ORE : KIT_WITH_FUEL
}
const bare=name=>String(name??'').replace(/^minecraft:/,'')
// Finished sections are searched for an ore face only within this distance: with 1200 sections done every tick read
// every section's pocket, and the step held the event loop 500-900 ms, enough to stall the walking input (live
// 2026-11-29 02:35-02:43 JST: 「WALK_SHORT:Movement input timer stalled」 three times, up and down the shaft).
const NEAR_SECTIONS_M=32

// One synchronous survey can visit hundreds of stands. Its observations
// live on the stack only; digging and the next survey read fresh receipts.
function scanInputs (ctx, branch, resource, allOres) {
  const raw = ctx.runtime.raw(), items = inventory(ctx)?.items
  return {
    matchRe: allOres ? sideOres(ctx, branch, resource, items) : ORES[resource],
    resting: cellRest(ctx.shared, raw.dimension, { now: ctx.now, getBlock: ctx.getBlock }),
    canHarvest: block => open(block) || (block?.known === true && Array.isArray(items) && !!digTool(items, block.name, raw.heldItem ?? null))
  }
}

function candidates (ctx,branch,resource,anchor,frontier=branch.vein?.frontier??[],feet=ctx.getFeet(),{allOres=true,inputs=scanInputs(ctx,branch,resource,allOres)}={}) {
  const requestedRe=ORES[resource],{ matchRe, resting, canHarvest }=inputs
  const plan=branch.plan,layer=plan.layers.find(p=>p.id===branch.request.layer),radius=Math.min(3,plan.vein?.radius??3)
  if(!matchRe || !layer)return []
  const progress=branch.vein?.cut ? branch.progress : null
  // Taking floor ore can leave a former frontier stand open underneath.
  // Keep it out of every subsequent approach until its support is back.
  frontier=frontier.filter(p=>solid(at(ctx,{...p,y:p.y-1})))
  const out=[]
  for(let dx=-radius;dx<=radius;dx++)for(let dz=-radius;dz<=radius;dz++)for(let dy=0;dy<=1;dy++){
    if(Math.abs(dx)+Math.abs(dz)>radius)continue
    const p={x:anchor.x+dx,y:layer.y+dy,z:anchor.z+dz},b=at(ctx,p)
    if(b?.known!==true || !matchRe.test(bare(b.name)) || b.protected || b.protectionSource || resting.resting(p))continue
    const pocket=pocketOf(plan,{layer:layer.id,anchor,position:p,frontier,read:q=>at(ctx,q),progress})
    if(!pocket || !veinCell(plan,p,b,{progress}))continue
    if(![pocket.head,pocket.base].every(cell=>canHarvest(at(ctx,cell))))continue
    const distance=Math.hypot(p.x+0.5-feet.x,p.y-feet.y,p.z+0.5-feet.z)
    const requested=Boolean(requestedRe?.test(bare(b.name)))
    if(distance<=7)out.push({...p,distance,pocket,requested})
  }
  // An ore in the ceiling over an open cell of the frontier (the corridor's own cells, and the pockets' as they open)
  // is a vein's too: it is dug from under it and its cell filled again, like a pocket's. Only the two body-high rows
  // were looked at: of 75 iron ores touching the dug corridors and caves of the upper layer 39 lay in that row over
  // them and 8 in the walls, and four hours of corridors brought some five iron an hour (live 2026-12-01 18:08 JST,
  // received terrain; owner: 「それはもちろん修正してほしい」).
  const columns=new Set(frontier.filter(f=>f.y===layer.y).map(f=>f.x+','+f.z))
  // The two-high pocket used for a floor ore can also give a stand
  // directly below the requested ore. Only a column adjoining the open face,
  // with a natural floor, a clear roof check and room to backfill it.
  if (ceilingOrder(ctx, resource)) {
    for (const f of frontier) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const base = { x: f.x + dx, y: layer.y, z: f.z + dz }
      if (columns.has(base.x + ',' + base.z)) continue
      const p = { ...base, y: base.y + 2 }, b = at(ctx, p)
      if (b?.known !== true || !requestedRe.test(bare(b.name)) || !canHarvest(b) || resting.resting(p)) continue
      const pocket = ceilingPocket(ctx, branch, layer, anchor, frontier, p)
      if (!pocket || !pocket.cells.every(q => canHarvest(at(ctx, q)))) continue
      const distance = Math.hypot(p.x + 0.5 - feet.x, p.y - feet.y, p.z + 0.5 - feet.z)
      if (distance <= 7) out.push({ ...p, distance, pocket, belowCeiling: true, requested: true })
    }
  }
  for(let dx=-radius;dx<=radius;dx++)for(let dz=-radius;dz<=radius;dz++){
    const x=anchor.x+dx,z=anchor.z+dz
    if(Math.abs(dx)+Math.abs(dz)>radius || !columns.has(x+','+z))continue
    if(!open(at(ctx,{x,y:layer.y,z})) || !open(at(ctx,{x,y:layer.y+1,z})) || !solid(at(ctx,{x,y:layer.y-1,z})))continue
    const p={x,y:open(at(ctx,{x,y:layer.y+2,z}))?layer.y+3:layer.y+2,z},b=at(ctx,p)
    if(b?.known!==true || !matchRe.test(bare(b.name)) || b.protected || b.protectionSource || resting.resting(p) || !canHarvest(b))continue
    const role=classifyMineCell(plan,p)
    if(role.protected || role.role!=='vein_candidate')continue
    const distance=Math.hypot(p.x+0.5-feet.x,p.y-feet.y,p.z+0.5-feet.z)
    if(distance<=7)out.push({...p,distance,pocket:null,ceiling:true,stand:{x,y:layer.y,z},requested:Boolean(requestedRe?.test(bare(b.name)))})
  }
  // An ore in the floor's row beside the corridor, under rock the vein may open as a pocket: the pocket is opened, the
  // ore dug from the stand beside it, picked up from its own cell, and floor and pocket are filled again (workVein).
  // Of the 75 iron ores touching the upper layer's corridors 28 lay in that row (owner 2026-12-01 18:08 JST:
  // 「それはもちろん修正してほしい」). Never the floor of a corridor, a shaft or a store (their cells are protected), nor
  // one with nothing solid under it. Taken after the ores of the walls and the ceiling.
  for(let dx=-radius;dx<=radius;dx++)for(let dz=-radius;dz<=radius;dz++){
    if(Math.abs(dx)+Math.abs(dz)>radius)continue
    const p={x:anchor.x+dx,y:layer.y-1,z:anchor.z+dz},b=at(ctx,p)
    if(b?.known!==true || !matchRe.test(bare(b.name)) || b.protected || b.protectionSource || resting.resting(p) || !canHarvest(b))continue
    const role=classifyMineCell(plan,p),pocket=pocketOf(plan,{layer:layer.id,anchor,position:{...p,y:layer.y},frontier,read:q=>at(ctx,q),overOre:true,progress})
    if(!pocket || role.protected || role.role!=='vein_candidate' || !solid(at(ctx,{...p,y:p.y-1})))continue
    if(![pocket.head,pocket.base].every(cell=>canHarvest(at(ctx,cell))))continue
    const distance=Math.hypot(p.x+0.5-feet.x,p.y-feet.y,p.z+0.5-feet.z)
    if(distance<=7)out.push({...p,distance,pocket,floorOre:true,requested:Boolean(requestedRe?.test(bare(b.name)))})
  }
  // An ore under a finished corridor's floor slab, where a floor ore was taken and the slab laid over its hole (owner
  // 2026-12-05 08:06 JST: (15331,-57,11519) under the slab of lower:branch-29-left). The slab is lifted from the cell
  // beside it, the ore dug, its cell filled, the slab laid again by its section's finish and the drop picked up from it.
  for(const f of frontier.filter(f=>f.y===layer.y)){
    if(Math.abs(f.x-anchor.x)+Math.abs(f.z-anchor.z)>radius)continue
    const floor={x:f.x,y:layer.y-1,z:f.z},p={x:f.x,y:layer.y-2,z:f.z},b=at(ctx,p)
    if(!bottomSlab(at(ctx,floor)) || classifyMineCell(plan,floor).role!=='floor' || !floorStepOf(plan,floor))continue
    if(b?.known!==true || !matchRe.test(bare(b.name)) || b.protected || b.protectionSource || resting.resting(p) || !canHarvest(b) || classifyMineCell(plan,p).protected)continue
    if(!solid(at(ctx,{...p,y:p.y-1})))continue
    const stand=frontier.filter(q=>q.y===layer.y && Math.abs(q.x-f.x)+Math.abs(q.z-f.z)===1 && solid(at(ctx,{...q,y:q.y-1})) || q.y===layer.y && Math.abs(q.x-f.x)+Math.abs(q.z-f.z)===1 && bottomSlab(at(ctx,{...q,y:q.y-1})))[0]
    if(!stand)continue
    const distance=Math.hypot(p.x+0.5-feet.x,p.y-feet.y,p.z+0.5-feet.z)
    if(distance<=7)out.push({...p,distance,pocket:null,underFloor:true,floorCell:floor,stand,requested:Boolean(requestedRe?.test(bare(b.name)))})
  }
  return out.sort((a,b)=>(a.floorOre||a.underFloor?1:0)-(b.floorOre||b.underFloor?1:0) || (b.requested?1:0)-(a.requested?1:0) || a.distance-b.distance)
}

const anchorFrom = feet => ({x:Math.floor(feet.x),y:Math.ceil(feet.y),z:Math.floor(feet.z)})
const openColumn = (ctx,p) => open(at(ctx,p)) && open(at(ctx,{...p,y:p.y+1}))
const frontierOf = (ctx,cells,y) => cells.clear.filter(p=>p.y===y && openColumn(ctx,p))

// Work that resumed during finishing can already have a useful ore face.
// Revisit only confirmed, currently supported sections with a received
// candidate in the same bounded pocket geometry used for ordinary digging.
function observedVeinStep (ctx,branch,steps,progress,{allOres=true,near:nearM=NEAR_SECTIONS_M}={}) {
  const feet=ctx.getFeet(),plan=branch.plan,request=branch.request
  if(!feet || !progress.cursor || fillCount(ctx)<2 || veinBrake(ctx).resting())return null
  // Rank by the same end stand as stepCells. Only build the full
  // floor and lighting layout for a section this pass will inspect.
  const segments=new Map(plan.segments.map(s=>[s.id,s]))
  const near=[],far=[]
  for(let i=0;i<progress.cursor;i++){
    const step=steps[i]
    if(step.kind==='storage' || progress.blocked?.some(span=>i>=span.fromCursor && i<span.toCursor))continue
    const segment=segments.get(step.segmentId)
    const end=segmentPoint(segment,step.offset+step.count-1,segment.walkOffset)
    const distance=Math.hypot(end.x+0.5-feet.x,end.z+0.5-feet.z)
    if(distance<=nearM)near.push({step,distance})
    else far.push(step)
  }
  const sections=near.sort((a,b)=>a.distance-b.distance).map(({step})=>stepCells(plan,step))
  const found=sectionOre(ctx,branch,sections,request,{allOres})
  if(found)return found
  // The sections left further back are looked over a few at a time, round the whole layer, for the ore asked for: the
  // corridors dug while the veins could not be worked (no fill counted in the deepslate, 01:20-07:15 JST 2026-12-05)
  // kept their wall ores out of reach of the near look for good (owner 07:36 JST: 「まだ露出してるダイヤ5個くらい
  // 残ってるけどこれが回収されない原因は？」). Only from inside the layer: a walk from the surface is not a vein's.
  const layer=plan.layers.find(p=>p.id===request.layer)
  if(!layer || Math.abs(feet.y-layer.y)>2.5 || !insideMine(ctx,branch))return null
  if(!far.length)return null
  const sweep=ctx.shared?(ctx.shared.mineFarVeinSweep??=0):0,batch=[]
  for(let i=0;i<Math.min(FAR_SECTIONS,far.length);i++)batch.push(stepCells(plan,far[(sweep+i)%far.length]))
  if(ctx.shared)ctx.shared.mineFarVeinSweep=(sweep+batch.length)%far.length
  return sectionOre(ctx,branch,batch,request,{allOres:false})
}

const FAR_SECTIONS=8

// Ore after ore that the vein could not take sends the Bot back to the corridor for a while. Each ore rests on its own
// for five minutes (supply-cell-rest.js), but with eight of them refused in turn the rest ran out before the round did:
// 23 rounds of walk, refusal and refill and nothing dug, 08:26-08:41 JST 2026-12-05 (a floor slab refused 7 times,
// 「理由不明」 18 times). VEIN_BRAKE_MISSES misses with no ore taken in between rest every observed vein for
// VEIN_BRAKE_MS; the corridor goes on meanwhile, and one ore taken clears the count.
const VEIN_BRAKE_MISSES=4,VEIN_BRAKE_MS=10*60000
function veinBrake (ctx) {
  const now=()=>(ctx.now?.()??Date.now()),held=ctx.shared?(ctx.shared.mineVeinBrake??={misses:0,until:0}):{misses:0,until:0}
  return {
    resting:()=>held.until>now(),
    taken:()=>{held.misses=0;held.until=0},
    miss:()=>{
      if(held.until>now())return
      if(++held.misses<VEIN_BRAKE_MISSES)return
      held.misses=0;held.until=now()+VEIN_BRAKE_MS
      ctx.log?.(`採掘場: 鉱脈の回収が${VEIN_BRAKE_MISSES}回続けて失敗したため、${VEIN_BRAKE_MS/60000}分間は坑道掘りを進めます。`)
    }
  }
}
const veinMiss=(ctx,ore)=>{cellRest(ctx.shared,ctx.runtime.raw().dimension,{now:ctx.now,getBlock:ctx.getBlock}).miss(ore,ore.distance,ore.distance);veinBrake(ctx).miss()}
function sectionOre (ctx,branch,sections,request,{allOres}) {
  if(!sections.length)return null
  const inputs=scanInputs(ctx,branch,request.resource,allOres)
  const here=ctx.getFeet(),from=p=>Math.hypot(p.x-here.x,p.z-here.z)
  for(const cells of sections){
    const frontier=frontierOf(ctx,cells,Math.ceil(cells.stand.y))
    const stands=frontier.flatMap(p=>{
      const floor=at(ctx,{...p,y:p.y-1})
      return solid(floor)?[{...centre(p),y:standY(floor,p.y)}]:[]
    }).sort((a,b)=>from(a)-from(b))
    for(const stand of stands){
      const ore=candidates(ctx,branch,request.resource,anchorFrom(stand),frontier,stand,{inputs}).find(({pocket,ceiling,underFloor,floorCell,x,y,z})=>{
        if(ceiling)return typeof inspectDig(ctx,{x,y,z},branch).clear==='boolean'
        if(underFloor)return typeof inspectDig(ctx,floorCell,branch,'vein_floor').clear==='boolean' && typeof inspectDig(ctx,{x,y,z},branch,'vein').clear==='boolean'
        const footing=at(ctx,pocket.floor)
        return solid(footing) && isMineNaturalBlock(footing) &&
          [pocket.head,pocket.base].every(p=>typeof inspectDig(ctx,p,branch,'vein').clear==='boolean')
      })
      if(ore)return {cells,stand,ore}
    }
  }
  return null
}

// A pocket the Bot cannot walk back into is left open after RESTORE_TRIES refused walks with no cell closed between
// them: the mine stood 25 minutes at one spot beside an open pocket, every look 「鉱脈の処理が止まっています
// （code=MINE_WALK_REFUSED・理由=No safe route found）」 (live 2026-12-03 10:15-10:40 JST, (15363,49,11506)). An open
// pocket beside a lit corridor costs less than the mine standing still.
const RESTORE_TRIES=3,RESTORE_MISS_MS=20000,UNREACHED=new Set(['MINE_WALK_REFUSED','MINE_POSITION_UNCONFIRMED','MINE_FINISH_STAND_UNAVAILABLE'])
async function restoreVein (ctx,branch) {
  const vein=branch.vein
  if(!vein)return {...results.completed('MINE_VEIN_CLOSED'),serverConfirmed:true}
  if (ctx.hands?.descend && live(ctx) && insideMine(ctx, branch) &&
      require('./mine-location').veinColumn(ctx, branch, ctx.getFeet()) === 'pillar') {
    const before = scope(ctx)
    ctx.activity?.('自分で積んだ柱を下り、鉱脈の通路へ戻ります。')
    const down = await require('../player-climb-down').climbDown({ ports: ctx.hands, aborted: () => !live(ctx, before), max: 1 })
    if (!live(ctx, before)) return stopped()
    if (down.steps) {
      delete vein.unreached; delete vein.missAt
      return results.partial('MINE_VEIN_DESCENT')
    }
  }
  const unclosed=()=>vein.opened.filter(p=>!veinCellClosed(at(ctx,p))).length,before=unclosed()
  const out=await restoreVeinOnce(ctx,branch)
  if(received(out) || !live(ctx) || branch.vein!==vein)return out
  if(unclosed()<before){delete vein.unreached;delete vein.missAt;return out}
  // Any other answer that closed nothing counts as well, once in RESTORE_MISS_MS (looks two seconds apart are one
  // try): the return walked to the corridor and its finish waited 「MINE_FLOOR_OR_CLEARANCE_UNCONFIRMED」 for nine
  // minutes beside a lapis pocket (live 2026-12-05 23:09-23:18 JST, (15313,-57,11489)).
  const at0=Date.now()
  if(!UNREACHED.has(out?.code) && at0-(vein.missAt??0)<RESTORE_MISS_MS)return out
  vein.missAt=at0
  vein.unreached=(vein.unreached??0)+1
  if(vein.unreached<RESTORE_TRIES)return out
  // What is in reach is filled from where the Bot stands before the pocket is left: a lapis taken from under a branch
  // floor left a hole two deep across the branch, the Bot on its far side, and the way back to the chests cut
  // (MINE_ROUTE_BLOCKED from 09:46 JST 2026-12-05, (15340,-56/-57,11526)).
  for(const p of veinFillOrder(vein)){
    if(!live(ctx))return stopped()
    if(veinCellClosed(at(ctx,p)))continue
    await fillCell(ctx,branch,p,'vein_left')
  }
  ctx.log?.(`採掘場: 鉱脈跡の埋戻しが ${RESTORE_TRIES} 回続けて進まなかったため、${unclosed()} マスを開けたまま埋戻しを終えます（${out.code}${out.detail?`・${String(out.detail).slice(0,60)}`:''}）`)
  delete branch.vein
  if(!await save(ctx,branch))return blocked('MINE_CHECKPOINT','鉱脈の埋戻し結果を保存します。','owner_released')
  return {...results.completed('MINE_VEIN_LEFT_OPEN'),serverConfirmed:true}
}

async function restoreVeinOnce (ctx,branch) {
  const vein=branch.vein
  const back=await prepareVeinReturn(ctx,branch)
  if(!received(back))return back
  // Far end of the pocket first, each from a stand inside it that sees the cell (mine-vein-fill.js).
  const ordered=veinFillOrder(vein)
  for(const p of ordered){
    if(!live(ctx))return stopped()
    // An interrupted intent may name a block that was never mined, or falling gravel/sand may already occupy it.
    if(veinCellClosed(at(ctx,p)))continue
    const out=await fillCell(ctx,branch,p,'vein_restore')
    if(!received(out))return out
  }
  // The torches taken off with their walls go back: each section's finish places what it misses.
  for(const id of vein.relight??[]){
    if(!live(ctx))return stopped()
    // A wall in the blueprint of an unbuilt, permanently closed branch
    // has no light to restore. Never enter that line to finish it.
    if(branch.plan.closed?.includes(id) || sealedSteps(branch.plan,branch.progress?.[vein.layer])?.has(id))continue
    const step=mineSteps(branch.plan).find(s=>s.id===id)
    if(!step || typeof ctx.minePorts?.ensureSegment!=='function')continue
    const out=await ctx.minePorts.ensureSegment(branch.plan,step)
    if(!received(out))return out
  }
  // The drop of an ore under a floor slab lay in its cell when that was filled: it is on the slab now, picked up there.
  for(const floor of vein.collect??[]){
    if(!live(ctx))return stopped()
    const slab=at(ctx,floor)
    if(!bottomSlab(slab))continue
    const out=await walkCell(ctx,branch,{...centre(floor),y:standY(slab,floor.y+1)},'vein_collect')
    if(!received(out))return out
  }
  delete branch.vein
  if(!await save(ctx,branch))return blocked('MINE_CHECKPOINT','鉱脈の埋戻し結果を保存します。','owner_released')
  return {...results.completed('MINE_VEIN_CLOSED'),serverConfirmed:true}
}

// One bounded pocket at a time. Its opening is saved before mining, and it is closed before the caller can
// report a supply request complete, change layers, or choose another branch.
async function workVein (ctx,branch,cells=null) {
  if(!live(ctx))return stopped()
  if(branch.vein && (branch.vein.liveScope!==scope(ctx) || !insideMine(ctx,branch))){branch.vein.closing=true;return restoreVein(ctx,branch)}
  const request=branch.request
  if(!branch.vein){
    if(!cells || fillCount(ctx)<2)return {...results.completed('MINE_NO_VEIN'),serverConfirmed:true}
    const feet=ctx.getFeet(),anchor=anchorFrom(feet)
    const layer=branch.plan.layers.find(p=>p.id===request.layer),frontier=frontierOf(ctx,cells,layer.y).map(p=>({...p}))
    if(cells.cut){
      if(key(anchor)!==key(cells.cut.entry) || !frontier.some(p=>key(p)===key(anchor)) ||
          !require('./mine-sample-cut').checked(ctx,branch,cells.cut))return {...results.completed('MINE_NO_VEIN'),serverConfirmed:true}
    }else if(!candidates(ctx,branch,request.resource,anchor,frontier).length)return {...results.completed('MINE_NO_VEIN'),serverConfirmed:true}
    branch.vein={layer:request.layer,liveScope:scope(ctx),anchor,returnTo:{...feet},frontier,opened:[],mined:0,closing:false}
    if(cells.cut)branch.vein.cut=cells.cut
    if(!await save(ctx,branch))return blocked('MINE_CHECKPOINT','鉱脈の追掘り範囲を保存します。','owner_released')
  }
  const vein=branch.vein,max=Math.min(32,branch.plan.vein?.maxBlocks??32)
  if(vein.closing || vein.opened.length>=max){vein.closing=true;return restoreVein(ctx,branch)}
  const approachCut=vein.cut && require('./mine-sample-cut').nextCut(ctx,branch)
  const ore=vein.cut && !approachCut?.tip ? approachCut : candidates(ctx,branch,request.resource,approachCut?.tip??vein.anchor)[0]
  if(!ore){vein.closing=true;return restoreVein(ctx,branch)}
  if(ore.underFloor){
    const p={x:ore.x,y:ore.y,z:ore.z},floor=ore.floorCell,miss=()=>veinMiss(ctx,ore)
    if(fillCount(ctx)<vein.opened.length+1 || count(ctx,'cobblestone_slab')<1){vein.closing=true;return restoreVein(ctx,branch)}
    const beside=await walkCell(ctx,branch,{...centre(ore.stand),y:standY(at(ctx,{...ore.stand,y:ore.stand.y-1}),ore.stand.y)},'vein_frontier')
    if(!received(beside)){if(UNREACHED.has(beside?.code))miss();return beside}
    if(inspectDig(ctx,floor,branch,'vein_floor').code || inspectDig(ctx,p,branch,'vein').code){miss();vein.closing=true;return restoreVein(ctx,branch)}
    // What closes it is saved before anything is lifted: the ore's cell is filled, the slab's section finished again, and the
    // drop picked up from the slab.
    if(!vein.opened.some(old=>key(old)===key(p)))vein.opened.push(p)
    const stepId=floorStepOf(branch.plan,floor)
    if(stepId && !(vein.relight??=[]).includes(stepId))vein.relight.push(stepId)
    if(!(vein.collect??=[]).some(old=>key(old)===key(floor)))vein.collect.push(floor)
    if(!await save(ctx,branch,scope(ctx)))return blocked('MINE_CHECKPOINT','床下の鉱石の埋戻し範囲を保存します。','owner_released')
    for(const [cell,kind] of [[floor,'vein_floor'],[p,'vein']]){
      if(open(at(ctx,cell)))continue
      const out=await digCell(ctx,branch,cell,kind)
      if(!received(out)){if(!live(ctx))return stopped();miss();vein.closing=true;return out}
    }
    vein.mined++;veinBrake(ctx).taken()
    vein.closing=true
    if(!await save(ctx,branch,scope(ctx)))return blocked('MINE_CHECKPOINT','鉱脈の回収結果を保存します。','owner_released')
    return {...results.partial('MINE_VEIN_ADVANCED',{progress:{mined:vein.mined}}),serverConfirmed:true}
  }
  if(ore.ceiling){
    const p={x:ore.x,y:ore.y,z:ore.z},miss=()=>veinMiss(ctx,ore)
    if(fillCount(ctx)<vein.opened.length+1){vein.closing=true;return restoreVein(ctx,branch)}
    const under=await walkCell(ctx,branch,{...centre(ore.stand),y:require('./mine-common').standY(at(ctx,{...ore.stand,y:ore.stand.y-1}),ore.stand.y)},'vein_frontier')
    if(!received(under)){if(UNREACHED.has(under?.code))miss();return under}
    if(inspectDig(ctx,p,branch,'vein').code){miss();vein.closing=true;return restoreVein(ctx,branch)}
    if(!vein.opened.some(old=>key(old)===key(p)))vein.opened.push(p)
    const out=await digCell(ctx,branch,p,'vein')
    if(!received(out)){
      if(!live(ctx))return stopped()
      miss()
      vein.closing=true
      return out
    }
    vein.mined++;veinBrake(ctx).taken()
    if(!await save(ctx,branch,scope(ctx)))return blocked('MINE_CHECKPOINT','鉱脈の回収結果を保存します。','owner_released')
    return {...results.partial('MINE_VEIN_ADVANCED',{progress:{mined:vein.mined}}),serverConfirmed:true}
  }
  const {base,head,floor,neighbours}=ore.pocket,y=base.y
  const adding=[head,base].filter(p=>!open(at(ctx,p)) && !vein.opened.some(old=>key(old)===key(p))).length+(ore.floorOre?1:0)
  // Every opened cell must be closable with material already received in the
  // pack. Do not spend the last fill blocks on a new pocket and then strand
  // the refill ahead of the ordinary supply/return path.
  const budget = vein.opened.length + adding + (ore.belowCeiling ? 1 : 0)
  if(fillCount(ctx)<budget || budget>max){vein.closing=true;return restoreVein(ctx,branch)}
  // A two-high pocket gives the drops a reachable stand. Its floor is mined only as the ore the pocket was opened for
  // (floorOre), from the stand beside it.
  if(!solid(at(ctx,floor)) || !isMineNaturalBlock(at(ctx,floor)) || [base,head].some(p=>!open(at(ctx,p)) && !veinCell(branch.plan,p,at(ctx,p),{overOre:!!(ore.floorOre||ore.belowCeiling)}) && classifyMineCell(branch.plan,p).protected)){
    veinMiss(ctx,ore)
    vein.closing=true
    return restoreVein(ctx,branch)
  }
  const nearest=neighbours.filter(p=>open(at(ctx,p)) && open(at(ctx,{...p,y:p.y+1}))).sort((a,b)=>{const f=ctx.getFeet();return Math.hypot(a.x+.5-f.x,a.z+.5-f.z)-Math.hypot(b.x+.5-f.x,b.z+.5-f.z)})[0]
  if(!nearest){vein.closing=true;return restoreVein(ctx,branch)}
  const floorBlock=at(ctx,{...nearest,y:nearest.y-1}),to={...centre(nearest),y:require('./mine-common').standY(floorBlock,nearest.y)}
  const approach=await walkCell(ctx,branch,to,'vein_frontier')
  // An ore whose stand the Bot cannot walk to rests (supply-cell-rest.js) and the next look takes another or closes the
  // pocket: the same refused walk stood at every look (live 2026-12-03 11:27 JST, (15286,49,11509), MINE_WALK_REFUSED).
  if(!received(approach)){if(UNREACHED.has(approach?.code))veinMiss(ctx,ore);return approach}
  for(const p of [head,base]){
    if(open(at(ctx,p)))continue
    const checked=inspectDig(ctx,p,branch,'vein')
    if(checked.code){
      veinMiss(ctx,ore)
      vein.closing=true
      return restoreVein(ctx,branch)
    }
    if(!vein.opened.some(old=>key(old)===key(p)))vein.opened.push(p)
    if(vein.opened.length>max){vein.closing=true;return restoreVein(ctx,branch)}
    // The torch this wall holds comes off with it: its section's finish is asked again once the pocket is closed.
    const lit=torchSupportOf(branch.plan,p)
    if(lit && !branch.plan.closed?.includes(lit.stepId) && !(vein.relight??=[]).includes(lit.stepId)){
      vein.relight.push(lit.stepId)
      if(!await save(ctx,branch,scope(ctx)))return blocked('MINE_CHECKPOINT','鉱脈の松明の付け直しを保存します。','owner_released')
    }
    const out=await digCell(ctx,branch,p,'vein')
    if(!received(out)){
      if(!live(ctx))return stopped()
      veinMiss(ctx,ore)
      vein.closing=true
      return out
    }
    vein.mined++;veinBrake(ctx).taken()
  }
  if(ore.floorOre){
    const under={x:ore.x,y:ore.y,z:ore.z},miss=()=>veinMiss(ctx,ore)
    if(!solid(at(ctx,{...under,y:under.y-1})) || inspectDig(ctx,under,branch,'vein').code){miss();vein.closing=true;return restoreVein(ctx,branch)}
    if(!vein.opened.some(old=>key(old)===key(under)))vein.opened.push(under)
    const out=await digCell(ctx,branch,under,'vein')
    if(!received(out)){
      if(!live(ctx))return stopped()
      miss()
      vein.closing=true
      return out
    }
    vein.mined++;veinBrake(ctx).taken()
    // The drop lies in the ore's own cell. Return to the neighbour
    // before placing anything beneath the newly opened column.
    const down=await walkCell(ctx,branch,{...centre(base),y:under.y},'vein_collect')
    if(!received(down)){vein.closing=true;return down}
    const back=await walkCell(ctx,branch,to,'vein_frontier')
    if(!received(back)){vein.closing=true;return back}
    if(vein.cut){
      // Consecutive floor ores need a stand on the first restored floor.
      // Leave the cell in the closure ledger until the whole vein closes.
      const filled=await fillCell(ctx,branch,under,'vein_restore')
      if(!received(filled) || !live(ctx)){vein.closing=true;return live(ctx)?filled:stopped()}
      if(solid(at(ctx,under)) && !vein.frontier.some(p=>key(p)===key(base)))vein.frontier.push(base)
    }
    if(!await save(ctx,branch,scope(ctx)))return blocked('MINE_CHECKPOINT','鉱脈の回収結果を保存します。','owner_released')
    return {...results.partial('MINE_VEIN_ADVANCED',{progress:{mined:vein.mined}}),serverConfirmed:true}
  }
  const walked=await walkCell(ctx,branch,centre(base),'vein_collect')
  if(!received(walked)){vein.closing=true;return walked}
  if(!vein.frontier.some(p=>key(p)===key(base)))vein.frontier.push(base)
  if(!await save(ctx,branch,scope(ctx)))return blocked('MINE_CHECKPOINT','鉱脈の回収結果を保存します。','owner_released')
  return {...results.partial('MINE_VEIN_ADVANCED',{progress:{mined:vein.mined}}),serverConfirmed:true}
}

module.exports={workVein,restoreVein,observedVeinStep,sectionOre,candidates,ORES,FAR_SECTIONS,veinBrake,VEIN_BRAKE_MISSES,VEIN_BRAKE_MS}
