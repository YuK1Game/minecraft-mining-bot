'use strict'

const {mineSteps,stepCells,upgradeMineGeometry,MAX_SIDE}=require('./mine-geometry')
const state=require('./mine-state')
const {at,air,solid,inventory,count,scope,live,received,save,pending,blocked,stopped,results}=require('./mine-common')
const {bottomSlab}=require('./mine-observed')
const {excavateSegment,inspectDig}=require('./mine-excavate')
const {blockRule}=require('../../quarry/quarry-rules')
const {retainStorageTorchSupport}=require('./mine-storage-layout')
const {ensureShaft,fillCell}=require('./mine-shaft')
const {walkLayer,reachLayer,leaveMine,enterMine:entry}=require('./mine-route')
const {workVein,restoreVein,observedVeinStep}=require('./mine-veins')
const {cellRest}=require('../supply-cell-rest')
const {nextMine,retireMine,ensureMineLayer,parkMine}=require('./mine-sites')
const {addIronBand}=require('./mine-iron-band')
const {nearerSite}=require('./mine-revive')
const {noteMineProgress,noteMinePreparation,noteShaftStage}=require('./mine-progress')
const {checkStock,stockIsChecked,depositMine,accessibleStock,noteStockRoute,roomsAbove}=require('./mine-stock')
const {mineLocation,insideMine}=require('./mine-location')
const {occupied,constructionKeep}=require('./mine-carry')
const {ladderDetail}=require('./mine-ladder-result')
const {mergeKeep}=require('../house/waterguard-carry')
const {commissioningPlan}=require('./mine-commissioning')
const {laddersPending,noteEntry,entryShut}=require('./mine-needs')
const {exhausted:approachExhausted,LIMIT:APPROACH_MISSES}=require('./mine-approach')
const ENTRANCE_REFUSE_LIMIT=3
const {layerOf,layerFor,DEEP_RESOURCES}=require('./mine-layers')
const STUCK_SEGMENT_TRIES=12
// One section of a branch is dug and finished in a few minutes; one begun this long ago stands (requestMine).
const SEGMENT_MAX_MS=20*60000
const MINERALS=new Set(['raw_iron','coal','diamond','raw_gold','redstone','cobblestone'])
const bare=name=>String(name??'').replace(/^minecraft:/,'')
// On this mine: iron and coal work the upper level, and the level stacked under it once the upper one is worked out
// (mine-extension.js STACKED).
const {STACKED}=require('./mine-extension')
// The upper level is worked out: a second level in the same shaft is planned before the mine is left. The plan's own
// answer leaves the mine when no level under it can be worked (mine-sites.js ensureMineLayer).
async function stackOrRetire(ctx,branch,layer,resource,targetHeld){
  if(!STACKED.includes(resource))return outcome(await retireMine(ctx,branch),'確認済みの収納と坑道を残し、次の採掘場へ移ります。')
  // Kept with the mine when it is left after this: a stack refused once is not asked for again by taking the mine up.
  branch.stackTried=true
  const planned=await ensureMineLayer(ctx,branch,{resource,targetHeld,stack:true})
  return outcome(planned,received(planned)?'同じ縦坑の下に次の採掘層を足しました。':'同じ縦坑の下に足す採掘層を調べています。')
}
const enabled=ctx=>!!ctx.minePorts || ctx.shared?.botMode==='player' || ctx.shared?.playerWanted===true || !!ctx.memory?.early?.mine?.branch
const outcome=(result,reason)=>pending(ladderDetail(result)??reason??result?.detail??`採掘場の確認を続けます（${result?.code??'WAIT'}）。`,result)
const raw=ctx=>ctx.runtime.mineState?.()??ctx.runtime.raw()
const mineOf=ctx=>ctx.memory?.early?.mine?.branch
const inside=insideMine
// Occupied main slots at which the layer's chest is visited; three stay free for ore of a new kind meanwhile.
const DEPOSIT_AT=33
// A dig the mining action refused for the target itself or its neighbours (a fluid or falling block beside it, a
// block outside the automatic mining list): it is refused the same way from every stand, so the branch is sealed and
// skipped like a hazard; so is a face no received stand can see, after the same four tries (live 2026-11-26 15:09-15:29 JST,
// upper:branch-110-right:9, (9687,17,10230): 「射程内の採掘面への視線が遮られているか、未取得です」 from every stand) (live 2026-11-26 03:22-03:31 JST, upper:branch-44-right:12, (9753,17,10228): 「対象の隣に液体・
// 落下ブロックなどがあります」 for ten minutes). A refusal for reach, sight or a missing tool is not one.
// MINE_FINISH_STAND_UNAVAILABLE (an opening of the section, usually into a cave, that no received stand can reach
// to close) is counted and closed the same way (live 2026-11-26 05:21, 05:48 and 07:16-07:21 JST: the section's
// finish held the mine five minutes and more each time).
const hazardRefusal=out=>out?.code==='MINE_DIG_REFUSED' && /液体・落下ブロック|自動採掘の対象外|追加レイヤー|採掘面への視線が遮られているか、未取得/.test(String(out.detail??''))

async function deliverRequest(ctx,branch,reason){
  const before=scope(ctx),request=branch.request,out=await leaveMine(ctx,branch)
  if(!received(out) || !live(ctx,before))return outcome(out)
  if(branch.request!==request || count(ctx,request.resource)<request.targetHeld)return outcome(blocked('MINE_DELIVERY_CHANGED','帰還した資材の受信数を再確認します。'))
  // Consuming a delivered batch must not resurrect an old mining request.
  // Only a received exit and its durable checkpoint complete this request.
  request.delivered=true
  if(!await save(ctx,branch,before)){
    delete request.delivered
    return outcome(blocked('MINE_CHECKPOINT','資材の帰還確認を保存します。','owner_released'))
  }
  return {done:true,reason,result:results.completed('MINE_SUPPLY_DELIVERED')}
}

function remainingPickBlock(ctx,branch,step){
  let name=null,tier=0
  const cells=stepCells(branch.plan,step)
  const consider=(p,needsDig)=>{
    if(!needsDig)return
    const block=at(ctx,p),rule=blockRule(block?.name)
    if(rule?.needs==='pickaxe' && rule.tier>tier){
      name=block.name
      tier=rule.tier
    }
  }
  for(const p of cells.clear)consider(p,inspectDig(ctx,p,branch,'corridor').clear===false)
  // Floor replacement (mine-lighting.js) also mines non-slab floor blocks before
  // placing cobblestone slabs; include them so an iron-tier ore (e.g. gold or
  // redstone at Y=15) triggers tool upgrade instead of looping on MINE_TOOL_SUPPLY.
  for(const entry of cells.floor??[]){
    const p=entry.position??entry,b=at(ctx,p)
    consider(p,b?.known===true && !air(b) && !bottomSlab(b))
  }
  return name
}

async function prepare(ctx,branch,layer,{blockName=null,shaftOnly=false}={}){
  const previous=ctx.mineSupplyWork
  ctx.mineSupplyWork=true
  try{
    const outcome=await ctx.minePorts.ensureSupplies(branch.plan,{layer,request:branch.request,blockName,shaftOnly})
    if(!received(outcome))noteMinePreparation(ctx,branch,layer)
    return outcome
  }finally{ctx.mineSupplyWork=previous}
}

// The entry's ladder move refused for a broken ladder (a rung received as air) is followed by the shaft work, which
// re-places missing rungs, and one more try: the move alone was refused for an hour at the entrance with the rung at Y65
// gone (live 2026-11-29 12:52-13:56 JST, LADDER_CONTINUITY_UNCONFIRMED).
async function enterRepairing(ctx,branch,layer){
  const first=await entry(ctx,branch)
  if(received(first) || !/CONTINUITY|LADDER_TARGET_UNSUPPORTED|はしごと乗降する足場/.test(`${first?.code??''} ${first?.detail??''}`))return first
  const fixed=await ensureShaft(ctx,branch,layer)
  const said=`${first?.code}>${fixed?.code}`
  if(ctx.shared && ctx.shared.mineEnterRepairSaid!==said){ctx.shared.mineEnterRepairSaid=said;ctx.log?.(`採掘場: 入口のはしご補修 ${said}（${String(fixed?.detail??'').slice(0,80)}）`)}
  if(!received(fixed))return fixed
  return entry(ctx,branch)
}

async function stepLayer(ctx,branch,layer,{lobbyOnly=false,finishOnly=false}={}){
  noteMineProgress(ctx)
  const progress=branch.progress[layer],steps=mineSteps(branch.plan,{layer}),step=steps[progress.cursor]
  if(!step || lobbyOnly && step.kind!=='storage')return {...results.completed('MINE_LOBBY_READY'),serverConfirmed:true}
  if(branch.segmentTask && (branch.segmentTask.stepId!==step.id || branch.segmentTask.cursor!==progress.cursor || branch.segmentTask.layer!==layer))return blocked('MINE_ACTIVE_STEP_MISMATCH','保存した施工区間と現在の坑道を照合します。','owner_released')
  // The plan left this branch step out for a hazard beside it (mine-plan.js): it and the rest of its line stay rock. A
  // main ends early the same way, at something across it (mine-cut.js): its branches from there on are left out too.
  if(['branch','main'].includes(step.kind) && !branch.segmentTask && branch.plan.closed?.includes(step.id)){
    const before=scope(ctx)
    if(!before)return stopped()
    branch.progress[layer]=state.skipMineSegment(progress,{segmentId:step.segmentId,code:'MINE_PLANNED_HAZARD',plan:branch.plan,liveScope:before})
    if(!await save(ctx,branch,before)){branch.progress[layer]=progress;return blocked('MINE_CHECKPOINT','掘らない支線の記録を保存します。','owner_released')}
    ctx.log?.(step.kind==='main'?`プレイヤーモード: 採掘場の本坑 ${step.id} から先は、掘らない建造物や水・溶岩などがあるため、その手前の支線までにします`:`プレイヤーモード: 採掘場の支線 ${step.id} から先は、横に水・溶岩・砂利などがあるため掘らずに次へ進みます`)
    return {...results.partial('MINE_SEGMENT_CLOSED',{progress:{layer,cursor:branch.progress[layer].cursor}}),serverConfirmed:true}
  }
  // A begun section whose close a stalled goal let go again (goal/stall-release.js): skipped as it is.
  if(branch.segmentTask?.abandon && ['branch','main'].includes(step.kind) && typeof state.skipMineSegment==='function'){
    const before=scope(ctx),task=branch.segmentTask
    if(!before)return stopped()
    try{branch.progress[layer]=state.skipMineSegment(progress,{segmentId:step.segmentId,code:'MINE_FINISH_STALLED',attempts:Math.max(3,branch.failures[step.segmentId]??0),plan:branch.plan,liveScope:before})}
    catch{delete task.abandon;return blocked('MINE_SEGMENT_SKIP_DENIED','進まない区間を飛ばせるか確認します。','owner_released')}
    delete branch.segmentTask;delete branch.approachMiss
    if(!await save(ctx,branch,before)){branch.progress[layer]=progress;branch.segmentTask=task;return blocked('MINE_CHECKPOINT','進まない区間を飛ばした記録を保存します。','owner_released')}
    ctx.log?.(`プレイヤーモード: 採掘場の区間 ${step.id} の仕上げが進まないため、この区間はこのままにして次へ進みます`)
    return {...results.partial('MINE_SEGMENT_CLOSED',{progress:{layer,cursor:branch.progress[layer].cursor}}),serverConfirmed:true}
  }
  const planned=stepCells(branch.plan,step),recorded=branch.segmentTask?.retainedTorchSupport
  if(!branch.segmentTask && !branch.pendingAction && !branch.intent && ['main','branch'].includes(step.kind)){
    const before=scope(ctx),plan=branch.plan
    const danger=await require('./mine-sculk').danger(ctx,planned)
    if(!live(ctx,before) || plan!==branch.plan || progress!==branch.progress[layer] || branch.segmentTask)return stopped()
    if(danger){
      const closed=new Set(plan.closed??[])
      const cut=require('./mine-cut').mainCut(plan,steps,step,closed)
      for(const id of cut??[step.id])closed.add(id)
      branch.progress[layer]=state.skipMineSegment(progress,{segmentId:step.segmentId,code:'MINE_PLANNED_HAZARD',plan:{...plan,closed:[...closed]},liveScope:before})
      if(!await save(ctx,branch,before)){branch.progress[layer]=progress;return blocked('MINE_CHECKPOINT','危険区間の記録を保存します。','owner_released')}
      const detail=`採掘場: ${danger}を確認したため、${step.id} から先を掘らずに別の通路を探します。`
      ctx.log?.(detail)
      return results.partial('MINE_SEGMENT_CLOSED',{detail,progress:{layer,cursor:branch.progress[layer].cursor}})
    }
  }
  const retained=retainStorageTorchSupport(ctx,branch.plan,step,planned,recorded)
  if(recorded && !retained)return blocked('MINE_RETAINED_LAYOUT_CHANGED','残した丸石と周囲の通路を再確認します。')
  const cells=retained??planned,feet=ctx.getFeet()
  const place = step.kind === 'storage' ? '収納室' : step.kind === 'branch' ? '支線' : '幹線'
  const y = branch.plan.layers.find(p => p.id === layer)?.y ?? cells.approach.y
  // The first room grows out of the shaft doorway. Other runs return along the received corridor before digging.
  if(Math.hypot(feet.x-cells.approach.x,feet.z-cells.approach.z)>3.6){
    ctx.activity?.(`Y${y}の${place}の第${progress.cursor + 1}区間へ向かっています。`)
    const moved=await walkLayer(ctx,branch,layer,cells.approach)
    if(!received(moved)){
      // The stand this step is dug from is received rock: the corridor that led to it was closed for a hazard and filled
      // (a main's close leaves 「those beyond the cave … skipped by their own failures」, below). This failure came before
      // the digging and was never counted: the walk answered MINE_ROUTE_UNKNOWN on every look and the Bot stood at a
      // corridor's end for half an hour (live 2026-12-01 20:21-20:52 JST, upper cursor 1303, approach (15282, 31.5,
      // 11645) in cobblestone behind the main closed at z 11643). The segment is skipped like a hazard's.
      const y=branch.plan.layers.find(p=>p.id===layer)?.y,cell={x:Math.floor(cells.approach.x),z:Math.floor(cells.approach.z)}
      const body=[at(ctx,{...cell,y}),at(ctx,{...cell,y:y+1})]
      const sealed=moved?.code==='MINE_ROUTE_UNKNOWN' && Number.isInteger(y) && body.every(b=>b?.known===true) && body.some(b=>solid(b))
      // Any other walk to this step that does not arrive is counted; the step is skipped like a sealed one at
      // APPROACH_MISSES in a row (a stalled goal sets the count there at once: goal/stall-release.js). The Bot stood
      // at the shaft foot for 18 minutes on 「target received but not a stand」 (live 2026-12-05 22:17-22:37 JST).
      // A step already begun (its finish: floor, light, seal) is let go the same way: the finish walked to a stand
      // that was filled for 40 minutes (live 2026-12-05 22:17-22:58 JST, segment task at cursor 319).
      const unreached=approachExhausted(ctx,branch,step.id,cells.approach,feet,moved)
      if((sealed && !branch.segmentTask || unreached) && ['branch','main'].includes(step.kind) && typeof state.skipMineSegment==='function'){
        const miss=branch.approachMiss,task=branch.segmentTask
        delete branch.approachMiss;delete branch.segmentTask
        const before=scope(ctx)
        if(!before){branch.approachMiss=miss;if(task)branch.segmentTask=task;return stopped()}
        try{branch.progress[layer]=state.skipMineSegment(progress,{segmentId:step.segmentId,code:unreached?'MINE_APPROACH_UNREACHED':'MINE_APPROACH_SEALED',attempts:3,plan:branch.plan,liveScope:before})}
        catch(error){branch.approachMiss=miss;if(task)branch.segmentTask=task;throw error}
        if(!await save(ctx,branch,before)){branch.progress[layer]=progress;branch.approachMiss=miss;if(task)branch.segmentTask=task;return blocked('MINE_CHECKPOINT','届かない支線の記録を保存します。','owner_released')}
        ctx.log?.(unreached?`プレイヤーモード: 採掘場の区間 ${step.id} へ ${APPROACH_MISSES} 回続けて歩けなかったため、掘らずに次へ進みます（${moved.code}）`:`プレイヤーモード: 採掘場の区間 ${step.id} は、そこへ続く坑道が埋め戻されていて届かないため、掘らずに次へ進みます`)
        return {...results.partial('MINE_SEGMENT_CLOSED',{progress:{layer,cursor:branch.progress[layer].cursor}}),serverConfirmed:true}
      }
      return moved
    }
  }
  if(branch.approachMiss)delete branch.approachMiss
  const before=scope(ctx)
  const closingHazard=branch.segmentTask?.closingHazard===true,hazardCode=branch.segmentTask?.hazardCode
  const startedAt=branch.segmentTask?.stepId===step.id && Number.isFinite(branch.segmentTask.startedAt)?branch.segmentTask.startedAt:(ctx.now??Date.now)()
  branch.segmentTask={layer,stepId:step.id,cursor:progress.cursor,lobbyOnly,startedAt,...(retained?{retainedTorchSupport:retained.retainedTorchSupport}:{}),...(closingHazard?{closingHazard:true,hazardCode}:{})}
  if(!await save(ctx,branch,before))return blocked('MINE_CHECKPOINT','施工する区間を保存します。','owner_released')
  async function closeHazardBranch(code,attempts){
    const far=p=>Math.hypot(p.x+0.5-cells.approach.x,p.z+0.5-cells.approach.z)
    // Out of the section before it is closed: the close stood in the section and filled the cell between itself and
    // the corridor, and the Bot was walled in a one-cell hole (live 2026-12-06 07:01-07:23 JST, (15334,16,11504) filled
    // from (15334,15.5,11505)). A Bot that cannot walk out fills nothing.
    const at0=ctx.getFeet(),inside=at0 && cells.clear.some(p=>p.x===Math.floor(at0.x) && p.z===Math.floor(at0.z) && Math.abs(p.y-Math.floor(at0.y+0.5))<=1)
    if(inside){
      const out=await walkLayer(ctx,branch,layer,cells.approach)
      if(!received(out))return out
      const now=ctx.getFeet()
      if(!now || cells.clear.some(p=>p.x===Math.floor(now.x) && p.z===Math.floor(now.z)))return blocked('MINE_CLOSE_FROM_INSIDE','区間の外へ出てから埋め戻します。','position_changed')
    }
    const opened=cells.clear.filter(p=>air(at(ctx,p))).sort((a,b)=>far(b)-far(a) || a.y-b.y)
    // A far cell that no stand reaches (it opens into the cave beyond) is left; the branch is then shut at its mouth,
    // the opened cell nearest the corridor (live 2026-11-26 07:16-07:42 JST: upper:branch-56-right:33 refilling
    // from the far end returned MINE_FINISH_STAND_UNAVAILABLE for 26 minutes).
    let unreached=null
    for(const p of opened){
      const sealed=await fillCell(ctx,branch,p,'hazard_close')
      if(received(sealed))continue
      if(sealed?.code==='MINE_FINISH_STAND_UNAVAILABLE'){unreached??=p;continue}
      return sealed
    }
    const mouth=[...cells.clear].sort((a,b)=>far(a)-far(b) || a.y-b.y)[0]
    const shut=cells.clear.every(p=>!air(at(ctx,p))) || unreached && mouth && cells.clear.filter(p=>far(p)<=far(mouth)+0.01).every(p=>!air(at(ctx,p)))
    if(!shut)return blocked(unreached?'MINE_FINISH_STAND_UNAVAILABLE':'MINE_HAZARD_SEAL_UNCONFIRMED','ハザード支線の埋戻しを確認します。','position_changed')
    branch.progress[layer]=state.skipMineSegment(progress,{segmentId:step.segmentId,code,attempts,plan:branch.plan,liveScope:before})
    delete branch.segmentTask
    delete branch.failures[step.segmentId]
    if(!await save(ctx,branch,before)){branch.progress[layer]=progress;return blocked('MINE_CHECKPOINT','ハザード封鎖後の支線記録を保存します。','owner_released')}
    ctx.log?.(`プレイヤーモード: 採掘場の支線 ${step.id} の奥に掘れない地形（${code}）があるため、掘った空間を埋め戻して次の支線へ進みます`)
    return {...results.partial('MINE_SEGMENT_CLOSED',{progress:{layer,cursor:branch.progress[layer].cursor}}),serverConfirmed:true}
  }
  if(closingHazard && ['branch','main'].includes(step.kind) && typeof state.skipMineSegment==='function'){
    return closeHazardBranch(hazardCode??'MINE_HAZARD',Math.max(3,branch.failures[step.segmentId]??4))
  }
  ctx.activity?.(`Y${y}の${place}で通路と床を整えています（第${progress.cursor + 1}区間）。`)
  const out=await excavateSegment(ctx,branch,step,cells)
  if(!live(ctx,before))return stopped()
  if(!received(out)){
    if(out.status==='failed' || out.status==='blocked' && /HAZARD|UNSAFE|REFUSED|BLOCKED|FINISH_STAND_UNAVAILABLE/.test(out.code??'')){
      const id=step.segmentId,attempts=branch.failures[id]=(branch.failures[id]??0)+1
      ctx.goal?.fail?.({stage:'mine',target:id,code:out.code})
      if (attempts >= 4) {
        const sig = `${step.id}:${out.code}:${out.detail ?? ''}`
        if (ctx.shared && ctx.shared.mineSegmentFailSaid !== sig) {
          ctx.shared.mineSegmentFailSaid = sig
          ctx.log?.(`採掘場: 区間 ${step.id} の施工に失敗が続いています（${attempts}回目・code=${out.code}${out.detail ? `・理由=${String(out.detail).slice(0, 80)}` : ''}）`)
        }
      }
      // Skipping an unopened branch changes only the future plan. Once any
      // cell has opened, keep its finishing task; a failure budget cannot
      // erase the debt for a lit, floored and sealed excavation.
      if(attempts>=3 && step.kind==='branch' && cells.clear.every(p=>solid(at(ctx,p))) && typeof state.skipMineSegment==='function'){
        branch.progress[layer]=state.skipMineSegment(progress,{segmentId:id,code:out.code,attempts,plan:branch.plan,liveScope:before})
        delete branch.segmentTask
        await save(ctx,branch,before)
      } else if(['branch','main'].includes(step.kind) && typeof state.skipMineSegment==='function' && (attempts>=(out.code==='MINE_FINISH_STAND_UNAVAILABLE'?2:4) && (['MINE_HAZARD','MINE_PROTECTED_OR_UNSAFE','MINE_CAVE_BOUNDARY_UNSAFE','MINE_FINISH_STAND_UNAVAILABLE','MINE_WALK_REFUSED','MINE_TOOL_UNAVAILABLE'].includes(out.code) || hazardRefusal(out)) ||
        // Any refusal of the same opened branch, after a dozen looks a minute apart: a face no stand saw was retried for
        // good (live 2026-11-29 09:54-10:05 JST, upper:branch-98-right:60, 13 failures, the hand's slab read as the cause).
        attempts>=STUCK_SEGMENT_TRIES && /REFUSED|UNAVAILABLE|UNSAFE|HAZARD/.test(out.code??''))){
        // The main corridor too, after four: a cave with gravel hanging over it ended the lower main at Y-45 (live 2026-11-29
      // 06:20-06:40 JST, lower:main:81, 「MINE_WALK_REFUSED: No safe route found」). Its segment is the whole rest of the
      // main, so the branches already reachable come next; those beyond the cave are skipped by their own failures.
      // An opening no stand reaches is closed after two finishes, not four: the finish alternated with the supplies and four took half an hour (live 2026-11-29 02:45-03:16 JST, upper:branch-95-left:60).
      // A partially opened branch hit water/lava/overhead gravel, an unminable structure block,
        // or an unsafe cave boundary (live 2026-11-25/26: 2,370 loops on branch-35-left:15 and
        // 2,103 loops on branch-38-right:18). Persist closingHazard so retries finish refilling
        // opened cells without trying to re-dig placed cobblestone, then skip.
        branch.segmentTask={...branch.segmentTask,closingHazard:true,hazardCode:out.code}
        if(!await save(ctx,branch,before))return blocked('MINE_CHECKPOINT','ハザード支線の埋戻し状態を保存します。','owner_released')
        // At least three for the plan's skip rule (mine-state.js): the stand-unavailable close comes after two.
        return closeHazardBranch(out.code,Math.max(3,attempts))
      }
      // The bounded failure decision changed: the next look can choose a
      // different branch or finish its closure without a new terrain packet.
      if(attempts<=4 || !branch.segmentTask)return {...out,retry:{kind:'now'}}
    }
    return out
  }
  const task=branch.segmentTask,failure=branch.failures[step.segmentId]
  branch.progress[layer]=state.advanceMineState(progress,{...out,planId:branch.plan.id,stepId:step.id,cursor:progress.cursor,liveScope:before},{step,liveScope:before,plan:branch.plan})
  delete branch.segmentTask
  delete branch.failures[step.segmentId]
  if(!await save(ctx,branch,before)){
    branch.progress[layer]=progress
    branch.segmentTask=task
    if(failure!==undefined)branch.failures[step.segmentId]=failure
    return blocked('MINE_CHECKPOINT','坑道の確認済み区間を保存します。','owner_released')
  }
  noteMineProgress(ctx)
  if(!lobbyOnly && !finishOnly && count(ctx,branch.request.resource)<branch.request.targetHeld){const vein=await workVein(ctx,branch,cells);if(!received(vein) && vein.status!=='partial')return vein}
  return {...results.partial('MINE_SEGMENT_ADVANCED',{progress:{layer,cursor:branch.progress[layer].cursor}}),serverConfirmed:true}
}

async function requestMine(ctx,{resource,targetHeld=1,requester=null}={}){
  resource=bare(resource)
  if(!MINERALS.has(resource) || !Number.isSafeInteger(targetHeld) || targetHeld<1)return outcome(blocked('MINE_REQUEST_INVALID','採掘する資源と必要数を確認します。','supplies_changed'))
  if(!ctx.minePorts)return outcome(blocked('MINE_PORTS_UNAVAILABLE','採掘場の操作窓口を待ちます。','owner_released'))
  if(!live(ctx))return outcome(inventory(ctx)?stopped():blocked('MINE_INVENTORY_UNKNOWN','持ち物の受信を待ちます。','inventory_update'))
  let branch=mineOf(ctx)
  if(!branch && count(ctx,resource)>=targetHeld)return {done:true,reason:`${resource} ${count(ctx,resource)}個を持ち物で確認しました。`,result:results.completed('MINE_ALREADY_HELD')}
  // A mine in hand far from the home (or lacking an unfinished layer for this resource) is put by when a better archived one can be taken up again (mine-revive.js).
  if(branch && (STACKED.includes(resource) || DEEP_RESOURCES.includes(resource))){
    const home=ctx.shared?.playerHouse?.origin,near=home?nearerSite(ctx.memory.early?.mine?.sites,state.mineWorldScope(raw(ctx)),home,branch.plan,resource,branch,scope(ctx)):null
    if(near && resource==='raw_iron' && branch.request?.resource===resource &&
        require('./mine-commissioning').refitMetals(ctx,branch.request) && !ctx.mineSupplyWork &&
        !branch.retiring && !branch.intent && !branch.segmentTask && !branch.pendingAction && !branch.vein &&
        targetHeld-count(ctx,resource)>=require('./mine-iron-band').BAND_NEED &&
        inside(ctx,branch) && !require('./mine-night').night(ctx)){
      return outcome(await leaveMine(ctx,branch),'鉄の調達に使える別の縦坑を調べるため、今の坑道を戻ります。')
    }
    if(near && await parkMine(ctx,branch)){
      ctx.log?.(`プレイヤーモード: 別の採掘場を再利用するため、いまの採掘場（入口 ${Math.floor(branch.plan.shaft.approach.x)}, ${Math.floor(branch.plan.shaft.approach.z)}）は進み具合を残して休ませます`)
      branch=null
    }
  }
  if(!branch){const planned=await nextMine(ctx,resource,targetHeld);if(!planned.branch)return outcome(planned.result);branch=planned.branch}
  if(!state.sameWorld(branch.plan?.scope,state.mineWorldScope(raw(ctx))))return outcome(blocked('MINE_WORLD_CHANGED','現在のワールドの採掘場を確認します。','owner_released'))
  // Not down into the mine without a weapon: both deaths of 2026-11-26 (04:34 and 05:57 JST) came underground,
  // unarmed after the first, among zombies, skeletons, spiders and a creeper from the caves beside the branches.
  // The expedition makes the stone sword first (carry-weapon.js); outside the mine the request waits for it.
  if(!inside(ctx,branch) && !branch.vein && require('../player-flee').unarmed(inventory(ctx)) && ctx.shared?.mineArmedEntry===true)return outcome(blocked('MINE_UNARMED','武器がないため、石の剣を用意してから採掘場へ入ります。','supplies_changed'))
  if(branch.activeScope!==scope(ctx)){
    try{for(const layer of branch.plan.layers)branch.progress[layer.id]=state.resumeMineState(branch.progress[layer.id],{plan:branch.plan,scope:state.mineWorldScope(raw(ctx))})}
    catch{return outcome(blocked('MINE_SAVED_PROGRESS_INVALID','保存した坑道の施工順と現在の地形を確認します。','owner_released'))}
    branch.activeScope=scope(ctx)
    if(!await save(ctx,branch))return outcome(blocked('MINE_CHECKPOINT','再開する採掘場の記録を保存します。','owner_released'))
  }
  // If a real-scale (>=48) site was planned before the 128x128 rule and only its
  // vertical shaft has been started (no lobby, chests or corridors yet), expand
  // it in-place to 128x128 while preserving the exact same shaft and entrance.
  if(!branch.retiring && !branch.segmentTask && !branch.vein && !branch.pendingAction &&
      branch.plan.site.width>=48 && branch.plan.site.length>=48 &&
      (branch.plan.site.width<MAX_SIDE || branch.plan.site.length<MAX_SIDE) &&
      Object.keys(branch.storage?.pairs??{}).length===0 &&
      branch.plan.layers.every(l=>!branch.lobbyReady?.[l.id] && (branch.progress?.[l.id]?.confirmedSteps??0)===0 && (branch.progress?.[l.id]?.cursor??0)===0)){
    const upgraded=upgradeMineGeometry(branch.plan,{width:MAX_SIDE,length:MAX_SIDE})
    if(upgraded){
      branch.plan=upgraded
      branch.progress=Object.fromEntries(upgraded.layers.map(l=>[l.id,state.createMineState(upgraded,{layer:l.id})]))
      branch.activeScope=scope(ctx)
      const pairs=upgraded.storage.find(s=>s.layer==='upper')?.pairs?.length??0
      if(!await save(ctx,branch))return outcome(blocked('MINE_CHECKPOINT','128×128へ拡張した採掘場の記録を保存します。','owner_released'))
      ctx.log?.(`プレイヤーモード: 縦坑のみ施工中の採掘場計画を ${MAX_SIDE}×${MAX_SIDE}（ラージチェスト ${pairs} 組）へ拡張して続行します`)
    }
  }
  if(branch.retiring)return outcome(await retireMine(ctx,branch),'確認済みの収納と坑道を残し、次の採掘場へ移ります。')
  if((branch.capacityDestination || branch.homeCapacityPending===true) && occupied(inventory(ctx))>30){
    const stored=await minePackRoom(ctx,{returningToMine:true})
    if(stored)return stored
  }
  if(branch.vein && branch.request?.resource!==resource){branch.vein.closing=true;return outcome(await restoreVein(ctx,branch),'先の鉱脈を埋め戻してから資源を切り替えます。')}
  // Iron by the dozen from a level above its band: a level in the band is added to the same shaft first.
  {const band=await addIronBand(ctx,branch,{resource,targetHeld});if(band)return outcome(band)}
  let layer=branch.vein?.cut ? branch.vein.layer : layerOf(branch,resource)
  branch.request={resource,targetHeld,requester:requester??ctx.memory.stage,layer}
  if(branch.segmentTask){
    const task=branch.segmentTask,current=mineSteps(branch.plan,{layer:task.layer})[branch.progress[task.layer]?.cursor]
    if(current?.id!==task.stepId || task.cursor!==branch.progress[task.layer]?.cursor)return outcome(blocked('MINE_ACTIVE_STEP_MISMATCH','保存した未完区間を現在の施工順と照合します。','owner_released'))
    // A section begun SEGMENT_MAX_MS ago and not finished is let go the same way, by its own clock: the release of a
    // stalled goal did not reach the record the next step was handed, and the close of the section waited on a fill of
    // the cell the Bot's own head was in (live 2026-12-06 06:13-07:11 JST, upper:branch-26-left:3).
    const clock=(ctx.now??Date.now)()
    if(!Number.isFinite(task.startedAt)){task.startedAt=clock;await save(ctx,branch)}
    if(!task.abandon && clock-task.startedAt>=SEGMENT_MAX_MS && ['branch','main'].includes(current?.kind)){
      task.abandon=true
      ctx.log?.(`採掘場: 区間 ${task.stepId} を始めてから ${Math.round((clock-task.startedAt)/60000)} 分仕上がらないため、手放します`)
    }
    // Let go by a stalled goal twice: skipped before any supply or walk that may be what stands (stepLayer).
    if(task.abandon)return outcome(await stepLayer(ctx,branch,task.layer,{lobbyOnly:task.lobbyOnly,finishOnly:true}),'進まない区間を飛ばして次へ進みます。')
    let prepared=await prepare(ctx,branch,task.layer,{blockName:remainingPickBlock(ctx,branch,current)})
    // The face needs a pick that is itself being gathered from this mine (mine-tools.js MINE_TOOL_UNAVAILABLE): the
    // section is closed as a hazard rather than waiting on a pick that this wait keeps from being made (live
    // 2026-11-29 10:48-10:53 JST, gold ore in upper:branch-104-right on the way to the first iron pickaxe).
    if(prepared?.code==='MINE_TOOL_UNAVAILABLE' && ['branch','main'].includes(current?.kind) && !task.closingHazard){
      branch.segmentTask={...task,closingHazard:true,hazardCode:'MINE_TOOL_UNAVAILABLE'}
      if(!await save(ctx,branch))return outcome(blocked('MINE_CHECKPOINT','ハザード支線の埋戻し状態を保存します。','owner_released'))
      prepared={...results.completed('MINE_TOOL_HAZARD_CLOSE'),serverConfirmed:true}
    } else if(prepared?.code==='MINE_TOOL_UNAVAILABLE' && task.closingHazard) prepared={...results.completed('MINE_TOOL_HAZARD_CLOSE'),serverConfirmed:true}
    if(!received(prepared) && live(ctx) && ctx.shared){
      // Which supply holds the finish: the message alone said only 「補給します」 for half an hour (live 2026-11-29 02:45-03:15 JST).
      const sig=`${prepared?.code??'?'}:${String(prepared?.detail??prepared?.result?.detail??'').slice(0,60)}`
      if(ctx.shared.mineFinishSupplySaid!==sig){ctx.shared.mineFinishSupplySaid=sig;ctx.log?.(`採掘場: 仕上げ前の補給が未完了です（code=${prepared?.code??'?'}${prepared?.detail?`・${String(prepared.detail).slice(0,80)}`:''}）`)}
    }
    if(!received(prepared) || !live(ctx))return outcome(live(ctx)?prepared:stopped(),'掘り始めた区間を仕上げる床材・照明・道具を補給します。')
    // The shaft first, as the ordinary request does: a rung lost at Y65 (air between two ladders) failed every descent
    // with LADDER_CONTINUITY_UNCONFIRMED at the entrance for 35 minutes, because this path went straight to the ladder
    // move and never to the shaft work that re-places a missing rung (live 2026-11-29 12:52-13:27 JST).
    const shaftReady=await ensureShaft(ctx,branch,task.layer)
    if(!received(shaftReady))return outcome(shaftReady,'縦坑のはしごを確認・補修します。')
    const entered=await entry(ctx,branch)
    if(!received(entered))return outcome(entered)
    const reached=await reachLayer(ctx,branch,task.layer)
    if(!received(reached))return outcome(reached)
    return outcome(await stepLayer(ctx,branch,task.layer,{lobbyOnly:task.lobbyOnly,finishOnly:true}),'掘り始めた区間の床・照明・封鎖を確認してから次へ進みます。')
  }
  if(branch.vein){
    const out=await workVein(ctx,branch)
    // A step that advanced (one ore taken, `partial`) is not a stop: said as one, 「鉱脈の処理が止まっています（code=MINE_VEIN_ADVANCED…）」
    // stood on the dashboard while the vein went on (user 2026-11-30 22:30 JST: 「これなに？」).
    if(!received(out) && out?.status!=='partial' && out?.code && ctx.shared){
      const sig=`vein:${out.code}:${out.detail??''}`
      if(ctx.shared.mineVeinFailSaid!==sig){
        ctx.shared.mineVeinFailSaid=sig
        const target=branch.vein?.opened?.[0]
        const block=target?at(ctx,target):null
        ctx.log?.(`採掘場: 鉱脈の処理が止まっています（code=${out.code}${out.detail?`・理由=${String(out.detail).slice(0,80)}`:''}${target?`・対象=${target.x},${target.y},${target.z}(${block?.known?block.name:'unknown'})`:''}）`)
      }
    }
    return outcome(out,'鉱脈の回収と埋戻しを進めます。')
  }
  if(count(ctx,resource)>=targetHeld){
    return deliverRequest(ctx,branch,`${resource} ${count(ctx,resource)}個を受信し、採掘場から戻りました。`)
  }
  if(branch.resumedIron && resource==='raw_iron'){
    const face=await require('./mine-seam-finish').inspectResumedIron(ctx,branch)
    if(face)return outcome(face,'再開した坑道で鉄鉱石を確認しています。')
  }
  // The way in refused twice (its floor gone with air under it): the mine is retired, and kept off for the shut's time
  // (mine-revive.js nearest), so another one is taken. 「採掘場の入口の床と頭上を再確認します」 held the Bot at a reused
  // mine's entrance for the raw iron of a helmet (live 2026-12-11 18:33 JST, (15358, 11501)).
  const shut=out=>!received(out) && out?.code==='MINE_ENTRY_UNREACHABLE' && !branch.segmentTask && !branch.vein && !branch.pendingAction && noteEntry(branch,out,(ctx.now??Date.now)()) && live(ctx)
  // The stock visit goes in by the same way. Its refusals were not counted, and the Bot stood at a crater over the shaft,
  // the top rungs and landing gone, looking at the stored ore with no end (live 2027-01-01 11:53-12:02 JST, (-2, 104, -10)).
  // Direct orders (including home reserve iron) also need the ore banked
  // in deeper rooms. The index only selects a door: actually open it and
  // check the inventory before retiring a layer or digging another one.
  if(!laddersPending(branch,count(ctx,'ladder')) && !branch.pendingAction){
    const stored=require('./mine-fetch').storedLayer(ctx,branch,resource,id=>accessibleStock(ctx,branch,id))
    if(stored){
      const y=branch.plan.layers.find(l=>l.id===stored.layer)?.y
      ctx.activity?.(`Y${y}のチェストで${resource}の在庫を確認します。`)
      const entered=await enterRepairing(ctx,branch,stored.layer)
      if(shut(entered))return outcome(await retireMine(ctx,branch,'MINE_ENTRY_UNREACHABLE'),'採掘場へ入れないため、別の採掘場へ移ります。')
      if(!received(entered)){noteStockRoute(ctx,branch,stored.layer,entered);return outcome(entered)}
      const stocked=await checkStock(ctx,branch,stored.layer)
      if(shut(stocked))return outcome(await retireMine(ctx,branch,'MINE_ENTRY_UNREACHABLE'),'採掘場へ入れないため、別の採掘場へ移ります。')
      if(!received(stocked)){noteStockRoute(ctx,branch,stored.layer,stocked);return outcome(stocked)}
      if(count(ctx,resource)>=targetHeld)return deliverRequest(ctx,branch,`保管済みの${resource}を持ち物で確認し、採掘場から戻りました。`)
      return outcome(results.partial('MINE_OTHER_STOCK_CHECKED'),`Y${y}の在庫を確認しました（${resource} ${count(ctx,resource)}/${targetHeld}）。`)
    }
  }
  if(!branch.plan.layers.some(p=>p.id===layer)){
    const planned=await ensureMineLayer(ctx,branch,{resource,targetHeld})
    if(!received(planned) || mineOf(ctx)!==branch || !branch.progress[layer])return outcome(planned,planned?.detail??'受信した地形から次の採掘層を計画します。')
  }
  // A checked, exhausted layer needs only its exit. An interrupted climb
  // must not take the Bot back to the chest on its next tick.
  const reordered=await require('./mine-expedite').saveOreOrder(ctx,branch,layer,resource)
  if(reordered)return outcome(reordered)
  let progress=branch.progress[layer],steps=mineSteps(branch.plan,{layer})
  let observedVein=observedVeinStep(ctx,branch,steps,progress,{allOres:progress.cursor<steps.length})
  if(!observedVein && (resource==='diamond' || resource==='raw_iron') && !require('./mine-veins').veinBrake(ctx).resting()){
    observedVein=require('./mine-sample-cut').survey(ctx,branch,layer)
    if(observedVein && observedVein.layer!==layer){
      branch.request.layer=layer=observedVein.layer
      progress=branch.progress[layer]
      steps=mineSteps(branch.plan,{layer})
    }
  }
  if(!observedVein && resource==='diamond' && stockIsChecked(ctx,branch,layer)){
    const added=await require('./mine-between').addBetween(ctx,branch,steps,progress)
    if(added)return outcome(added)
  }
  if(!observedVein && progress.cursor===steps.length && stockIsChecked(ctx,branch,layer))return stackOrRetire(ctx,branch,layer,resource,targetHeld)
  // The stored ore is read once per stock key (mine-stock.js). With it read, nothing here needs the mine: the
  // supplies come first, from wherever the Bot stands, and the entry follows them. Entering here on every tick
  // walked the Bot back to the entrance from the tree its supply trip had just reached.
  // Real Realm 2026-11-23 21:46-22:00 JST, mine anchor (9853,10114), upper lobby ready, torch refill 31/32 →
  // 「採掘場の資材を準備しています（log 0/1）」: seven trips 「受信済みの原木へ向かいます」 to trees 21-28 m from the
  // entrance each ended 「探していたものが見つかったため、長距離移動を取り消します」, the next tick answered
  // 「採掘場の確認を続けます（MINE_POSITION_UNCONFIRMED）」 (this entry), and the search began again at the entrance,
  // where no log is within its 12 cells. No log was taken in 14 minutes.
  // A shaft that needs ladders to be whole again (a rung lost) is not read through: the supplies below make the ladders
  // and the shaft work places them (live 2026-11-29 14:04-14:07 JST, 「保管した鉱石を…確認します」 at the top, no ladder).
  const needsLadders=out=>out?.code==='MINE_LADDER_SUPPLY'
  const wood=await ctx.minePorts.refitKit?.(branch)
  if(wood)return outcome(wood,'地下でツルハシと松明を作るための木材を揃えます。')
  // The ore asked for may lie in another layer's finished room: two diamonds banked in the upper room while the lower
  // request read only the lower one and dug on for them (live 2026-12-06 09:37-09:54 JST, (15358,16,11503) diamond ×2).
  // Only a room above, passed on the way down the shaft; once for each request and confirmed deposit (mine-stock.js).
  const shaftWaits=laddersPending(branch,count(ctx,'ladder'))
  for(const other of roomsAbove(ctx,branch,layer)){
    if(shaftWaits)break
    const entered=await enterRepairing(ctx,branch,other)
    if(needsLadders(entered))break
    if(shut(entered))return outcome(await retireMine(ctx,branch,'MINE_ENTRY_UNREACHABLE'),'採掘場へ入れないため、別の採掘場へ移ります。')
    if(!received(entered)){noteStockRoute(ctx,branch,other,entered);return outcome(entered)}
    const stocked=await checkStock(ctx,branch,other)
    if(needsLadders(stocked))break
    if(shut(stocked))return outcome(await retireMine(ctx,branch,'MINE_ENTRY_UNREACHABLE'),'採掘場へ入れないため、別の採掘場へ移ります。')
    if(!received(stocked)){noteStockRoute(ctx,branch,other,stocked);return outcome(stocked,'保管した鉱石をラージチェストから確認して取り出します。')}
    if(count(ctx,resource)>=targetHeld)return deliverRequest(ctx,branch,`保管済みの${resource}を持ち物で確認し、採掘場から戻りました。`)
  }
  stock: if(!shaftWaits && branch.lobbyReady?.[layer] && !stockIsChecked(ctx,branch,layer)){
    const entered=await enterRepairing(ctx,branch,layer)
    if(needsLadders(entered))break stock
    if(shut(entered))return outcome(await retireMine(ctx,branch,'MINE_ENTRY_UNREACHABLE'),'採掘場へ入れないため、別の採掘場へ移ります。')
    if(!received(entered))return outcome(entered)
    const stocked=await checkStock(ctx,branch,layer)
    if(needsLadders(stocked))break stock
    if(shut(stocked))return outcome(await retireMine(ctx,branch,'MINE_ENTRY_UNREACHABLE'),'採掘場へ入れないため、別の採掘場へ移ります。')
    if(!received(stocked))return outcome(stocked,'保管した鉱石をラージチェストから確認して取り出します。')
    if(count(ctx,resource)>=targetHeld)return deliverRequest(ctx,branch,`保管済みの${resource}を持ち物で確認し、採掘場から戻りました。`)
  }
  // A non-diamond lower request first commissions the upper shaft and its storage.
  // Diamond requests go directly to the lower layer (Y=-55) and build its storage room there (user spec 2026-11-27).
  const commission=commissioningPlan(branch.plan,layer,{branch})
  const current=commission.rooms.find(room=>room.layer!==layer && !branch.lobbyReady?.[room.layer])?.layer??layer
  const shaftOnly=!branch.shaft?.landings?.[current]
  const nextStep=!shaftOnly && current===layer ? steps[progress.cursor] : null
  const prepared=await prepare(ctx,branch,current,{shaftOnly,blockName:nextStep?remainingPickBlock(ctx,branch,nextStep):null})
  if (!live(ctx)) return outcome(stopped())
  if (shut(prepared)) return outcome(await retireMine(ctx,branch,'MINE_ENTRY_UNREACHABLE'),'採掘場へ入れないため、別の採掘場へ移ります。')
  if (!received(prepared)) {
    const detail = prepared?.detail || prepared?.code
    return outcome(prepared, detail ? `採掘場の資材を準備しています（${detail}）。` : '採掘場のはしご・照明・床材・収納箱を準備します。')
  }
  // Only a stall at this work (the walk to the entrance, the entrance, the shaft) is the entrance's (mine-progress.js).
  noteShaftStage(ctx,branch)
  ctx.activity?.(`採掘場の入口とはしごを確認しています（目標Y${branch.plan.layers.find(p => p.id === current)?.y}）。`)
  const entered=await enterRepairing(ctx,branch,current)
  noteShaftStage(ctx,branch)
  if(shut(entered))return outcome(await retireMine(ctx,branch,'MINE_ENTRY_UNREACHABLE'),'採掘場へ入れないため、別の採掘場へ移ります。')
  if(!received(entered))return outcome(entered)
  const shaft=await ensureShaft(ctx,branch,current)
  noteShaftStage(ctx,branch)
  if(received(shaft) || branch.shaft?.entry){
    if(branch.shaft){delete branch.shaft.entryFailures;delete branch.shaft.entryStalled}
  }
  if(['MINE_SHAFT_ENTRY_BACKING_BLOCKED','MINE_SHAFT_LANDING_UNSUPPORTED'].includes(shaft.code)){
    return outcome(await retireMine(ctx,branch,shaft.code),shaft.detail)
  }
  if(['MINE_ENTRANCE_DIG_REFUSED','MINE_ENTRANCE_DIG_ROUNDS'].includes(shaft.code)){
    const topY=branch.plan.shaft.topY
    const unstarted=!branch.shaft?.entry && (branch.shaft?.depth??topY)===topY && !Object.keys(branch.shaft?.landings??{}).length
    if(unstarted){
      branch.shaft??={depth:topY,landings:{}}
      branch.shaft.entryFailures=(branch.shaft.entryFailures??0)+1
      ctx.goal?.fail?.({stage:'mine',target:'shaft:entry',code:shaft.code})
      if(branch.shaft.entryFailures>=ENTRANCE_REFUSE_LIMIT){
        return outcome(await retireMine(ctx,branch,shaft.code),shaft.detail)
      }
    }
  }
  if(!received(shaft)){await save(ctx,branch);const detail=shaft?.detail||shaft?.code;return outcome(shaft,`採掘場の${current==='upper'?'上層':'下層'}へ、足場とはしごを確認しながら縦坑を施工します${detail?`（${detail}）`:''}。`)}
  if(shaftOnly)return outcome({...results.partial('MINE_LANDING_READY'),serverConfirmed:true},'縦坑と踊り場を確認し、収納室に必要な資材を整えます。')
  const reached=await reachLayer(ctx,branch,current)
  if(!received(reached))return outcome(reached)
  const lobby=await stepLayer(ctx,branch,current,{lobbyOnly:true})
  if(!received(lobby))return outcome(lobby,'採掘層の収納室と照明を整えます。')
  const storagePlan=commissioningPlan(branch.plan,current,{branch})
  if(branch.lobbyReady?.[current]!==scope(ctx) || storagePlan.pairIds.some(id=>!branch.storage?.pairs?.[id])){
    // Commission the initial cargo pairs only. Additional pairs follow actual storage demand.
    ctx.activity?.('採掘場でラージチェストの設置と54枠の受信を確認しています。')
    const storage=await ctx.minePorts.storage.ensure(branch.plan,current,{commission:storagePlan})
    if(!received(storage) || !live(ctx))return outcome(live(ctx)?storage:stopped(),'採掘層のラージチェストの結合と54枠を確認します。')
    branch.lobbyReady??={};branch.lobbyReady[current]=scope(ctx)
    if(!await save(ctx,branch))return outcome(blocked('MINE_CHECKPOINT','収納室の確認結果を保存します。','owner_released'))
  }
  if(current!==layer)return outcome({...results.partial('MINE_UPPER_STORAGE_READY'),serverConfirmed:true},'上層の収納室を確認し、下層に必要な資材を整えます。')
  const stocked=await checkStock(ctx,branch,layer)
  if(!received(stocked))return outcome(stocked,'保管した鉱石をラージチェストから確認して取り出します。')
  if(count(ctx,resource)>=targetHeld)return outcome({...results.partial('MINE_STOCK_READY'),serverConfirmed:true},'保管済みの鉱石を受信しました。確認済みの帰路で地上へ戻ります。')
  // The bag is filled while digging and emptied in one trip (mine-storage.js `drain`), not topped up to six free slots.
  const held=occupied(inventory(ctx))??36
  // A full bag whose every stack is kept for work frees nothing at the chest: the dig goes on with it, and the chest is
  // not tried again for RETAINED_REST_MS. Answered MINE_CAPACITY_RETAINED, this step waited at the upper room's chest for
  // six minutes right after 「…箱へ入れる物がありません。収納をやめて作業を続けます」 (live 2026-12-05 13:16-13:22 JST, 33/36, coal 0/1).
  const retainedRest=(ctx.shared?.mineCapacityRetainedUntil??0)>(ctx.now??Date.now)()
  if(held>=DEPOSIT_AT && !retainedRest){
    const out=await depositMine(ctx,branch,layer,mergeKeep(constructionKeep(ctx,branch,layer),{[resource]:targetHeld}),{freeSlots:6,drain:true})
    if(out?.code==='MINE_CAPACITY_RETAINED' && live(ctx)){
      if(ctx.shared)ctx.shared.mineCapacityRetainedUntil=(ctx.now??Date.now)()+RETAINED_REST_MS
      ctx.log?.(`採掘場: 持ち物 ${occupied(inventory(ctx))}/36 枠はすべて作業用に残す物で、箱へ入れる物がありません。収納をやめて作業を続けます（${RETAINED_REST_MS/60000} 分は収納に戻りません）`)
    } else if(!received(out))return outcome(out,'必要な携行品を残し、採掘用の空き枠をラージチェストへの収納で確保します。')
    // A confirmed deposit invalidates this room's read. Do the new read
    // while still at the boxes, before walking back to the distant face.
    if(!stockIsChecked(ctx,branch,layer)){
      const refreshed=await checkStock(ctx,branch,layer)
      if(!received(refreshed))return outcome(refreshed,'収納を終えたラージチェストの鉱石を確認しています。')
      if(count(ctx,resource)>=targetHeld)return deliverRequest(ctx,branch,`保管済みの${resource}を持ち物で確認し、採掘場から戻りました。`)
    }
  }
  if(observedVein){
    const before=scope(ctx)
    const danger=await require('./mine-sculk').veinRisk(ctx,observedVein)
    if(!live(ctx,before) || mineOf(ctx)!==branch)return outcome(stopped())
    if(danger)return outcome(blocked('MINE_VEIN_UNSAFE',danger,'now'))
    const height=branch.plan.layers.find(l=>l.id===layer)?.y
    ctx.activity?.(observedVein.cells.cut ? `Y${height}の完成済みの支線から短い横穴で${resource==='raw_iron'?'鉄':'ダイヤ'}鉱石へ向かいます。` : `Y${height}の坑道から見つけた鉱脈へ向かっています。`)
    const reached=await walkLayer(ctx,branch,layer,observedVein.stand)
    if(received(reached))return outcome(await workVein(ctx,branch,observedVein.cells),'完成済みの坑道から確認できる鉱脈を回収します。')
    if(live(ctx) && /^MINE_ROUTE_(?:UNKNOWN|BLOCKED)$/.test(reached.code??''))cellRest(ctx.shared,raw(ctx).dimension,{now:ctx.now,getBlock:ctx.getBlock}).miss(observedVein.ore,0,0)
    return outcome(reached)
  }
  if(progress.cursor>=steps.length)return stackOrRetire(ctx,branch,layer,resource,targetHeld)
  const out=await stepLayer(ctx,branch,layer)
  const ore=resource==='raw_gold'?'金':resource==='redstone'?'レッドストーン':resource==='diamond'?'ダイヤ':'鉄・石炭'
  return outcome(out,`Y${branch.plan.layers.find(l=>l.id===layer)?.y}の${ore}坑道を施工しています（${resource} ${count(ctx,resource)}/${targetHeld}）。`)
}

async function beforeSurfaceSupply(ctx){
  const branch=mineOf(ctx)
  if(inside(ctx,branch)){
    if(branch.vein){branch.vein.closing=true;const out=await restoreVein(ctx,branch);if(!received(out))return outcome(out)}
    const out=await leaveMine(ctx,branch)
    return outcome(out,'採掘場の入口へ戻り、必要な資材を補給します。')
  }
  // The top rung of any recorded shaft, not only the current mine's: a fetch from a retired mine's room climbed its
  // shaft, stopped on the top rung with the landing's floor gone, and the table craft and the standstill steps all
  // started from there for good (live 2026-12-07 16:07-16:20 JST, (15318.7, 100.8, 11382.5) on site afb64709 while
  // the current mine was 97200d47; 「arrow を準備しています（8/32）。（作業台: …確認できませんでした。）」).
  const shafts=[branch,ctx.shared?.mineFetch?.mine,...(ctx.memory?.early?.mine?.sites??[])].filter((m,i,all)=>m?.plan?.shaft && all.indexOf(m)===i)
  for(const m of shafts){
    // A retired site is kept frozen in the saved state (mine-fetch.js): the climb's notes go on a copy.
    const off=await require('./mine-route').leaveTopRung(ctx,Object.isFrozen(m) || !Object.isExtensible(m)?structuredClone(m):m)
    if(off && !received(off))return outcome(off,'縦坑のはしごの上端から入口の足場へ出ます。')
  }
  const fetched=ctx.shared?.mineFetch?.mine
  if(fetched && fetched!==branch && inside(ctx,fetched)){
    const out=await leaveMine(ctx,fetched)
    if(received(out))delete ctx.shared.mineFetch
    return outcome(out,'採掘場の入口へ戻り、必要な資材を補給します。')
  }
  const site=(ctx.memory?.early?.mine?.sites??[]).find(s=>s && s!==branch && inside(ctx,s))
  if(site){
    const out=await leaveMine(ctx,site)
    return outcome(out,'採掘場の入口へ戻り、必要な資材を補給します。')
  }
  return null
}

async function finishMineWork(ctx){
  const branch=mineOf(ctx)
  if(ctx.mineSupplyWork || !branch?.request || !state.sameWorld(branch.plan?.scope,state.mineWorldScope(raw(ctx))) || !branch.segmentTask && !branch.vein)return null
  return requestMine(ctx,branch.request)
}

async function minePackRoom(ctx,{returningToMine=false}={}){
  const branch=mineOf(ctx)
  if(!branch || !ctx.minePorts || !state.sameWorld(branch.plan?.scope,state.mineWorldScope(raw(ctx))))return null
  const layer=branch.request?.layer??'upper'
  const pending=branch.capacityDestination??(branch.homeCapacityPending ? 'home' : null)
  const outsideWithDemand=returningToMine && branch.request && branch.request.delivered!==true && !branch.vein &&
    count(ctx,branch.request.resource)<branch.request.targetHeld
  if(!pending && !outsideWithDemand){
    const place=mineLocation(ctx,branch)
    // The footprint also spans unrelated caves above an opened layer.
    // The trip for the first gate keeps its local pack handler there.
    if(!place || !place.inside && require('../nether/gate-excavation').firstFrameOrder(ctx.memory))return null
  }
  if(!live(ctx))return outcome(stopped())
  const carried=occupied(inventory(ctx))
  if(pending && carried<=30){
    delete branch.capacityDestination
    delete branch.homeCapacityPending
    if(!await save(ctx,branch)){
      branch.capacityDestination=pending
      return outcome(blocked('MINE_CHECKPOINT','収納後の空き枠を保存します。','owner_released'))
    }
    return null
  }
  if(!pending && carried<35)return null
  // Nothing of a full pack could be stored a moment ago (releaseRetained): not the same trip again.
  if(!pending && Number(ctx.shared?.mineCapacityRetainedUntil)>(ctx.now??Date.now)())return null
  if(branch.vein){branch.vein.closing=true;return outcome(await restoreVein(ctx,branch),'収納の前に鉱脈の穴を埋め戻します。')}
  const feetY=ctx.getFeet?.()?.y??branch.plan.site.surfaceY
  const readyLayer=branch.lobbyReady?.[layer]?layer:branch.plan.layers.filter(level=>branch.lobbyReady?.[level.id]).sort((a,b)=>Math.abs(a.y-feetY)-Math.abs(b.y-feetY))[0]?.id??null
  // A shaft that asked for ladders the Bot does not carry is not the way to the mine's rooms: from the surface the full
  // bag goes to the home's chests. The Bot stood at the entrance with 35/36 slots, 「縦坑に必要なはしごを補給します（0/7）」
  // again and again, and went back to 「採掘物を計画済みのラージチェストへ収納します」 (live 2026-12-10 16:48-16:54 JST,
  // (15360.5,77,11502.4), LADDER_CONTINUITY_UNCONFIRMED, the base 25 m off).
  const ladderShut=destination=>destination!=='home' && (entryShut(branch,(ctx.now??Date.now)()) || feetY>=(branch.plan.site?.surfaceY??Infinity)-3 && laddersPending(branch,count(ctx,'ladder')))
  if(pending && ladderShut(pending)){
    branch.capacityDestination='home'
    if(!await save(ctx,branch)){branch.capacityDestination=pending;return outcome(blocked('MINE_CHECKPOINT','切り替える収納先を保存します。','owner_released'))}
    ctx.log?.('採掘場: 縦坑のはしごが足りないため、収納先を本拠点へ切り替えます')
    return outcome(blocked('MINE_CAPACITY_ROUTE_CHANGED','縦坑のはしごが足りないため、本拠点のラージチェストへ収納先を切り替えました。','now'))
  }
  const destination=pending??(readyLayer && !ladderShut(readyLayer)?readyLayer:'home')
  if(!pending){
    branch.capacityDestination=destination
    if(!await save(ctx,branch)){
      delete branch.capacityDestination
      return outcome(blocked('MINE_CHECKPOINT','収納先を保存します。','owner_released'))
    }
  }
  // Delivery ends the mining demand, but its still-carried result remains
  // available to the consumer (for example raw iron awaiting smelting).
  // Active supply materials and fetched items (e.g. feathers/flint for arrows)
  // are also kept so minePackRoom never re-banks what fetchMine just took out.
  const keep=mergeKeep(constructionKeep(ctx,branch,layer),branch.request?{[branch.request.resource]:branch.request.targetHeld}:{},require('../dragon-pack-stash').activeSupplyKeep(ctx))
  if(destination==='home'){
    const before=scope(ctx),left=await leaveMine(ctx,branch)
    if(!received(left))return outcome(left,'採掘場の入口へ戻り、地上の箱へ採掘物を運びます。')
    const out=await ctx.minePorts.storage.depositHome?.({keep,freeSlots:6,drain:true})
    // If all non-retained cargo was stored and slots are already below the 35-slot
    // trigger (e.g. split plank stacks at 32/36, live 2026-11-27 18:00 JST), release
    // the capacity hold so crafting/mining can consume those retained stacks.
    const afterHome=occupied(inventory(ctx))
    if(out?.code==='MINE_CAPACITY_RETAINED' && afterHome!=null && afterHome>=35 && live(ctx,before)){const released=await releaseRetained(ctx,branch,'home');if(released!==undefined)return released}
    if(out?.code==='MINE_CAPACITY_RETAINED' && afterHome!=null && afterHome<35 && live(ctx,before)){
      delete branch.capacityDestination
      delete branch.homeCapacityPending
      if(!await save(ctx,branch,before)){
        branch.capacityDestination='home'
        return outcome(blocked('MINE_CHECKPOINT','収納後の空き枠を保存します。','owner_released'))
      }
      return null
    }
    // This code is returned before the home container is opened. Keep any
    // submitted transfer on its original route until its receipt is known.
    if(out?.code==='MINE_HOME_ACCESS_UNCONFIRMED' && readyLayer && branch.lobbyReady[readyLayer]===before && live(ctx,before)){
      branch.capacityDestination=readyLayer
      if(!await save(ctx,branch,before)){
        branch.capacityDestination='home'
        return outcome(blocked('MINE_CHECKPOINT','切り替える収納先を保存します。','owner_released'))
      }
      return outcome(blocked('MINE_CAPACITY_ROUTE_CHANGED','採掘場の確認済みラージチェストへ収納先を切り替えました。','now'))
    }
    // Every large chest of the base is full: one more is set down beside the Bot (player-storage.js `chest`, by the house,
    // so within the base's reach) and the cargo goes in on the next look (live 2026-11-26 20:23-20:33 JST: 35/36 slots,
    // 「本拠点のラージチェストへ採掘物を収納します」 MINE_HOME_STORAGE_FULL_OR_UNKNOWN for ten minutes).
    if(out?.code==='MINE_HOME_STORAGE_FULL_OR_UNKNOWN' && typeof ctx.storage?.chest==='function' && live(ctx,before)){
      // A large chest begun earlier and left with one half (player-chest-pairs.json) is finished first: it is only
      // found from within a few cells, so the Bot steps beside it (live 20:40 JST: (9885,64,10141) received,
      // (9885,64,10142) reserved, 6 m from the Bot, and every new chest refused while it stood unfinished).
      const begun=ctx.storage.chestWork?.unfinished?.()?.[0]?.cells?.[0]
      const far=begun && ctx.getFeet?.() ? Math.hypot(begun.x+0.5-ctx.getFeet().x,begun.z+0.5-ctx.getFeet().z) : 0
      if(begun && far>3 && ctx.shared?.playerHouse?.origin)await require('../dragon-early-home').approachHome(ctx,begun)
      const made=await ctx.storage.chest()
      if(made && live(ctx,before))return outcome(blocked('MINE_HOME_CHEST_ADDED','本拠点に新しいラージチェストを置きました。採掘物を収納します。','time'),'本拠点に新しいラージチェストを置いて採掘物を収納します。')
      // A half-made pair that still cannot be finished from beside it (its 54 slots never arrive: live 21:12-21:13 JST)
      // keeps every new chest refused; after three such tries it is dropped from the record, and its placed half stays
      // as a single chest, so the next try sets a new pair down elsewhere.
      if(begun && live(ctx,before)){
        const tries=(branch.homeChestTries=(branch.homeChestTries??0)+1)
        if(tries>=3 && await ctx.storage.chestWork?.complete?.(begun)){delete branch.homeChestTries;ctx.log?.(`採掘場: 仕上げられない置きかけのラージチェスト (${begun.x}, ${begun.y}, ${begun.z}) の記録を外し、別の場所に置きます`)}
      }
      if(live(ctx,before)){ctx.log?.('採掘場: 本拠点のチェストが満杯ですが、新しいラージチェストを置けませんでした');return outcome(results.blocked('MINE_HOME_STORAGE_FULL_OR_UNKNOWN',{kind:'time',ms:30000},{detail:'本拠点のラージチェストが満杯です。'}),'本拠点のラージチェストが満杯のため、置ける場所を探します。')}
    }
    return outcome(out??blocked('MINE_HOME_STORAGE_UNAVAILABLE','地上のラージチェストを確認します。'),'本拠点のラージチェストへ採掘物を収納します。')
  }
  const entered=await entry(ctx,branch)
  // The way into the mine refused (its entrance floor dug away, the shaft short of ladders): the full bag goes to the
  // home's chests rather than waiting at the entrance. The Bot stood there 74 minutes, 「採掘場の入口の床と頭上を
  // 再確認します」 MINE_ENTRY_UNREACHABLE, the base 25 m off (live 2026-12-10 16:48-18:03 JST, (15358.5,72,11496.5)).
  // Once is a look (the entrance's cells arriving); refused again within ten minutes, the bag goes home (mine-needs.js).
  if(!received(entered) && noteEntry(branch,entered,(ctx.now??Date.now)()) && live(ctx)){
    branch.capacityDestination='home'
    if(!await save(ctx,branch)){branch.capacityDestination=destination;return outcome(blocked('MINE_CHECKPOINT','切り替える収納先を保存します。','owner_released'))}
    ctx.log?.(`採掘場: 採掘場へ入れないため（${entered.code}）、収納先を本拠点へ切り替えます`)
    return outcome(blocked('MINE_CAPACITY_ROUTE_CHANGED','採掘場へ入れないため、本拠点のラージチェストへ収納先を切り替えました。','now'))
  }
  if(!received(entered))return outcome(entered)
  const out=await depositMine(ctx,branch,destination,keep,{freeSlots:6,drain:true})
  if(out?.code==='MINE_CAPACITY_RETAINED'){const released=await releaseRetained(ctx,branch,destination);if(released!==undefined)return released}
  // The mine's own chests are full: the cargo goes to the home's instead (which adds a chest when it is full itself,
  // above). Waited for at the chest, nothing changed it: the Bot stood before the upper store of the mine it had taken
  // up again for ten minutes and more, 「収納の続きが残っている」 (live 2026-12-02 01:02-01:16 JST, MINE_STORAGE_FULL,
  // feet (15280.5, 31.5, 11552.6), the expansion's bundle in the bag).
  if(out?.code==='MINE_STORAGE_FULL' && live(ctx)){
    const before=scope(ctx)
    branch.capacityDestination='home'
    if(!await save(ctx,branch,before)){
      branch.capacityDestination=destination
      return outcome(blocked('MINE_CHECKPOINT','切り替える収納先を保存します。','owner_released'))
    }
    ctx.log?.('採掘場: 採掘場のラージチェストが満杯のため、収納先を本拠点へ切り替えます')
    return outcome(blocked('MINE_CAPACITY_ROUTE_CHANGED','採掘場のラージチェストが満杯のため、本拠点のラージチェストへ収納先を切り替えました。','now'))
  }
  return outcome(out,'採掘物を計画済みのラージチェストへ収納します。')
}

// Every stack the Bot carries is kept for its work: the chest takes nothing and no slot comes free there.
//
// With 35 of 36 slots holding the materials of the base's expansion (cobblestone 308 and its slabs, stairs, walls) the
// trip to the mine's chest answered MINE_CAPACITY_RETAINED and waited for the inventory to change, at the chest, for
// 27 minutes (live 2026-11-30 15:25-15:53 JST). Only the work the stacks are kept for empties them. The trip is given
// up and not made again for RETAINED_REST_MS; the pack stays full meanwhile and the owner of the stacks works on.
const RETAINED_REST_MS=10*60000
async function releaseRetained(ctx,branch,destination){
  const before=scope(ctx)
  delete branch.capacityDestination
  delete branch.homeCapacityPending
  if(!await save(ctx,branch,before)){
    branch.capacityDestination=destination
    return outcome(blocked('MINE_CHECKPOINT','収納後の空き枠を保存します。','owner_released'))
  }
  if(ctx.shared)ctx.shared.mineCapacityRetainedUntil=(ctx.now??Date.now)()+RETAINED_REST_MS
  ctx.log?.(`採掘場: 持ち物 ${occupied(inventory(ctx))}/36 枠はすべて作業用に残す物で、箱へ入れる物がありません。収納をやめて作業を続けます（${RETAINED_REST_MS/60000} 分は収納に戻りません）`)
  return null
}

module.exports={sweepMine:ctx=>require('./mine-sweep').sweepMine(ctx,{prepare,enter:enterRepairing}),fetchMine:(ctx,{name,target,stockFirst})=>require('./mine-fetch').fetchMine(ctx,{name,target,stockFirst,prepare,enter:enterRepairing}),storedInMines:(ctx,name)=>require('./mine-fetch').reachableStored(ctx,name),descendMine:(ctx,{why}={})=>require('./mine-descend').descendMine(ctx,{why,prepare,enter:enterRepairing}),layerOf,hazardRefusal,requestMine,createBranchMine:ctx=>({request:request=>requestMine(ctx,request)}),MINERALS,enabled,layerFor,beforeSurfaceSupply,finishMineWork,minePackRoom,stepLayer,remainingPickBlock}
