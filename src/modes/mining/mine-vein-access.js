'use strict'

const {at,open,solid,count,fillCount,scope,live,received,save,blocked,stopped,results,prerequisiteResult}=require('./mine-common')
const {walkCell}=require('./mine-excavate')
const {reachLayer,walkLayer,leaveMine}=require('./mine-route')
const {reachStorage}=require('./mine-stock')
const {insideMine}=require('./mine-location')
const {veinCellClosed}=require('./mine-vein-fill')
const {bottomSlab}=require('./mine-observed')
const {floorStepOf}=require('./mine-geometry')

function veinLayer(branch){
  const vein=branch.vein,layer=branch.plan.layers.find(p=>p.id===(vein.layer??branch.request?.layer))
  // The received feet position on a bottom slab may round just below its
  // exact half block. Keep the saved position for walking and verification.
  return layer && vein.anchor?.y===layer.y && Math.abs(vein.returnTo?.y-layer.y)<=0.5001 ? layer.id : null
}

// The place the pocket was entered from, as the centre of its cell. The record is the feet as they stood (up to 0.2
// off the centre of a corridor cell); walked back to as it stood, the walk settled within its own arrival distance
// of that point, 0.204 from it, and the position check (0.2) refused it on every look: 「鉱脈の回収と埋戻しを進めます」
// MINE_POSITION_UNCONFIRMED for ten minutes with the pocket open (live 2026-11-30 18:49-18:59 JST).
const returnCell=vein=>({x:Math.floor(vein.returnTo.x)+0.5,y:vein.returnTo.y,z:Math.floor(vein.returnTo.z)+0.5})

// The vein can start on the slab that is lifted for the ore below it.
// Walking back to that slab before replacing it would leave the corridor
// broken. Choose a received neighbour in the finished corridor, never a
// pocket that is about to be filled. The normal walk verifies the stand.
function returnBesideOpening (ctx, branch) {
  const vein = branch.vein, original = returnCell(vein)
  const lifted = vein.collect?.find(p => p.x === Math.floor(original.x) && p.z === Math.floor(original.z) && !bottomSlab(at(ctx, p)))
  if (!lifted) return
  const feet = ctx.getFeet(), choices = []
  for (const p of vein.frontier ?? []) {
    if (p.y !== lifted.y + 1 || Math.abs(p.x - lifted.x) + Math.abs(p.z - lifted.z) !== 1) continue
    const floor = { ...p, y: lifted.y }
    if (!bottomSlab(at(ctx, floor)) || !floorStepOf(branch.plan, floor) || !open(at(ctx, p)) || !open(at(ctx, { ...p, y: p.y + 1 }))) continue
    const to = { x: p.x + 0.5, y: lifted.y + 0.5, z: p.z + 0.5 }
    choices.push({ to, distance: feet ? Math.hypot(to.x - feet.x, to.z - feet.z) : 0 })
  }
  if (choices.length) vein.returnTo = choices.sort((a, b) => a.distance - b.distance)[0].to
}

// Pockets are bounded additions to a corridor, not general route nodes. First
// walk out through that received opening; then use the fixed mine route.
async function pocketExit(ctx,branch,layer){
  const vein=branch.vein,feet=ctx.getFeet(),y=branch.plan.layers.find(p=>p.id===layer).y
  const near=insideMine(ctx,branch) && Math.abs(feet.y-y)<=0.6 && [...vein.opened,...vein.frontier].some(p=>p.x===Math.floor(feet.x) && p.z===Math.floor(feet.z))
  return near ? walkCell(ctx,branch,returnCell(vein),'vein_return') : {...results.completed('MINE_OUTSIDE_POCKET'),serverConfirmed:true}
}

async function reachVein(ctx,branch,layer){
  const out=await pocketExit(ctx,branch,layer)
  if(!received(out))return out
  const reached=await reachLayer(ctx,branch,layer)
  if(!received(reached))return reached
  return walkLayer(ctx,branch,layer,returnCell(branch.vein))
}

// A death may lose the fill blocks while the durable opening remains. The
// restoration debt survives: read existing stock once, or return to the
// surface for ordinary cobblestone gathering without recursively finishing
// this same vein. Never dig another pocket until all openings can be closed.
async function prepareVeinReturn(ctx,branch){
  const before=scope(ctx)
  if(!live(ctx,before))return stopped()
  const vein=branch.vein,layer=veinLayer(branch)
  if(!layer)return blocked('MINE_VEIN_LAYER_INVALID','未完の鉱脈と採掘層の記録を照合します。','owner_released')
  returnBesideOpening(ctx, branch)
  const needed=vein.opened.filter(p=>!veinCellClosed(at(ctx,p))).length
  if(fillCount(ctx)<needed){
    vein.closing=true
    const out=await pocketExit(ctx,branch,layer)
    if(!received(out))return out
    const key=JSON.stringify([before,layer,needed,require('./mine-deposits').depositRevision(branch.storage,layer)])
    if(branch.lobbyReady?.[layer] && vein.supplyChecked!==key){
      const reached=await reachStorage(ctx,branch,layer)
      if(!received(reached))return reached
      const stock=await ctx.minePorts.storage.withdraw(branch.plan,{layer,resource:'cobblestone',targetHeld:needed})
      if(!live(ctx,before))return stopped()
      if(!received(stock))return stock
      vein.supplyChecked=key
      if(!await save(ctx,branch,before))return blocked('MINE_CHECKPOINT','埋戻し資材の確認結果を保存します。','owner_released')
    }
    if(fillCount(ctx)<needed){
      if(insideMine(ctx,branch)){
        const left=await leaveMine(ctx,branch)
        if(!received(left))return left
      }
      if(!live(ctx,before))return stopped()
      const previous=ctx.mineSupplyWork
      ctx.mineSupplyWork=true
      let supplied
      try{supplied=await ctx.supplies.acquire('cobblestone',needed)}
      finally{ctx.mineSupplyWork=previous}
      return live(ctx,before) ? prerequisiteResult(supplied,blocked('MINE_VEIN_FILL_SUPPLY','未完の鉱脈を閉じる丸石を地上で補給します。','inventory_update')) : stopped()
    }
  }
  return reachVein(ctx,branch,layer)
}

module.exports={veinLayer,prepareVeinReturn,returnCell}
