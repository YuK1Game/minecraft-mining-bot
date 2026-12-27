'use strict'

const {at,solid,standY,count,scope,live,received,save,blocked,stopped,results}=require('./mine-common')
const {walkLayer,reachLayer}=require('./mine-route')
const {commissioningPlan,gearDiamonds}=require('./mine-commissioning')
const {depositRevision}=require('./mine-deposits')

async function reachStorage(ctx,branch,layer){
  const reached=await reachLayer(ctx,branch,layer)
  if(!received(reached))return reached
  const room=branch.plan.storage.find(room=>room.layer===layer),p=room?.access?.from
  if(!p)return blocked('MINE_STORAGE_ACCESS_MISSING','計画済み収納室の入口を確認します。')
  let floor=at(ctx,{...p,y:p.y-1})
  // Far down the trunk the room is beyond the received chunks: walk the corridor towards it and look again, rather than
  // wait for terrain that arrives only by walking (live 2026-11-26 15:33-15:43 JST, 70 m off: 「収納室の床と通路を受信します」).
  if(floor?.known!==true){
    const near=await walkLayer(ctx,branch,layer,{x:p.x+0.5,y:p.y,z:p.z+0.5})
    if(!received(near) && near?.code!=='MINE_ROUTE_UNKNOWN')return near
    floor=at(ctx,{...p,y:p.y-1})
  }
  if(!solid(floor))return blocked('MINE_STORAGE_ACCESS_UNKNOWN','収納室の床と通路を受信します。')
  return walkLayer(ctx,branch,layer,{x:p.x+0.5,y:standY(floor,p.y),z:p.z+0.5})
}

function stockKey(ctx,branch,layer,absent=false){
  const request=branch.request,revision=depositRevision(branch.storage,layer)
  // A room with no diamonds in any of its received slots is still empty
  // when the next recipe asks for a different quantity on the same trip.
  if(absent && gearDiamonds(request) && ctx.shared?.expeditionStarterOnly){
    const pairs=branch.plan.storage.find(room=>room.layer===layer)?.pairs.filter(pair=>branch.storage?.pairs?.[pair.id]).map(pair=>pair.id)
    if(pairs?.length)return JSON.stringify([request.resource,'absent',layer,scope(ctx),revision,pairs])
  }
  return JSON.stringify([request.resource,request.targetHeld,layer,scope(ctx),revision])
}
// The request's own layer keeps its key in stockChecked; another layer's room read for the same request keeps its own
// in stockCheckedOther (requestMine: two diamonds in the upper room were never taken for the lower request).
const checkedKey=(branch,layer)=>layer===branch.request?.layer||branch.request?.layer==null?branch.stockChecked:branch.stockCheckedOther?.[layer]
const stockIsChecked=(ctx,branch,layer)=>{
  const prior=checkedKey(branch,layer)
  const order=stockKey(ctx,branch,layer)
  if(prior===order)return true
  const empty=stockKey(ctx,branch,layer,true)
  // A change of destination can turn the working floor into a stop on
  // the way down (or back). Only a full negative read follows it. The
  // room, pair list, deposit revision and life are part of that key.
  return empty!==order && (branch.stockChecked===empty || branch.stockCheckedOther?.[layer]===empty)
}

const roomTrial = (branch, layer) => ({
  stage: 'mine-stock', target: [branch.plan.id, layer, depositRevision(branch.storage, layer)].join('/'),
  code: 'MINE_STOCK_ROUTE_UNAVAILABLE'
})

function accessibleStock (ctx, branch, layer) {
  if (!branch.lobbyReady?.[layer] || !branch.shaft?.landings?.[layer] || stockIsChecked(ctx, branch, layer)) return false
  return layer === branch.request.layer || !ctx.goal?.spent?.(roomTrial(branch, layer))
}

// Intermediate landings are appended in construction order. Visiting
// rooms in that order sent the Bot back up from Y12 to Y32 before going
// down to the working floor. Keep the plan's order intact on disk.
function roomsAbove (ctx, branch, layer) {
  const levels = branch.plan.layers, y = levels.find(l => l.id === layer)?.y
  return levels.filter(l => l.y > y && accessibleStock(ctx, branch, l.id))
    .sort((a, b) => b.y - a.y).map(l => l.id)
}

// A blocked path to an optional room must not consume the whole request.
// Leave the actual stock unchanged so a later goal can read it afresh.
function noteStockRoute (ctx, branch, layer, result) {
  if (layer === branch.request.layer || !['MINE_ROUTE_UNKNOWN', 'MINE_ROUTE_BLOCKED', 'MINE_WALK_REFUSED', 'MINE_CHEST_ACCESS_UNCONFIRMED', 'MINE_STORAGE_ACCESS_UNKNOWN'].includes(result?.code)) return
  const noted = ctx.goal?.fail?.(roomTrial(branch, layer), { paceMs: 5000 })
  if (noted?.exhausted) ctx.log?.(`採掘場: ${layer}の収納室までの経路を確認できないため、ほかの在庫か採掘に切り替えます。`)
}

async function checkStock(ctx,branch,layer){
  const request=branch.request,before=scope(ctx)
  if(stockIsChecked(ctx,branch,layer))return {...results.completed('MINE_STOCK_PREVIOUSLY_CHECKED'),serverConfirmed:true}
  const reached=await reachStorage(ctx,branch,layer)
  if(!received(reached))return reached
  if(typeof ctx.minePorts.storage.withdraw!=='function')return blocked('MINE_STOCK_UNAVAILABLE','収納箱の鉱石を確認する操作窓口を待ちます。','owner_released')
  const out=await ctx.minePorts.storage.withdraw(branch.plan,{layer,resource:request.resource,targetHeld:request.targetHeld})
  if(!live(ctx,before))return stopped()
  if(!received(out))return out
  const key=stockKey(ctx,branch,layer,out.evidence?.absent===true)
  if(layer===request.layer||request.layer==null)branch.stockChecked=key
  else (branch.stockCheckedOther??={})[layer]=key
  if(!await save(ctx,branch,before))return blocked('MINE_CHECKPOINT','収納済み鉱石を確認した記録を保存します。','owner_released')
  return {...out,held:count(ctx,request.resource)}
}

async function depositMine(ctx,branch,layer,keep,options={}){
  // What the expedition is gathering right now stays carried on every deposit, not only on the request's own: the vein
  // sweep banked the four raw gold the golden boots waited on, and the Bot went down to mine gold again (live
  // 2026-12-08 17:16-17:27 JST, raw_gold 4 → 0, 「golden_boots 0/1 ← gold_ingot 0/4 ← raw_gold 0/4」 again).
  keep=require('../house/waterguard-carry').mergeKeep(keep??{},require('../dragon-pack-stash').activeSupplyKeep(ctx))
  const commission=commissioningPlan(branch.plan,layer,{branch})
  if(commission.pairIds.some(id=>!branch.storage?.pairs?.[id])){
    // Capacity relief can run before requestMine's ordinary preparation. It
    // shares the same durable commission instead of looping on the full pair.
    const previous=ctx.mineSupplyWork
    ctx.mineSupplyWork=true
    let prepared
    try{prepared=await ctx.minePorts.ensureSupplies(branch.plan,{layer,request:branch.request})}
    finally{ctx.mineSupplyWork=previous}
    if(!received(prepared))return prepared
    const reached=await reachStorage(ctx,branch,layer)
    if(!received(reached))return reached
    const before=scope(ctx),built=await ctx.minePorts.storage.ensure(branch.plan,layer,{commission})
    if(!live(ctx,before))return stopped()
    if(!received(built))return built
    branch.lobbyReady??={};branch.lobbyReady[layer]=before
    if(!await save(ctx,branch,before))return blocked('MINE_CHECKPOINT','拡張した収納の確認結果を保存します。','owner_released')
  }
  const reached=await reachStorage(ctx,branch,layer)
  if(!received(reached))return reached
  const before=scope(ctx),out=await ctx.minePorts.storage.deposit(branch.plan,{...options,layer,keep})
  return live(ctx,before)?out:stopped()
}

// Finishing one part of a refill (e.g. taking slabs at home) can lower
// its target from a batch to the normal carry count. The same empty read
// still covers the remaining items, but never a new or larger request.
function alreadyChecked (previous, layer, before, revision, needs, missing) {
  if (!before || typeof previous !== 'string' || !missing.length) return false
  try {
    const [room, life, deposit, targets, shortages] = JSON.parse(previous)
    if (room !== layer || life !== before || deposit !== revision ||
        !Array.isArray(targets) || !Array.isArray(shortages)) return false
    const checked = new Map(targets)
    return missing.every(name => shortages.includes(name) &&
      Number.isSafeInteger(checked.get(name)) && checked.get(name) >= needs[name])
  } catch { return false }
}

// A supply episode reads its box once, including an empty answer. Crafting on
// the surface must not re-enter the mine on every partial inventory update.
// A new life, requirement or confirmed deposit invalidates that observation.
async function takeSupplies(ctx,branch,layer,needs,storage){
  const missing=Object.keys(needs).filter(name=>count(ctx,name)<needs[name]).sort()
  const before=scope(ctx),revision=depositRevision(branch.storage,layer)
  const key=JSON.stringify([layer,before,revision,Object.entries(needs).sort(),missing])
  if(branch.supplyChecked===key || alreadyChecked(branch.supplyChecked,layer,before,revision,needs,missing)){
    return {...results.completed('MINE_SUPPLIES_PREVIOUSLY_CHECKED'),serverConfirmed:true}
  }
  const reached=await reachStorage(ctx,branch,layer)
  if(!received(reached))return reached
  const deficits=Object.fromEntries(Object.entries(needs).map(([name,n])=>[name,Math.max(0,n-count(ctx,name))]).filter(([,n])=>n>0))
  // Construction fill accepts either kind of stone. Exact ingredient
  // requests from the recipe and home storage paths remain unchanged.
  const fillTarget=needs.cobblestone+needs.cobbled_deepslate
  const out=await storage.take(branch.plan,{layer,needs:deficits,...(fillTarget>0 && (deficits.cobblestone || deficits.cobbled_deepslate)?{fillTarget}:{})})
  if(!live(ctx,before))return stopped()
  if(!received(out))return out
  branch.supplyChecked=key
  if(!await save(ctx,branch,before))return blocked('MINE_CHECKPOINT','補給箱で確認した不足を保存します。','owner_released')
  return out
}

module.exports={reachStorage,checkStock,stockIsChecked,depositMine,takeSupplies,accessibleStock,noteStockRoute,roomsAbove}
