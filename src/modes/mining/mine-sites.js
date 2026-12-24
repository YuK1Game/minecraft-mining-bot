'use strict'

// A finished footprint remains protected. Only its geometry and storage
// registry survive retirement; per-cell ore estimates and live receipts do not.
const { planMine,PLAN_RULES,DIAMOND_PREFERRED_Y }=require('./mine-plan')
const { planMineExtension,STACKED }=require('./mine-extension')
const { nearest,reviveSite }=require('./mine-revive')
const { DIRECTIONS,segmentPoint,lineLength }=require('./mine-geometry')
const {selectedLayer,DEEP_RESOURCES}=require('./mine-layers')
const state=require('./mine-state')
const { at,air,solid,count,scope,live,received,save,blocked,stopped,results }=require('./mine-common')
const { enterMine,leaveMine }=require('./mine-route')
const { insideMine }=require('./mine-location')
const { observeCandidate,observationSignature,MAX_WAITS }=require('./mine-observation')
const { visitDeferred,visitUnknownCells,centreOf,withinWalk }=require('./mine-site-visit')
const { rememberPlanEvidence,planEvidenceCurrent,rejectsSite }=require('./mine-plan-evidence')
const MAX_BYTES=900000
const OFFSETS=[[0,0],[1,0],[0,1],[-1,0],[0,-1],[1,1],[-1,1],[-1,-1],[1,-1]]
// Rings at 48, 96, 144 and 192 m. Saved searches name a centre by its index, so rings are only appended.
const EXPANDED_OFFSETS=[...OFFSETS,...[2,3,4].flatMap(ring=>OFFSETS.slice(1).map(([x,z])=>[x*ring,z*ring]))]
// The archive holds as many sites as the search has centres. It was a fixed 8 from the time the search had the
// nine inner centres; the outer rings were added without it, and the eighth retirement ended all mining: with
// eight sites saved, nextMine answered MINE_SITE_LIMIT on every tick and no centre was looked at again.
// Real Realm 2026-11-23 22:42:47 JST: 「採掘範囲を使い終えたため…次の採掘場を調べます（保存済み8か所）」, then
// 22:42:49 「確認済み採掘場が8か所に達しました。」 with raw_iron 10/33. MAX_BYTES bounds the saved record.
const MAX_SITES=EXPANDED_OFFSETS.length
// The centre's own column can be a pond, a beach or a treetop. The columns around it are read too, the centre first.
const AROUND=[[0,0],...[4,8,12].flatMap(r=>[[r,0],[0,r],[-r,0],[0,-r],[r,r],[-r,r],[-r,-r],[r,-r]])]
const siteOffsets=sites=>sites.length?EXPANDED_OFFSETS:OFFSETS
const raw=ctx=>ctx.runtime.mineState?.()??ctx.runtime.raw()
const memory=ctx=>{ctx.memory.early??={};return ctx.memory.early.mine??={}}
const revisionOf=ctx=>{const world=ctx.runtime.host?.()?.world;return typeof world?.revision==='function'?world.revision():world?.revision??null}

function footprint(plan){
  const f=DIRECTIONS[plan.site.direction],r={x:-f.z,z:f.x},corners=[]
  for(const u of[0,plan.site.length-1])for(const v of[0,plan.site.width-1])corners.push({x:plan.site.anchor.x+f.x*u+r.x*v,z:plan.site.anchor.z+f.z*u+r.z*v})
  corners.push(...plan.shaft.columns,plan.shaft.ladder.support)
  const margin=Math.min(3,plan.vein?.radius??3)+1
  return {min:{x:Math.min(...corners.map(p=>p.x))-margin,y:plan.shaft.bottomY-3,z:Math.min(...corners.map(p=>p.z))-margin},max:{x:Math.max(...corners.map(p=>p.x))+margin,y:plan.shaft.topY+2,z:Math.max(...corners.map(p=>p.z))+margin}}
}

function compactSite(branch){
  const {evaluation,...geometry}=branch.plan
  return {version:1,plan:structuredClone(geometry),bounds:footprint(geometry),shaft:structuredClone(branch.shaft),storage:structuredClone(branch.storage??{pairs:{}}),
    progress:Object.fromEntries(Object.entries(branch.progress).map(([layer,p])=>[layer,{cursor:p.cursor,confirmedSteps:p.confirmedSteps,status:p.status,...(p.orderVersion?{orderVersion:p.orderVersion}:{}),...(p.blocked?.length?{blocked:structuredClone(p.blocked)}:{})}])),
    exhausted:branch.request?.resource??null,...(typeof branch.retiring==='string'?{retireReason:branch.retiring}:{}),...(branch.stackTried?{stackTried:true}:{}),...(branch.deepTried?{deepTried:true}:{}),...(branch.extensionDeferredScope?{extensionDeferredScope:branch.extensionDeferredScope}:{}),...(branch.entryShut?{entryShut:structuredClone(branch.entryShut)}:{}),...(branch.entryRetried?{entryRetried:true}:{})}
}

function protectedBySites(sites,world){
  const bounds=sites.filter(site=>state.sameWorld(site.plan?.scope,world)).map(site=>site.bounds??footprint(site.plan))
  return p=>bounds.some(b=>p.x>=b.min.x && p.x<=b.max.x && p.y>=b.min.y && p.y<=b.max.y && p.z>=b.min.z && p.z<=b.max.z)
}

// A new site is kept off what a retired one dug: each corridor and room with the cells round it, and its shaft with its
// entrance from the bottom to the surface. Rock between the corridors and the surface above them are free (user
// 2026-12-02 22:57 JST, 「両方ゆるめる」): the whole 128-block box up to the surface was kept, and every centre near the
// home answered MINE_NO_SAFE_RESOURCE_PLAN at its entrance (live 2026-12-02 22:16-22:33 JST, five centres, samples
// protected:true at (15349,80,11546), (15349,83,11602), (15222,76,11577)). Air a retired corridor left is still refused
// where it is received (the shaft and the construction stand in rock only).
const WORKING_MARGIN=1,SHAFT_MARGIN=3
function workingBoxes(site){
  const plan=site.plan
  if(!Array.isArray(plan?.segments) || !plan.segments.length || !plan.shaft?.columns?.length)return [site.bounds??footprint(plan)]
  const boxes=[]
  for(const segment of plan.segments){
    const corners=[0,lineLength(segment)-1].flatMap(i=>[0,segment.width-1].map(w=>segmentPoint(segment,i,w,0)))
    boxes.push({min:{x:Math.min(...corners.map(p=>p.x))-WORKING_MARGIN,y:segment.from.y-1-WORKING_MARGIN,z:Math.min(...corners.map(p=>p.z))-WORKING_MARGIN},
      max:{x:Math.max(...corners.map(p=>p.x))+WORKING_MARGIN,y:segment.from.y+segment.height+WORKING_MARGIN,z:Math.max(...corners.map(p=>p.z))+WORKING_MARGIN}})
  }
  const shaft=plan.shaft,columns=[...shaft.columns,shaft.ladder?.support,shaft.approach,shaft.topLanding,shaft.entryTorch?.position??shaft.entryTorch].filter(p=>Number.isFinite(p?.x)&&Number.isFinite(p?.z)).map(p=>({x:Math.floor(p.x),z:Math.floor(p.z)}))
  boxes.push({min:{x:Math.min(...columns.map(p=>p.x))-SHAFT_MARGIN,y:shaft.bottomY-3,z:Math.min(...columns.map(p=>p.z))-SHAFT_MARGIN},
    max:{x:Math.max(...columns.map(p=>p.x))+SHAFT_MARGIN,y:shaft.topY+2,z:Math.max(...columns.map(p=>p.z))+SHAFT_MARGIN}})
  return boxes
}
function protectedByWorkings(sites,world){
  const boxes=sites.filter(site=>state.sameWorld(site.plan?.scope,world)).flatMap(workingBoxes)
  return p=>boxes.some(b=>p.x>=b.min.x && p.x<=b.max.x && p.y>=b.min.y && p.y<=b.max.y && p.z>=b.min.z && p.z<=b.max.z)
}

function originAt(ctx,index,sites,origin=null){
  const home=ctx.shared.playerHouse?.origin,base=origin??(home?{...home,y:home.y+1}:sites[0]?.plan.shaft.approach??ctx.getFeet())
  if(index===0)return {origin:{...base}}
  const centre=centreOf(base,siteOffsets(sites)[index]),own=[],around=[],seen=new Set()
  // The next site's surface height comes from a received column, not the
  // old home's Y. Unknown air above a solid block is not an entrance.
  for(const [ax,az] of AROUND){
    const x=centre.x+ax,z=centre.z+az,unknown=ax||az?around:own
    for(let y=Math.min(318,Math.floor(base.y)+24);y>=Math.max(-58,Math.floor(base.y)-32);y--){
      const floor=at(ctx,{x,y:y-1,z}),body=at(ctx,{x,y,z}),head=at(ctx,{x,y:y+1,z})
      if([floor,body,head].some(b=>b?.known!==true)){
        for(const [i,b] of [floor,body,head].entries())if(b?.known!==true && unknown.length<18){const p={x,y:y+i-1,z},id=`${p.x},${p.y},${p.z}`;if(!seen.has(id)){seen.add(id);unknown.push(p)}}
        continue
      }
      if(solid(floor) && air(body) && air(head))return {origin:{x:x+0.5,y,z:z+0.5}}
    }
  }
  // The centre's own missing cells are asked for first. The columns around it are asked for only when the
  // centre is received and has no place to stand.
  return {unknown:own.length?own:around}
}

const MAX_OBSERVATION_CELLS = 48
const MAX_PENDING_RETRIES = 6
function observationCells(planned,origin=null,resource=null){
  const deep=DEEP_RESOURCES.includes(resource),seen=new Set(),exact=[],sections=[]
  for(const p of planned.needsObservation??[]){
    const cell=typeof p==='string'?Object.fromEntries(['x','y','z'].map((axis,i)=>[axis,Number(p.split(',')[i])])):{x:p.x*16+8,y:p.y*16+8,z:p.z*16+8}
    const id=`${cell.x},${cell.y},${cell.z}`
    if(seen.has(id))continue
    seen.add(id)
    if(typeof p==='string')exact.push(cell)
    else sections.push(cell)
  }
  const byOrder=(a,b)=>{
    if(origin && Number.isFinite(origin.x) && Number.isFinite(origin.z)){
      const da=Math.floor(Math.hypot(a.x-origin.x,a.z-origin.z)/16),db=Math.floor(Math.hypot(b.x-origin.x,b.z-origin.z)/16)
      if(da!==db)return da-db
    }
    return deep?Math.abs(a.y-DIAMOND_PREFERRED_Y)-Math.abs(b.y-DIAMOND_PREFERRED_Y):b.y-a.y
  }
  exact.sort(byOrder)
  sections.sort(byOrder)
  return [...exact,...sections].slice(0,MAX_OBSERVATION_CELLS)
}

// The Bot's own cell is evidence only for the extension's survey; for a site candidate only the chunk it stands in (a
// stand a few blocks over brings no column the server did not announce already), and for a far one (not withinWalk)
// not even that. Counted for all, every stand change after a standstill (「立つ場所を変えます」) made all nine deferred
// candidates ready again, each was deferred again after its waits, and the visits that do bring a far centre's terrain
// never came (live 2026-12-02 21:00-21:41 JST, 76 「受信を確認できない候補を保留」 and MINE_TERRAIN_UNREQUESTABLE every
// few seconds, no trip).
const candidateEvidence=(ctx,wait,near='cell')=>JSON.stringify([observationSignature(ctx,[...wait.cells,...(wait.observation?.frontier??[])]),near&&ctx.getFeet()&&(near==='cell'?Object.fromEntries(Object.entries(ctx.getFeet()).map(([k,v])=>[k,Math.floor(v)])):{cx:Math.floor(ctx.getFeet().x/16),cz:Math.floor(ctx.getFeet().z/16)})])

// A settled candidate hands the search to the next one that is neither deferred nor rejected. A deferred candidate
// taken up again (new evidence, or its visit) is one candidate, not the start of a new sweep: search.index+1 walked
// the 30 deferred ones after it again, each deferred anew, a stand change at the end took one up again, and the visits
// of the spent search never came (live 2026-12-02 21:48-21:59 JST: index 22 back to 15, 31 deferred, no trip).
function advance(search,from,candidateCount){
  let next=from+1
  while(next<candidateCount && (search.deferred?.[next] || search.rejected?.[next]))next++
  search.index=next
}
// Each deferred candidate is taken up again for new evidence at most this many times; after that only its visit.
const MAX_REVISITS=2

// A far centre (beyond the survey walk) whose terrain was asked for twice and did not come: the server sends no
// columns that far from the player, so the waits only spent minutes before the deferral and the visit (live
// 2026-12-09 11:43-11:52 JST: candidates 0, 1 and 4, 80 m off, y -20, 48 cells all unknown, each held 2-4 minutes until
// the stall release deferred it). It is deferred at once, and visitDeferred goes there when the list is spent.
const FAR_ASKS=2,UNSENT=/^MINE_TERRAIN_(?:REQUESTED|WAITING|UNREQUESTABLE)$/
async function observeSite(ctx,search,wait,offsets){
  const near=withinWalk(ctx,search,offsets[wait.index])
  const before=scope(ctx),out=await observeCandidate(ctx,wait,{cells:wait.cells,reason:wait.code,travel:near})
  if(!live(ctx,before))return {result:stopped()}
  if(!near && !out.defer && !out.changed && UNSENT.test(out.result?.code??'') && (wait.observation?.attempts??0)>=FAR_ASKS){
    out.defer=true
    out.result=blocked('MINE_OBSERVATION_DEFERRED','遠くて受信できない候補を保留し、あとでその場所へ行って調べます。')
  }
  if(out.defer){
    search.deferred??={}
    search.deferred[wait.index]={...wait,signature:candidateEvidence(ctx,wait,withinWalk(ctx,search,offsets[wait.index])&&'chunk'),deferCode:out.result.code}
    delete search.wait;advance(search,wait.index,offsets.length)
  }else if(out.changed){wait.terrainReceiptId=null;delete search.deferred?.[wait.index]}
  if(!await save(ctx,null,before))return {result:blocked('MINE_CHECKPOINT','採掘候補の観測結果を保存します。','owner_released')}
  return {result:out.defer || out.changed?{...out.result,retry:{kind:'now'}}:out.result}
}

async function observeExtension(ctx,branch,search){
  const before=scope(ctx)
  if(!live(ctx,before))return stopped()
  if(branch.segmentTask || branch.vein || branch.pendingAction)return blocked('MINE_OBSERVATION_PENDING_WORK','施工中の区間と埋戻しを完了してから下層を観測します。','inventory_update')
  // Live 2026-11-27 13:56 JST: after finishing home_reserve at base (112 m away),
  // the lower-layer extension cells at the mine were all unreceived. Walk/travel
  // back to the mine entrance first so the server sends the mine's chunks.
  const approach=branch.plan?.shaft?.approach,feet=ctx.getFeet?.()
  if(approach && feet && !insideMine(ctx,branch) && Math.hypot(feet.x-approach.x,feet.z-approach.z)>24){
    const entered=await enterMine(ctx,branch)
    if(!live(ctx,before))return stopped()
    if(!received(entered))return entered
    delete branch.extensionSearch
    if(!await save(ctx,branch,before))return blocked('MINE_CHECKPOINT','採掘場へ戻った後の観測状態を保存します。','owner_released')
    return results.partial('MINE_OBSERVATION_RECEIVED',{evidence:entered.evidence})
  }
  if(search.deferred && (search.stalled || search.giveUp || search.signature===candidateEvidence(ctx,search))){
    // Cells too far to be received from the mine: once over them (mine-site-visit.js visitUnknownCells).
    const visit=await visitUnknownCells(ctx,branch,search.cells)
    if(visit){if(!live(ctx,before))return stopped();if(visit.status==='partial')delete branch.extensionSearch;if(!await save(ctx,branch,before))return blocked('MINE_CHECKPOINT','下層の観測結果を保存します。','owner_released');return visit}
    if(search.giveUp){
      delete branch.extensionSearch
      branch.extensionDeferredScope=before
      return retireMine(ctx,branch)
    }
    if(search.stalled){delete search.stalled;search.signature=candidateEvidence(ctx,search);await save(ctx,branch,before)}
    return blocked('MINE_OBSERVATION_EXHAUSTED','既設の上層を保持しています。下層の受信が変わるまで観測移動を繰り返しません。')
  }
  // A lower survey can start while the Bot is underground. Use the existing
  // confirmed return route before any surface observation, never a direct
  // walk through the shaft, and never while construction/refill debt remains.
  if((search.observation?.waits??0)>=MAX_WAITS-1){
    const left=await leaveMine(ctx,branch)
    if(!live(ctx,before))return stopped()
    if(!received(left))return left
  }
  const out=await observeCandidate(ctx,search,{cells:search.cells,reason:search.code,branch})
  if(!live(ctx,before))return stopped()
  if(out.defer){search.deferred=true;search.signature=candidateEvidence(ctx,search)}
  if(out.changed){search.terrainReceiptId=null}
  if(!await save(ctx,branch,before))return blocked('MINE_CHECKPOINT','下層の観測結果を保存します。','owner_released')
  // Terrain receipt asks for another planning pass; it does not establish
  // the absent lower layer for ensureMineLayer's caller.
  return out.changed?results.partial('MINE_OBSERVATION_RECEIVED',{evidence:out.result.evidence}):out.result
}

function rejectSite(ctx,search,plan,candidateCount){
  const {code,diagnostics={}}=plan,index=search.index
  const details={code,unknown:diagnostics.unknown,ore:diagnostics.observedOres,unsafe:diagnostics.rejectedHazard,lowerYs:diagnostics.lowerYs,samples:diagnostics.unsafeSamples}
  search.rejected??={}
  if(JSON.stringify(search.rejected[index])!==JSON.stringify(details))ctx.log?.(`採掘候補 ${index+1}/${candidateCount}: ${JSON.stringify(details)}`)
  search.rejected[index]=details
}

// A search belongs to one request, one life and the planner's rules: any of them changing starts it over.
const searchKey=(resource,targetHeld,liveScope)=>JSON.stringify([resource,targetHeld,liveScope,PLAN_RULES])

async function nextMine(ctx,resource,targetHeld){
  const mine=memory(ctx),sites=mine.sites??=[],revision=revisionOf(ctx),worldScope=state.mineWorldScope(raw(ctx))
  const world=ctx.runtime.host?.()?.world??{getBlock:ctx.getBlock}
  if(!live(ctx))return {result:stopped()}
  if(mine.branch?.segmentTask || mine.branch?.vein || mine.branch?.pendingAction)return {result:blocked('MINE_OBSERVATION_PENDING_WORK','施工中の区間と埋戻しを完了してから次の採掘場を調べます。','inventory_update')}
  // A mine left with its shaft and stores standing (or with an unfinished layer for this resource, e.g. Y=-55 diamond)
  // is taken up again before a new site is looked for (mine-revive.js).
  if(!mine.branch){
    const home=ctx.shared?.playerHouse?.origin??ctx.getFeet(),site=nearest(sites,worldScope,home,resource,scope(ctx),(ctx.now??Date.now)())[0]
    if(site){
      const branch=reviveSite(site),search=mine.search
      mine.sites=sites.filter(other=>other!==site);mine.branch=branch;delete mine.search
      if(!await save(ctx,branch)){mine.sites=sites;delete mine.branch;if(search)mine.search=search;return {result:blocked('MINE_CHECKPOINT','再利用する採掘場の記録を保存します。','owner_released')}}
      const activeLayer=selectedLayer(branch,resource)??branch.plan.layers[0]
      ctx.log?.(`プレイヤーモード: 引退していた近くの採掘場（${activeLayer.id==='upper'?'上層':activeLayer.id}Y${activeLayer.y}・入口 ${Math.floor(branch.plan.shaft.approach.x)}, ${Math.floor(branch.plan.shaft.approach.z)}）を再利用します`)
      return {branch}
    }
  }
  if(sites.length>=MAX_SITES)return {result:blocked('MINE_SITE_LIMIT',`確認済み採掘場が${MAX_SITES}か所に達しました。保管した鉱石と採掘範囲を確認します。`,'supplies_changed')}
  const search=mine.search??={index:0},candidateCount=siteOffsets(sites).length
  const requestKey=searchKey(resource,targetHeld,scope(ctx))
  if(search.requestKey!==requestKey){search.requestKey=requestKey;search.index=0;delete search.wait;delete search.deferred;delete search.exhaustedRevision;delete search.origin;delete search.rejected;delete search.entranceSurveyed;delete search.visited;delete search.pending}
  // A search saved with a longer centre list keeps no centre this list lacks.
  if(search.wait?.index>=candidateCount)delete search.wait
  for(const [id,wait] of Object.entries(search.deferred??{}))if(!(wait?.index<candidateCount))delete search.deferred[id]
  // Observation moves must not move the nine fixed candidate centres too.
  search.origin??=originAt(ctx,0,sites).origin
  // Reconsider a legacy exhausted search once with measured entrances,
  // without resetting any saved observation budgets.
  if(search.index>=candidateCount && search.exhaustedRevision!=null && !search.deferred && !search.entranceSurveyed){
    search.index=0;search.rejected={};search.entranceSurveyed=true;delete search.exhaustedRevision
    if(!await save(ctx,null))return {result:blocked('MINE_CHECKPOINT','採掘候補の判定を保存します。','owner_released')}
  }
  search.entranceSurveyed=true
  if(search.wait?.requestKey===requestKey && search.wait?.index===search.index && planEvidenceCurrent(world,search.wait.terrainReceiptId)){
    return observeSite(ctx,search,search.wait,siteOffsets(sites))
  }
  if(search.index>=candidateCount){
    // An unrelated packet does not reset exhausted walk/request budgets.
    // Revisit only a deferred candidate whose own missing-cell evidence
    // changed. An unknown column cannot monopolise the remaining candidates.
    const offsets=siteOffsets(sites),ready=Object.values(search.deferred??{}).find(wait=>!wait.stalled && (wait.revisits??0)<MAX_REVISITS && wait.signature!==candidateEvidence(ctx,wait,withinWalk(ctx,search,offsets[wait.index])&&'chunk'))
    if(!ready){
      // Nothing brings the terrain of a far centre here: go to each deferred centre once (mine-site-visit.js).
      const visit=await visitDeferred(ctx,search,siteOffsets(sites))
      return visit??{result:blocked('MINE_OBSERVATION_EXHAUSTED',`周囲${candidateCount}か所の観測候補を確認しました。安全に進めない候補は保留し、対象の地形受信が変わるまで待ちます。`)}
    }
    search.index=ready.index;search.wait={...ready,revision:null,revisits:(ready.revisits??0)+1};delete search.deferred[ready.index]
  }
  const entranceReceipt=world.observeTerrain?.()
  const found=entranceReceipt?entranceReceipt.run(()=>originAt(ctx,search.index,sites,search.origin)):originAt(ctx,search.index,sites,search.origin)
  let planned
  if(!found.origin)planned={status:found.unknown.length?'observing':'blocked',code:'MINE_SURFACE_OBSERVATION_NEEDED',needsObservation:[],terrainReceipt:entranceReceipt}
  else {
    const archived=protectedByWorkings(sites,worldScope)
    const homeGuard=require('../../safety/house-protection').createHouseProtection(()=>({...ctx.shared.playerHouse,protectedOrigins:[...(ctx.shared.playerHouse?.protectedOrigins??[]),...(ctx.memory?.early?.waterguard?.origin?[ctx.memory.early.waterguard.origin]:[])]}),{includeYardRing:true})
    const isProtected=p=>archived(p) || homeGuard({known:true,name:'minecraft:stone'},p.x,p.y,p.z).houseBlock===true
    // Building stone is the by-product of a normal upper iron/coal layout.
    // Its target is held cargo, not a fabricated ore forecast for stone.
    planned=await planMine({world,getState:()=>raw(ctx),origin:found.origin,resource:resource==='cobblestone'?'raw_iron':resource,targetCount:resource==='cobblestone'?1:Math.max(1,targetHeld-count(ctx,resource)),isProtected},{signal:ctx.signal})
  }
  if(!live(ctx))return {result:stopped()}
  if(planned.status!=='planned'){
    const cells=found.unknown??observationCells(planned,found.origin,resource)
    if(cells.length){
      delete search.pending?.[search.index]
      const previous=search.wait?.index===search.index?search.wait:search.deferred?.[search.index]
      search.wait={revision,requestKey,index:search.index,code:planned.code??'MINE_PLAN_PENDING',cells,terrainReceiptId:rememberPlanEvidence(world,planned.terrainReceipt),...(previous?.observation?{observation:previous.observation}:{}),...(previous?.revisits?{revisits:previous.revisits}:{})}
      return observeSite(ctx,search,search.wait,siteOffsets(sites))
    }else if(rejectsSite(planned)){
      delete search.pending?.[search.index]
      rejectSite(ctx,search,planned,candidateCount)
      delete search.wait;advance(search,search.index,candidateCount)
      if(search.index>=candidateCount)search.exhaustedRevision=revision
    }else{
      if(planned.status==='cancelled')return {result:stopped()}
      if(planned.code==='MINE_SCOPE_CHANGED')return {result:blocked(planned.code,'採掘候補を保持し、観測・計算の条件を確認します。','owner_released')}
      search.pending??={}
      const tries=(search.pending[search.index]??0)+1
      search.pending[search.index]=tries
      if(planned.code==='MINE_PLAN_BUDGET' || tries>=MAX_PENDING_RETRIES){
        const offsets=siteOffsets(sites),offset=offsets[search.index],centre=offset?centreOf(search.origin,offset):null
        const wait={revision,requestKey,index:search.index,code:planned.code??'MINE_PLAN_PENDING',cells:centre?[{x:centre.x,y:Math.floor(search.origin.y),z:centre.z}]:[],stalled:true,revisits:MAX_REVISITS}
        search.deferred??={}
        search.deferred[search.index]={...wait,signature:candidateEvidence(ctx,wait,withinWalk(ctx,search,offset)&&'chunk'),deferCode:planned.code??'MINE_PLAN_PENDING'}
        delete search.wait;delete search.pending[search.index];advance(search,search.index,candidateCount)
        if(!await save(ctx,null))return {result:blocked('MINE_CHECKPOINT','保留した採掘候補の記録を保存します。','owner_released')}
        return {result:blocked(planned.code??'MINE_PLAN_PENDING','この採掘候補の計算・受信が安定しないため保留し、別の候補を調べます。','now')}
      }
      await save(ctx,null)
      return {result:blocked(planned.code??'MINE_PLAN_PENDING','採掘候補を保持し、観測・計算の条件を確認します。','now')}
    }
    if(!await save(ctx,null))return {result:blocked('MINE_CHECKPOINT','次の採掘候補の確認結果を保存します。','owner_released')}
    return {result:blocked(planned.code??'MINE_PLAN_PENDING','既存の採掘場を保護し、次の2層の採掘範囲を観測しています。','now')}
  }
  if(sites.some(site=>site.plan.id===planned.plan.id)){
    rejectSite(ctx,search,{code:'MINE_SITE_ALREADY_USED'},candidateCount)
    delete search.wait;advance(search,search.index,candidateCount)
    if(search.index>=candidateCount)search.exhaustedRevision=revision
    await save(ctx,null)
    return {result:blocked('MINE_SITE_ALREADY_USED','使い終えた採掘範囲を除外し、別の範囲を確認します。','now')}
  }
  const plan=planned.plan,branch={version:1,plan,progress:Object.fromEntries(plan.layers.map(layer=>[layer.id,state.createMineState(plan,{layer:layer.id})])),request:null,failures:{}}
  mine.branch=branch;delete mine.search
  if(!await save(ctx,branch))return {result:blocked('MINE_CHECKPOINT','採掘場の計画を保存できません。','owner_released')}
  const lower=plan.layers.find(layer=>layer.id==='lower')
  ctx.log?.(`プレイヤーモード: 採掘場を計画しました（上層Y${plan.layers[0].y}${lower?`・下層Y${lower.y}`:'・下層は受信後に拡張'}、${plan.site.width}×${plan.site.length}）`)
  return {branch}
}

// stack: iron or coal with the upper level worked out; the second level is planned as a lower layer is (mine-extension.js).
async function ensureMineLayer(ctx,branch,{resource,targetHeld=1,stack=false}={}){
  if(!live(ctx))return stopped()
  if(!stack && selectedLayer(branch,resource))return {...results.completed('MINE_LAYER_PLANNED'),serverConfirmed:true}
  if(branch.segmentTask || branch.vein || branch.pendingAction)return blocked('MINE_EXTENSION_PENDING_WORK','未確認の施工と鉱脈の埋戻しを終えてから下層を計画します。','inventory_update')
  const before=scope(ctx),previous=branch.plan,revision=revisionOf(ctx),requestKey=JSON.stringify([resource,targetHeld,before,previous.id,previous.revision??1])
  const world=ctx.runtime.host?.()?.world??{getBlock:ctx.getBlock}
  if(branch.extensionSearch?.requestKey===requestKey && planEvidenceCurrent(world,branch.extensionSearch.terrainReceiptId)){
    const search=branch.extensionSearch
    if(search.status==='observing' || search.cells?.length)return observeExtension(ctx,branch,search)
    return blocked(search.code,'現在の縦坑と上層を保持し、下層の安全な延伸範囲の受信を待ちます。')
  }
  const mine=memory(ctx),isProtected=protectedBySites(mine.sites??[],previous.scope)
  const planned=await planMineExtension({world,getState:()=>raw(ctx),plan:previous,origin:ctx.getFeet(),resource,targetCount:Math.max(1,targetHeld-count(ctx,resource)),
    ownedFills:[...(branch.supportFills??[]),...(branch.temporarySeals??[])],isProtected},{signal:ctx.signal})
  if(!live(ctx,before))return stopped()
  if(mine.branch!==branch || branch.plan!==previous)return blocked('MINE_EXTENSION_CHANGED','現在の採掘計画と拡張対象を照合します。','owner_released')
  if(planned.status!=='planned'){
    // Only a complete received comparison can retire this footprint. A
    // budget, cancellation, save failure or unknown cell is never evidence
    // that its lower layer is impossible. On 128x128 sites, rejectedUnknown===0
    // means every required shaft/storage/opening cell was received and rejected.
    const confirmedRejection=planned.diagnostics?.unknown===0 || (planned.code==='MINE_NO_SAFE_RESOURCE_PLAN' && planned.diagnostics?.rejectedUnknown===0)
    if(planned.status==='blocked' && confirmedRejection && ['MINE_NO_OBSERVED_LOWER_ORE','MINE_NO_SAFE_RESOURCE_PLAN','MINE_SHAFT_DEPTH_EXCEEDED','MINE_LAYER_LIMIT'].includes(planned.code)){
      if(STACKED.includes(resource))branch.stackTried=true
      else if(DEEP_RESOURCES.includes(resource))branch.deepTried=true
      return retireMine(ctx,branch)
    }
    const cells=observationCells(planned,previous?.shaft?.approach,resource)
    const previousSearch=branch.extensionSearch?.requestKey===requestKey?branch.extensionSearch:null
    branch.extensionSearch={requestKey,revision,status:planned.status,code:planned.code??'MINE_PLAN_PENDING',cells,terrainReceiptId:rememberPlanEvidence(world,planned.terrainReceipt),
      ...(previousSearch?.observation?{observation:previousSearch.observation}:{}),...(previousSearch?.deferred?{deferred:true,signature:previousSearch.signature}:{}),...(previousSearch?.stalled?{stalled:true}:{}),...(previousSearch?.giveUp?{giveUp:true}:{})}
    if(planned.status==='observing' || cells.length)return observeExtension(ctx,branch,branch.extensionSearch)
    if(!await save(ctx,branch,before))return blocked('MINE_CHECKPOINT','下層の観測状況を保存します。','owner_released')
    return blocked(planned.code??'MINE_PLAN_PENDING','既設の上層を保持し、下層の鉱石と施工範囲を確認します。')
  }
  const added=planned.plan.layers.find(layer=>!previous.layers.some(old=>old.id===layer.id))
  let progress
  try{progress=state.extendMineProgress(branch.progress,{previous,plan:planned.plan})}
  catch{return blocked('MINE_EXTENSION_STATE_INVALID','既設の上層と進捗を保持できる拡張計画か確認します。','owner_released')}
  const previousProgress=branch.progress,previousSearch=branch.extensionSearch
  branch.plan=planned.plan;branch.progress=progress;delete branch.extensionSearch
  if(!await save(ctx,branch,before)){
    branch.plan=previous;branch.progress=previousProgress
    if(previousSearch)branch.extensionSearch=previousSearch
    return blocked('MINE_CHECKPOINT','上層を保持した下層の計画を保存します。','owner_released')
  }
  ctx.log?.(`プレイヤーモード: 既設の採掘層と縦坑を保持し、採掘層 ${added.id}（Y${added.y}）を追加しました`)
  return {...results.completed('MINE_LAYER_PLANNED',{evidence:{planOnly:true,planId:planned.plan.id,revision:planned.plan.revision,addedLayer:added.id}}),serverConfirmed:true}
}

async function retireMine(ctx,branch,reason=null){
  if(branch.pendingAction || branch.vein || branch.segmentTask)return blocked('MINE_RETIRE_PENDING_ACTION','未確認の施工と鉱脈の埋戻しを終えてから次の採掘場へ移ります。','inventory_update')
  if(!branch.retiring){
    branch.retiring=reason??true
    if(!await save(ctx,branch)){delete branch.retiring;return blocked('MINE_CHECKPOINT','採掘場からの帰路を保存します。','owner_released')}
  }
  const left=await leaveMine(ctx,branch)
  if(!received(left) || !live(ctx))return live(ctx)?left:stopped()
  if(left.code==='MINE_OUTSIDE'){
    const outside=await ctx.minePorts.confirmPosition(ctx.getFeet())
    if(!received(outside) || !live(ctx))return live(ctx)?outside:stopped()
  }
  const mine=memory(ctx),sites=mine.sites??=[],search=mine.search
  if(sites.length>=MAX_SITES)return blocked('MINE_SITE_LIMIT','確認済み採掘場の保管と範囲を見直します。','supplies_changed')
  const archived=compactSite(branch),next=[...sites,archived]
  if(Buffer.byteLength(JSON.stringify(next))>MAX_BYTES)return blocked('MINE_ARCHIVE_LIMIT','採掘場の保存容量を確認します。','owner_released')
  mine.sites=next;delete mine.branch
  // Re-evaluate the home area once with the old footprint protected, then
  // move through the eight fixed neighbouring survey centres if it is full.
  mine.search={index:0}
  if(!await save(ctx,null)){mine.branch=branch;mine.sites=sites;mine.search=search;return blocked('MINE_CHECKPOINT','採掘場の保存を確認します。','owner_released')}
  const reasonText={
    MINE_SHAFT_ENTRY_BACKING_BLOCKED:'入口の支持位置を使えないため',
    MINE_SHAFT_LANDING_UNSUPPORTED:'次の足場を設置できない空洞を確認したため',
    MINE_ENTRANCE_DIG_REFUSED:'入口の掘削に届く足場を確保できないため',
    MINE_ENTRANCE_DIG_ROUNDS:'入口の掘削が完了しないため',
    MINE_ENTRANCE_STALLED:'縦坑の入口施工が進まないため',
    MINE_ENTRY_UNREACHABLE:'入口の床がなく採掘場へ入れないため'
  }
  const detail=reasonText[archived.retireReason]??'採掘範囲を使い終えたため'
  ctx.log?.(`プレイヤーモード: ${detail}、確認済みの施工を残して次の採掘場を調べます（保存済み${next.length}か所）`)
  return {...results.partial('MINE_SITE_RETIRED',{progress:{sites:next.length}}),serverConfirmed:true}
}

// The mine in hand is put by, with its cursor, for a nearer one that can be taken up again (mine-revive.js). Only with
// no work open and the Bot outside it; nothing is walked or dug for this.
async function parkMine(ctx,branch){
  if(branch.pendingAction || branch.vein || branch.segmentTask || branch.retiring || insideMine(ctx,branch))return false
  const mine=memory(ctx),sites=mine.sites??=[],search=mine.search
  if(sites.length>=MAX_SITES)return false
  const next=[...sites,compactSite(branch)]
  if(Buffer.byteLength(JSON.stringify(next))>MAX_BYTES)return false
  mine.sites=next;delete mine.branch;mine.search={index:0}
  if(!await save(ctx,null)){mine.branch=branch;mine.sites=sites;if(search)mine.search=search;else delete mine.search;return false}
  return true
}

module.exports={parkMine,nextMine,ensureMineLayer,retireMine,compactSite,footprint,protectedBySites,protectedByWorkings,originAt,revisionOf,searchKey,MAX_SITES,MAX_BYTES}
