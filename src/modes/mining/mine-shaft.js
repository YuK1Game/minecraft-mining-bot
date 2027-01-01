'use strict'

const { at, air, open, solid, standY, centre, key, live, inventory, received, count, observe, action, save, feetAt, blocked, stopped, results } = require('./mine-common')
const { digCell, walkCell } = require('./mine-excavate')
const { value, fillMaterial, scopeOf } = require('./mine-observed')
const { noteMineProgress } = require('./mine-progress')
const { clearableSitePlant } = require('../../quarry/storage/storage-site-terrain')
const { shaftEntryBackingUsable, shaftEntryBackingSupportable, shaftLandingHasAnchor } = require('./mine-shaft-boundary')
const { selectVisibleBlockFace } = require('../../combat/aim')
const { digTool, toolNeeded } = require('../dig-tool')
const { wantLadders } = require('./mine-needs')
const { supportedGravel } = require('../../common/supported-gravel')
const backingAt = (ctx, p) => solid(at(ctx, p)) || supportedGravel(q => at(ctx, q), p)

const here = (column,y) => ({ x:column.x,y,z:column.z })
const ladder = b => b?.known === true && b.name === 'minecraft:ladder' && !b.extra?.length
const filled = () => ({...results.completed('MINE_SUPPORT_CONFIRMED'),serverConfirmed:true})
const topStand = plan => plan.shaft.topLanding ?? {x:2*plan.shaft.columns[0].x-plan.shaft.columns[2].x+0.5,y:plan.shaft.topY,z:2*plan.shaft.columns[0].z-plan.shaft.columns[2].z+0.5}

async function fillCell (ctx,branch,target,purpose = 'shaft') {
  const b=at(ctx,target)
  if(b?.known !== true)return observe(ctx,[target],'縦坑の支持ブロックを受信します。')
  if(solid(b)){
    const pending=branch.pendingAction
    if(pending?.kind==='place' && pending.supportFill && pending.position && key(pending.position)===key(target))return ctx.minePorts.place({position:target,name:pending.name,supportPurpose:purpose})
    return filled()
  }
  if(!air(b))return blocked('MINE_FILL_OCCUPIED','縦坑の埋戻し先を確認します。')
  const name=fillMaterial(inventory(ctx))
  if(!name)return blocked('MINE_FILL_SUPPLY','縦坑の足場と埋戻し用ブロックを補給します。','supplies_changed')
  return action(ctx,branch,{kind:'fill',purpose,target},async()=>{
    // From a rung the body slides unless sneak is held: the top landing's floor placed from the ladder was cut off
    // 「操作中にプレイヤー位置が30cmを超えて変わりました。」 (live 2026-12-07 11:04 JST), as mine-lighting.js holds it.
    const request={position:target,name,supportPurpose:purpose,...(purpose==='shaft_top_floor'?{holdSneak:true}:{})}
    // The entrance floor may be missing directly under the player's body.
    // Being close enough to click it doesn't mean there is room to place it.
    // The shaft's own side wall is the same where the top is blown away: standing in the cell, every placement answered
    // 「自分に重なる場所には設置できません。」 for ten minutes (live 2027-01-01 10:18-10:28 JST, (-3, 103, -10)).
    if (purpose === 'mine_entry_floor' || purpose === 'shaft' && ctx.minePorts.lighting?.placementStand) {
      const clear = feet => feet && (feet.y >= target.y + 1 || feet.y + 1.8 <= target.y ||
        feet.x + 0.3 <= target.x || feet.x - 0.3 >= target.x + 1 || feet.z + 0.3 <= target.z || feet.z - 0.3 >= target.z + 1)
      if (!clear(ctx.getFeet())) {
        if (branch.pendingAction) return results.blocked('MINE_ACTION_UNCONFIRMED', { kind: 'time', ms: 5000 })
        const before = scopeOf(ctx)
        const beside = feet => {
          if (!clear(feet) || Math.abs(feet.y - target.y) > 1) return false
          const x = Math.floor(feet.x), z = Math.floor(feet.z)
          return !branch.plan.shaft.columns?.some(c => c.x === x && c.z === z) &&
            solid(at(ctx, { x, y: Math.floor(feet.y - 0.01), z }))
        }
        const access = await ctx.minePorts.lighting?.placementStand?.(request, beside)
        if (!live(ctx, before)) return stopped()
        if (!access?.plan || !received(access.reached) || !beside(ctx.getFeet())) {
          return blocked('MINE_ENTRY_UNREACHABLE', '採掘場の入口の床を直すための足場を確認できません。', 'position_changed')
        }
        return ctx.minePorts.place(access.plan)
      }
    }
    // The cell is clicked from a stand that sees it: the shaft for a ladder's wall, the pocket for a vein (mine-ports.js).
    const approach={ladder_support:ctx.minePorts.approachLadderSupport,vein_restore:ctx.minePorts.approachVeinFill,hazard_close:ctx.minePorts.lighting?.placementStand?request=>ctx.minePorts.lighting.placementStand(request):null}[purpose]
    if(!approach || branch.pendingAction)return ctx.minePorts.place(request)
    const access=await approach(request)
    return access.result??ctx.minePorts.place(access.plan)
  },()=>solid(at(ctx,target)))
}

async function rung (ctx,branch,y,{holdSneak=false}={}) {
  const shaft=branch.plan.shaft,target=here(shaft.ladder,y),support=here(shaft.ladder.support,y)
  if(at(ctx,target)?.known !== true || at(ctx,support)?.known !== true)return observe(ctx,[target,support],'はしごと支持壁の地形を受信します。')
  if(y===shaft.topY){
    for(const cell of [support,target]){
      if(!clearableSitePlant(at(ctx,cell)))continue
      const cleared=await digCell(ctx,branch,cell,'shaft_entry_plant')
      if(!received(cleared))return cleared
    }
    // Live 2026-11-27 15:46 JST at (9973,70,10058): a one-block terrain drop at
    // the ladder backing left (9973,70,10059) surrounded by air on all sides.
    // Fill its lower backing cell (y - 1) first when that cell has an anchor.
    if(!solid(at(ctx,support))){
      const read=p=>at(ctx,p), anchor=shaftLandingHasAnchor(read,support)
      if(anchor===null){
        const unknown=[[0,-1,0],[1,0,0],[-1,0,0],[0,0,1],[0,0,-1]]
          .map(([dx,dy,dz])=>({x:support.x+dx,y:support.y+dy,z:support.z+dz}))
          .filter(p=>at(ctx,p)?.known!==true)
        if(unknown.length)return observe(ctx,unknown,'はしご支持壁の隣接ブロックを受信します。')
      } else if(anchor===false){
        const below=here(shaft.ladder.support,y-1), under=at(ctx,below)
        if(under?.known!==true)return observe(ctx,[below],'はしご支持壁の下段を受信します。')
        if(clearableSitePlant(under)){
          const cleared=await digCell(ctx,branch,below,'shaft_entry_plant')
          if(!received(cleared))return cleared
        } else if(air(under)){
          const underAnchor=shaftLandingHasAnchor(read,below)
          if(underAnchor===null){
            const unknown=[[0,-1,0],[1,0,0],[-1,0,0],[0,0,1],[0,0,-1]]
              .map(([dx,dy,dz])=>({x:below.x+dx,y:below.y+dy,z:below.z+dz}))
              .filter(p=>at(ctx,p)?.known!==true)
            if(unknown.length)return observe(ctx,unknown,'はしご支持壁の下段の隣接ブロックを受信します。')
          } else if(underAnchor===true){
            const madeBelow=await fillCell(ctx,branch,below,'ladder_support')
            if(!received(madeBelow))return madeBelow
          } else {
            return blocked('MINE_SHAFT_ENTRY_BACKING_BLOCKED','最初のはしごを支える位置に設置面がありません。')
          }
        } else if(!solid(under)){
          return blocked('MINE_SHAFT_ENTRY_BACKING_BLOCKED','最初のはしごを支える位置の下を安全に使えません。')
        }
      }
    }
  }
  if(!backingAt(ctx,support)){
    let made=await fillCell(ctx,branch,support,'ladder_support')
    // A wall cell over air whose only face is the ceiling above it is not placed from the shaft foot: the cell under it
    // is filled from the floor first, then this one on top of it (live 2026-12-06 09:46-10:01 JST, (15361,-54,11501) over
    // air at the lower shaft foot, 「MINE_FINISH_STAND_UNAVAILABLE」 for a quarter of an hour).
    const under={x:support.x,y:support.y-1,z:support.z}
    if(made?.code==='MINE_FINISH_STAND_UNAVAILABLE' && air(at(ctx,under)) && solid(at(ctx,{...under,y:under.y-1}))){
      const base=await fillCell(ctx,branch,under,'ladder_support')
      if(!received(base))return base
      made=await fillCell(ctx,branch,support,'ladder_support')
    }
    if(!received(made))return made
  }
  const installed = () => ladder(at(ctx, target)) && Number(value(at(ctx, target).properties?.facing_direction)) === shaft.ladder.face && backingAt(ctx, support)
  const pending = branch.pendingAction
  if (installed()) {
    // A delayed block receipt can arrive after the original interaction
    // failed. Reconcile this recorded rung through the placement port, which
    // clears the intent from a matching received block without sending it.
    if (pending?.kind !== 'place' || pending.name !== 'minecraft:ladder' || !pending.position || key(pending.position) !== key(target)) return filled()
  } else {
    if (!air(at(ctx, target))) return blocked('MINE_LADDER_CELL', 'はしごの列に空間を確保します。')
    if (!count(ctx, 'ladder')) { wantLadders(branch, p => at(ctx, p)); return blocked('MINE_LADDER_SUPPLY', '縦坑のはしごを補給します。', 'supplies_changed') }
  }
  return action(ctx, branch, { kind: 'ladder', target },
    () => ctx.minePorts.place({ position: target, name: 'minecraft:ladder', clicked: support, face: shaft.ladder.face, clickY: 0.5, ...(holdSneak ? { holdSneak: true } : {}) }), installed)
}

// Returning from a surface trip can unload sections of a finished shaft.
// Request one missing cell per section, then let the ladder port check the
// full received route as usual.
function missingLadderTerrain (ctx, shaft, from, to) {
  const missing=new Map()
  const need=p=>{
    if(at(ctx,p)?.known===true)return
    const section=key({x:Math.floor(p.x/16),y:Math.floor(p.y/16),z:Math.floor(p.z/16)})
    if(!missing.has(section))missing.set(section,p)
  }
  for(const feet of [from,to]){
    for(let x=Math.floor(feet.x-0.3+1e-7);x<=Math.floor(feet.x+0.3-1e-7);x++){
      for(let z=Math.floor(feet.z-0.3+1e-7);z<=Math.floor(feet.z+0.3-1e-7);z++){
        for(let y=Math.floor(feet.y-1e-5);y<=Math.floor(feet.y+1.8-1e-7);y++)need({x,y,z})
      }
    }
  }
  for(let y=Math.floor(Math.min(from.y,to.y));y<=Math.ceil(Math.max(from.y,to.y));y++){
    need(here(shaft.ladder,y))
    if(shaft.ladder.support)need(here(shaft.ladder.support,y))
  }
  return [...missing.values()]
}

// A ladder has no floor of its own, but a 0.6-wide player can already
// overlap the landing. Check the received top face under that footprint.
function touchesLanding (ctx, feet, to) {
  const x = Math.floor(to.x), z = Math.floor(to.z), y = Math.ceil(to.y - 1e-5) - 1
  if (Math.abs(feet.x - x - 0.5) >= 0.8 - 1e-7 || Math.abs(feet.z - z - 0.5) >= 0.8 - 1e-7) return false
  const floor = at(ctx, { x, y, z })
  return solid(floor) && !ladder(floor) && Math.abs(standY(floor, y + 1) - feet.y) < 0.02
}

async function climb (ctx,branch,to,{midLadderStop=false,gap=null,gapRungs=null}={}) {
  let from={...ctx.getFeet()}
  const shaft=branch.plan.shaft
  const sameColumn=Math.floor(from.x)===Math.floor(to.x) && Math.floor(from.z)===Math.floor(to.z)
  const sameLevel=Math.abs(from.y-to.y)<0.12 && (sameColumn || Math.hypot(from.x-to.x,from.z-to.z)<=1)
  const onLadder=Math.floor(from.x)===shaft.ladder.x && Math.floor(from.z)===shaft.ladder.z &&
    ladder(at(ctx,here(shaft.ladder,Math.floor(from.y+1e-7))))
  // A correction can settle on a landing's slab while the body centre
  // remains in the ladder column. Use a short supported walk on that level.
  const hanging=onLadder && !touchesLanding(ctx,from,to)
  if(!midLadderStop && (feetAt(ctx,to) || sameLevel && !hanging))return walkCell(ctx,branch,to,'ladder_landing')
  if(midLadderStop && sameColumn && Math.abs(from.y-to.y)<=0.28)return {...results.completed('MINE_POSITION_RECEIVED'),serverConfirmed:true}
  const missing=missingLadderTerrain(ctx,shaft,from,to)
  if(missing.length)return observe(ctx,missing,'はしごと乗り降りする足場の地形を受信します。')
  if(!onLadder && from.y>=shaft.topY-0.2 && !besideLadder(from,shaft.ladder)){
    const mounted=await walkCell(ctx,branch,topStand(branch.plan),'shaft_mount')
    if(!received(mounted))return mounted
    from={...ctx.getFeet()}
  }
  // Part way down, off the ladder and not beside it (a pocket dug beside the shaft, a correction onto a ledge): the
  // ladder takes a body only from its own column or a cell next to it, and answered LADDER_LANDING_NOT_ADJACENT on every
  // look. The Bot stood diagonal to the ladder at Y84, one step from the cell beside it, for 36 minutes (live 2026-11-30
  // 17:44-18:21 JST). It walks to a cell beside the ladder on its own level first; where there is none the ladder's
  // answer stands as before.
  // Only from another cell: a body in the ladder's own column or a cell next to it, however far off its centre (a
  // correction at the foot leaves it 0.22 off, on the rungs), is the ladder's to move. Walked from there the walk
  // answered 「Wait for a supported landing before planning」 and cost 40 s on every descent (live 18:59-20:09 JST).
  const offLadder=Math.abs(Math.floor(from.x)-shaft.ladder.x)+Math.abs(Math.floor(from.z)-shaft.ladder.z)>1
  // In the ladder's column or next to it, standing on a floor but more than 0.2 off the cell's centre (the correction
  // at the foot: Y32.5 on the slab, 0.22 off): the ladder answers LADDER_ORIGIN_NOT_CENTRED on every look. One step
  // from the landing it is walked to; otherwise the Bot centres itself in its own cell and the ladder is asked again.
  if(!onLadder && !offLadder && !besideLadder(from,shaft.ladder) && [-0.3,0.3].some(dx=>[-0.3,0.3].some(dz=>solid(at(ctx,{x:Math.floor(from.x+dx),y:Math.ceil(from.y-0.02)-1,z:Math.floor(from.z+dz)}))))){
    if(Math.abs(from.y-to.y)<=1.01 && Math.hypot(from.x-to.x,from.z-to.z)<=1.5)return walkCell(ctx,branch,to,'ladder_landing')
    const centred=await walkCell(ctx,branch,{x:Math.floor(from.x)+0.5,y:from.y,z:Math.floor(from.z)+0.5},'ladder_centre')
    if(!received(centred))return centred
    from={...ctx.getFeet()}
  }
  if(!onLadder && offLadder){
    const y=Math.floor(from.y+0.001)
    const stands=[[1,0],[-1,0],[0,1],[0,-1]].map(([dx,dz])=>({x:shaft.ladder.x+dx,y,z:shaft.ladder.z+dz}))
      .filter(c=>solid(at(ctx,{...c,y:y-1})) && open(at(ctx,c)) && open(at(ctx,{...c,y:y+1})))
      .sort((p,q)=>Math.hypot(p.x+0.5-from.x,p.z+0.5-from.z)-Math.hypot(q.x+0.5-from.x,q.z+0.5-from.z))
    if(stands.length){
      const mounted=await walkCell(ctx,branch,{x:stands[0].x+0.5,y,z:stands[0].z+0.5},'ladder_side')
      if(!received(mounted))return mounted
      from={...ctx.getFeet()}
    }
  }
  const column={x:shaft.ladder.x,z:shaft.ladder.z}
  const gaps=Array.isArray(gapRungs) && gapRungs.length ? gapRungs : (gap!=null ? [gap] : null)
  if (Math.abs(from.y - to.y) >= 3) ctx.activity?.(`縦坑のはしごでY${Math.ceil(from.y)}からY${Math.ceil(to.y)}へ${from.y < to.y ? '上がっています' : '下りています'}。`)
  return action(ctx,branch,{kind:'ladder_move',from,to},()=>ctx.minePorts.ladderMove({column,from,to,...(midLadderStop?{midLadderStop:true}:{}),...(gaps?{gapRungs:gaps}:{}),operationId:`${branch.plan.id}:${from.y}:${to.y}`},{signal:ctx.signal}),()=>midLadderStop ? (Math.floor(ctx.getFeet().x)===column.x && Math.floor(ctx.getFeet().z)===column.z && ctx.getFeet().y-to.y>=-0.28 && ctx.getFeet().y-to.y<=(to.y>from.y?1.1:0.28)) : feetAt(ctx,to))
}

// Keep two levels of the 2x2 bay open while working. Only the three unused columns two levels above are sealed;
// the ladder and each layer's doorway remain. The next descent is therefore always begun from a solid side floor.
async function sealAbove (ctx,branch,depth) {
  const shaft=branch.plan.shaft,y=depth+2
  if(y>=shaft.topY)return filled()
  for(const column of shaft.fillColumns){
    const target=here(column,y)
    if(shaft.landings.some(landing=>landing.clear.some(p=>p.x===target.x && p.y===target.y && p.z===target.z)))continue
    const b=at(ctx,target)
    if(b?.known !== true)return observe(ctx,[target],'縦坑の埋戻し位置を受信します。')
    if(/^minecraft:(?:torch|wall_torch)$/.test(b.name ?? '')){
      const taken=await action(ctx,branch,{kind:'remove_temporary_torch',target},()=>ctx.minePorts.mine(target),()=>air(at(ctx,target)))
      if(!received(taken))return taken
    }
    const out=await fillCell(ctx,branch,target)
    if(!received(out))return out
  }
  return filled()
}

function landingFloors (branch) {
  return new Set(branch.plan.shaft.landings.filter(p=>branch.shaft?.landings?.[p.layer]).flatMap(p=>(p.floor??[]).map(p=>key(p.position))))
}

function workStand (ctx,branch,depth) {
  const column=branch.plan.shaft.columns[1]
  // The upper landing is a permanent bottom slab. For the two rows below it,
  // work from that landing through the open ladder column, then use the new
  // supported front bay once it has two blocks of headroom below the slab.
  for(let y=depth;y<=depth+2;y++){
    const floor=at(ctx,here(column,y-1))
    if(solid(floor) && open(at(ctx,here(column,y))) && open(at(ctx,here(column,y+1))))return {...centre(here(column,y)),y:standY(floor,y)}
  }
  return null
}

function besideLadder (feet, column) {
  if (!feet) return false
  const x = Math.floor(feet.x), z = Math.floor(feet.z)
  return Math.abs(x - column.x) + Math.abs(z - column.z) <= 1 &&
    Math.hypot(feet.x - x - 0.5, feet.z - z - 0.5) <= 0.2
}

function shaftFinish (branch,depth,landing = null) {
  const shaft=branch.plan.shaft,torchColumn=shaft.columns[3]
  const position=here(torchColumn,depth),support=here(torchColumn,depth-1)
  const floors=landingFloors(branch),body=p=>!floors.has(key(p))
  const walkable=shaft.columns.filter(column=>body(here(column,depth)) && body(here(column,depth+1)))
  return {id:`shaft:${depth}`,shaft:true,layer:landing?.layer ?? null,kind:'shaft',
    clear:walkable.flatMap(column=>[here(column,depth),here(column,depth+1)]),floor:landing?.floor ?? [],
    torch:[{position,support,face:1,name:'minecraft:torch'}],
    lightTargets:walkable.map(column=>here(column,depth)),
    stand:centre(here(shaft.ladder,depth))}
}

function landingFinish (branch, landing) {
  const shaft = branch.plan.shaft
  const front = shaft.columns[1], side = shaft.columns[3]
  const dx = front.x - side.x, dz = front.z - side.z
  const face = dx === 1 ? 5 : dx === -1 ? 4 : dz === 1 ? 3 : 2
  const torchPos = here(front, landing.y + 1), torchSup = here(side, landing.y + 1)
  const ladderClear = [here(shaft.ladder, landing.y), here(shaft.ladder, landing.y + 1)]
  return {
    id: `shaft:${landing.y}`,
    shaft: false,
    layer: landing.layer,
    kind: 'shaft_landing',
    clear: [...landing.clear, ...ladderClear],
    floor: landing.floor ?? [],
    torch: [{ position: torchPos, support: torchSup, face, name: 'minecraft:torch' }],
    lightTargets: [here(front, landing.y), here(shaft.ladder, landing.y)],
    stand: landing.stand
  }
}

async function finishLanding (ctx,branch,layer) {
  const landing=branch.plan.shaft.landings.find(p=>p.layer===layer)
  if(!landing)return blocked('MINE_LANDING_MISSING','採掘層の踊り場を確認します。')
  ctx.activity?.(`Y${landing.y}の踊り場の床と照明を確認しています。`)
  for(const p of landing.clear){const out=await digCell(ctx,branch,p,'landing');if(!received(out))return out}
  const finish=await action(ctx,branch,{kind:'shaft_landing',layer},()=>ctx.minePorts.ensureSegment(branch.plan,landingFinish(branch,landing)),()=>landing.clear.every(p=>open(at(ctx,p))))
  if(!received(finish))return finish
  // When finishing an upper layer whose shaft already continues down below it, the Bot hangs on the ladder rung
  // (no solid floor below). Dismount sideways onto landing.stand through the ladder controller instead of walkCell.
  const feetAfter=ctx.getFeet(), shaft=branch.plan.shaft
  const hanging=!!feetAfter && Math.floor(feetAfter.x)===shaft.ladder.x && Math.floor(feetAfter.z)===shaft.ladder.z &&
    !solid(at(ctx,{x:Math.floor(feetAfter.x),y:Math.floor(feetAfter.y-0.01),z:Math.floor(feetAfter.z)}))
  const moved=hanging ? await climb(ctx,branch,landing.stand) : await walkCell(ctx,branch,landing.stand,'landing')
  if(!received(moved))return moved
  branch.shaft.landings ??= {}
  const prior=branch.shaft.landings[layer]
  branch.shaft.landings[layer]=true
  if(!await save(ctx,branch)){
    if(prior===undefined)delete branch.shaft.landings[layer];else branch.shaft.landings[layer]=prior
    return blocked('MINE_CHECKPOINT','踊り場の完成を保存します。','owner_released')
  }
  return {...results.completed('MINE_SHAFT_READY'),serverConfirmed:true}
}

function rungInstalled (ctx, shaft, y) {
  const b = at(ctx, here(shaft.ladder, y))
  return ladder(b) && Number(value(b.properties?.facing_direction)) === shaft.ladder.face && backingAt(ctx, here(shaft.ladder.support, y))
}

const LADDER_LOG_BATCH = 16
function createLadderProgressLog (ctx, shaft, goalY = null) {
  let firstY = null, lastY = null, placed = 0
  const flush = () => {
    if (!placed) return
    const range = firstY === lastY ? `Y${firstY}` : `Y${firstY}→Y${lastY}`
    const goal = Number.isSafeInteger(goalY) ? `・目標Y${goalY}` : ''
    ctx.log?.(`採掘場: 縦坑のはしご設置 (${shaft.ladder.x}, ${shaft.ladder.z}) ${range}（${placed}段${goal}）`, { level: 'INFO', category: 'mining' })
    firstY = null
    lastY = null
    placed = 0
  }
  return {
    record (y) {
      if (Number.isSafeInteger(goalY)) ctx.activity?.(`縦坑のはしごを設置中です。Y${y}の設置を確認しました（目標Y${goalY}）。`)
      if (firstY == null) firstY = y
      lastY = y
      placed++
      if (placed >= LADDER_LOG_BATCH) flush()
    },
    flush
  }
}

async function sealShaftSides (ctx, branch, y) {
  const shaft = branch.plan.shaft
  if (y >= shaft.topY) return filled()
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const side = { x: shaft.ladder.x + dx, y, z: shaft.ladder.z + dz }
    if (side.x === shaft.ladder.support.x && side.z === shaft.ladder.support.z) continue
    if (shaft.landings.some(l => l.clear.some(p => p.x === side.x && p.y === side.y && p.z === side.z))) continue
    const b = at(ctx, side)
    if (b?.known !== true) return observe(ctx, [side], '縦坑の横壁を受信します。')
    if (air(b)) {
      // A side with nothing solid around it cannot be placed: the cell under it first when that one has a face,
      // otherwise it is left open and the rung goes on. Live 2026-12-05 06:08-06:12 JST: the ground beside the shaft
      // top dug away round (15360,73,11502), 「置く面になる受信済みの固いブロックがありません」 every step and the Bot held
      // on the ladder at Y72 under the lost rung Y73, whose own wall had a face above and below.
      const face = sideFace(ctx, side)
      if (face === null) return observe(ctx, around(side).filter(p => at(ctx, p)?.known !== true), '縦坑の横壁のまわりを受信します。')
      if (face === false) {
        const below = { x: side.x, y: side.y - 1, z: side.z }
        if (!air(at(ctx, below)) || sideFace(ctx, below) !== true) { noteOpenSide(ctx, side); continue }
        const under = await fillCell(ctx, branch, below, 'shaft')
        if (!received(under)) return under
      }
      const sealed = await fillCell(ctx, branch, side, 'shaft')
      if (!received(sealed)) return sealed
    }
  }
  return filled()
}

const around = p => [[0, -1, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].map(([dx, dy, dz]) => ({ x: p.x + dx, y: p.y + dy, z: p.z + dz }))
// true: a received solid block touches the cell; false: every neighbour received and none solid; null: not yet known.
function sideFace (ctx, p) {
  let known = true
  for (const q of around(p)) { const b = at(ctx, q); if (solid(b)) return true; if (b?.known !== true) known = false }
  return known ? false : null
}
function noteOpenSide (ctx, side) {
  const line = `採掘場: 縦坑の横壁 (${side.x}, ${side.y}, ${side.z}) は置く面がないため開けたまま、はしごを先に直します`
  if (ctx.shared && ctx.shared.mineOpenSideSaid === line) return
  if (ctx.shared) ctx.shared.mineOpenSideSaid = line
  ctx.log?.(line)
}

async function installRungsUpward (ctx, branch, fromY, toY) {
  const plan = branch.plan, shaft = plan.shaft
  const progressLog = createLadderProgressLog(ctx, shaft, toY)
  try {
    for (let y = fromY; y <= toY; y++) {
      if (!live(ctx)) return stopped()
      const pendingHere = branch.pendingAction?.kind === 'place' && branch.pendingAction.name === 'minecraft:ladder' &&
        branch.pendingAction.position && key(branch.pendingAction.position) === key(here(shaft.ladder, y))
      if (rungInstalled(ctx, shaft, y) && !pendingHere) continue
      if (pendingHere && rungInstalled(ctx, shaft, y)) {
        const reconciled = await rung(ctx, branch, y)
        if (!received(reconciled)) return reconciled
        continue
      }
      let feet = ctx.getFeet()
      if (!feet) return blocked('MINE_POSITION_UNKNOWN', '現在位置を確認します。')
      // If above the unplaced rung (e.g. resumed from surface), climb down as far as installed rungs go.
      // A rung lost in the middle (the rungs below it whole) cannot be climbed down to (live 2026-11-29 12:52-14:12 JST,
      // rung Y65 gone, every climb down to it 「LADDER_TARGET_UNSUPPORTED」 at the entrance for over an hour), nor mended from
      // the rung above: that rung's own plate hides the wall below it (14:27-14:35 JST, 「MINE_FINISH_STAND_UNAVAILABLE」 from
      // Y66). The Bot drops through the one-block gap onto the rung below and mends it from there, as on the way up.
      let fromAbove = false
      if (feet.y > y + 0.6 && y < shaft.topY) {
        let whole = true
        for (let above = y + 1; above <= shaft.topY; above++) if (!rungInstalled(ctx, shaft, above)) { whole = false; break }
        if (whole && rungInstalled(ctx, shaft, y - 1)) {
          const below = centre(here(shaft.ladder, y - 1))
          if (!feetAt(ctx, below)) {
            const held = await climb(ctx, branch, below, { midLadderStop: !solid(at(ctx, here(shaft.ladder, y - 2))), gap: y })
            if (!received(held)) return held
          }
          fromAbove = true
          feet = ctx.getFeet()
        }
      }
      if (!fromAbove && feet.y > y + 0.6 && y < shaft.topY) {
        const moved = await climb(ctx, branch, centre(here(shaft.ladder, y)))
        if (!received(moved)) return moved
        feet = ctx.getFeet()
      }
      // If the rung is above clear upward sight (+2 blocks above feet; +3 clips the ladder plate below),
      // climb onto the highest placed rung and hold with sneak before placing the next rungs.
      if (y > Math.floor(feet.y) + 2) {
        const stopY = Math.min(y - 1, shaft.topY)
        const dest = stopY === shaft.topY ? topStand(plan) : centre(here(shaft.ladder, stopY))
        const climbed = await climb(ctx, branch, dest, { midLadderStop: stopY < shaft.topY })
        if (!received(climbed)) return climbed
        feet = ctx.getFeet()
      }
      const onGround = solid(at(ctx, { x: Math.floor(feet.x), y: Math.floor(feet.y - 0.01), z: Math.floor(feet.z) })) && Math.abs(feet.y - Math.round(feet.y)) <= 0.15
      const sealed = await sealShaftSides(ctx, branch, y)
      if (!received(sealed)) return sealed
      const already = rungInstalled(ctx, shaft, y)
      const made = await rung(ctx, branch, y, { holdSneak: !onGround })
      if (!received(made)) return made
      if (!already && rungInstalled(ctx, shaft, y)) progressLog.record(y)
      noteMineProgress(ctx)
    }
    return filled()
  } finally {
    progressLog.flush()
  }
}

async function repairMissingFromAbove (ctx, branch, openBottomY, missingOpen, progressLog) {
  const shaft = branch.plan.shaft
  const lowestMissing = missingOpen[0], highestMissing = missingOpen[missingOpen.length - 1]
  let feet = ctx.getFeet()
  if (!feet) return blocked('MINE_POSITION_UNKNOWN', '現在位置を確認します。')

  // Case 1: There is an installed rung directly below the lowest missing cell and an installed
  // rung at the Bot's current level. Drop through the verified air gap(s) onto the lower rung
  // (zero fall damage onto a ladder) and install all missing rungs upward from below.
  const startRungY = Math.min(shaft.topY, Math.floor(feet.y + 0.1))
  const gapsBelow = missingOpen.filter(y => y < startRungY)
  if (gapsBelow.length && lowestMissing > openBottomY && rungInstalled(ctx, shaft, lowestMissing - 1) && rungInstalled(ctx, shaft, startRungY)) {
    const landingY = lowestMissing - 1
    const below = centre(here(shaft.ladder, landingY))
    const midLadderStop = !solid(at(ctx, here(shaft.ladder, landingY - 1)))
    if (!feetAt(ctx, below)) {
      const held = await climb(ctx, branch, below, { midLadderStop, gapRungs: gapsBelow })
      if (!received(held)) return held
    }
    progressLog.flush()
    return installRungsUpward(ctx, branch, lowestMissing, shaft.topY)
  }

  // Case 2: Single missing cell immediately below the surface with a solid floor beneath it.
  if (missingOpen.length === 1 && lowestMissing === openBottomY && lowestMissing === shaft.topY - 1 && solid(at(ctx, here(shaft.ladder, lowestMissing - 1)))) {
    const stepped = await walkCell(ctx, branch, centre(here(shaft.ladder, lowestMissing)), 'shaft_descent_entry')
    if (!received(stepped)) return stepped
    progressLog.flush()
    return installRungsUpward(ctx, branch, lowestMissing, shaft.topY)
  }

  // Case 3: Missing rung(s) below the Bot with no installed rung underneath to catch a drop.
  // Install rungs downward one cell at a time, descending onto each newly placed rung so the
  // Bot repairs the gap without falling or stalling above it.
  for (let y = highestMissing; y >= lowestMissing; y--) {
    if (!live(ctx)) return stopped()
    if (rungInstalled(ctx, shaft, y)) continue
    feet = ctx.getFeet()
    if (!feet) return blocked('MINE_POSITION_UNKNOWN', '現在位置を確認します。')
    const standYLevel = Math.min(shaft.topY, y + 1)
    const standPos = standYLevel === shaft.topY ? topStand(branch.plan) : centre(here(shaft.ladder, standYLevel))
    if (Math.abs(feet.y - standYLevel) > 0.6) {
      const moved = await climb(ctx, branch, standPos, { midLadderStop: standYLevel < shaft.topY && !solid(at(ctx, here(shaft.ladder, standYLevel - 1))) })
      if (!received(moved)) return moved
      feet = ctx.getFeet()
    }
    const onGround = solid(at(ctx, { x: Math.floor(feet.x), y: Math.floor(feet.y - 0.01), z: Math.floor(feet.z) })) && Math.abs(feet.y - Math.round(feet.y)) <= 0.15
    const sealed = await sealShaftSides(ctx, branch, y)
    if (!received(sealed)) return sealed
    const already = rungInstalled(ctx, shaft, y)
    const made = await rung(ctx, branch, y, { holdSneak: !onGround })
    if (!received(made)) return made
    if (!already && rungInstalled(ctx, shaft, y)) progressLog.record(y)
    noteMineProgress(ctx)
  }
  progressLog.flush()
  return filled()
}

const DESCENT_LANDING_MS = 2500
const DESCENT_POLL_MS = 50
const DESCENT_SETTLE_Y = 0.05
const DESCENT_CONFIRM_RETRY_MS = 100
const DESCENT_CONFIRM_ATTEMPTS = 8
const DESCENT_UNCONFIRMED_RETRY_MS = 2000

const transientDescentConfirm = out => out?.code === 'MINE_POSITION_UNCONFIRMED' &&
  (!out.detail || /^(?:off |moved |no proof (?:POSITION_NOT_FOUND|POSITION_TIMEOUT|POSITION_VERIFIER_BUSY|-))/.test(String(out.detail)))

async function waitDescentLanding (ctx, targetY, deadline = null) {
  const sleep = ctx.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
  const now = ctx.now ?? Date.now
  const limit = deadline ?? (now() + DESCENT_LANDING_MS)
  let prevY = null
  while (live(ctx) && now() < limit) {
    const feet = ctx.getFeet()
    if (feet && Math.abs(feet.y - targetY) <= DESCENT_SETTLE_Y) {
      if (prevY != null && Math.abs(feet.y - prevY) <= 0.002) return true
      prevY = feet.y
    } else {
      prevY = feet?.y ?? null
    }
    const remaining = limit - now()
    if (remaining <= 0) break
    await sleep(Math.min(DESCENT_POLL_MS, remaining))
  }
  const feet = ctx.getFeet()
  return !!feet && Math.abs(feet.y - targetY) <= DESCENT_SETTLE_Y
}

// Wait for the 1-block shaft descent to settle on the new floor and obtain a server position witness.
// Previously `waitDescentLanding` returned as soon as `|feet.y - targetY| <= 0.15` (still mid-air or on the
// exact tick the landing `player_auth_input` was queued), then called `confirmPosition` once; when the Realm
// server had not yet processed that fall tick, `/testfor` answered `POSITION_NOT_FOUND`, which returned
// `retry: { kind: 'position_changed' }` on the already-landed cell and stalled for LOOK_AGAIN_MS (20s) every
// 1-15 rungs (live 2026-12-06 16:23 JST, shaft (15318,11382)).
async function confirmDescentLanding (ctx, cellPos) {
  const sleep = ctx.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
  const now = ctx.now ?? Date.now
  const to = centre(cellPos)
  const deadline = now() + DESCENT_LANDING_MS
  let last = null
  for (let attempt = 0; attempt < DESCENT_CONFIRM_ATTEMPTS; attempt++) {
    if (!live(ctx)) return stopped()
    await waitDescentLanding(ctx, cellPos.y, deadline)
    if (!live(ctx)) return stopped()
    const landed = await ctx.minePorts.confirmPosition(to)
    if (received(landed)) return landed
    if (!live(ctx) || landed?.status === 'interrupted' || landed?.status === 'cancelled') return landed
    last = landed
    if (!transientDescentConfirm(landed) || now() >= deadline || attempt + 1 >= DESCENT_CONFIRM_ATTEMPTS) break
    const remaining = deadline - now()
    if (remaining <= 0) break
    await sleep(Math.min(DESCENT_CONFIRM_RETRY_MS, remaining))
  }
  if (last?.code === 'MINE_POSITION_UNCONFIRMED') {
    return { ...last, retry: { kind: 'time', ms: DESCENT_UNCONFIRMED_RETRY_MS } }
  }
  return last ?? blocked('MINE_POSITION_UNCONFIRMED', '直下掘り後の着地位置を確認します。', 'time')
}

// The entrance planned out of a hillside (mine-plan.js `entranceDig`, user 2026-12-02 22:57 JST): its rock and soil are
// dug from the top down. Equip a suitable pickaxe when visible targets are held back by the current hand item, and allow
// received safe hillside stands around the entrance (not only the planned columns at `shaft.topY`) that have line of sight
// to a remaining target (live 2026-12-06 14:59 JST: stone at (15319,101,11382) with open air west at 15317..15318 and above
// refused every tick as 「入口の (15319,101,11382) に届く足場がありません。」).
const ENTRANCE_ROUNDS=40
const ENTRANCE_STAND_LIMIT=12
const ENTRANCE_STAND_RADIUS=4
function entranceStands (ctx, shaft, left, feet, triedStands) {
  const world = { getBlock: ctx.getBlock }
  const visibleFrom = (target, stand) => selectVisibleBlockFace({ eye: { x: stand.x, y: stand.y + 1.62, z: stand.z }, target, world, maxReach: 4.5 })
  const plannedCols = [...shaft.columns, shaft.approach, shaft.topLanding, shaft.entryTorch?.position]
    .filter(Boolean).map(p => ({ x: Math.floor(p.x), z: Math.floor(p.z) }))
  const plannedSet = new Set(plannedCols.map(c => `${c.x},${c.z}`))
  const standMap = new Map()
  const addStand = (x, y, z, planned) => {
    const floor = at(ctx, { x, y: y - 1, z })
    if (!solid(floor) || !open(at(ctx, { x, y, z })) || !open(at(ctx, { x, y: y + 1, z }))) return
    const pos = { x: x + 0.5, y: standY(floor, y), z: z + 0.5 }
    const id = `${x},${y},${z}`
    if (triedStands.has(id) || feetAt(ctx, pos)) return
    const sees = left.some(t => !(x === t.x && z === t.z && t.y <= Math.floor(pos.y)) && visibleFrom(t, pos))
    if (!sees && !planned) return
    const existing = standMap.get(id)
    if (!existing || (planned && !existing.planned) || (sees && !existing.sees)) {
      standMap.set(id, { id, pos, planned, sees })
    }
  }
  for (const c of plannedCols) addStand(c.x, shaft.topY, c.z, true)
  const visitedXZ = new Set()
  for (const t of left) {
    for (let dx = -ENTRANCE_STAND_RADIUS; dx <= ENTRANCE_STAND_RADIUS; dx++) {
      for (let dz = -ENTRANCE_STAND_RADIUS; dz <= ENTRANCE_STAND_RADIUS; dz++) {
        if (dx * dx + dz * dz > ENTRANCE_STAND_RADIUS * ENTRANCE_STAND_RADIUS + 1) continue
        const x = t.x + dx, z = t.z + dz, xz = `${x},${z}`
        if (visitedXZ.has(xz)) continue
        visitedXZ.add(xz)
        const planned = plannedSet.has(xz)
        for (let y = shaft.topY - 2; y <= shaft.topY + 3; y++) addStand(x, y, z, planned && y === shaft.topY)
      }
    }
  }
  return [...standMap.values()].sort((a, b) =>
    Number(b.sees) - Number(a.sees) ||
    Number(b.planned) - Number(a.planned) ||
    Math.hypot(a.pos.x - feet.x, a.pos.y - feet.y, a.pos.z - feet.z) - Math.hypot(b.pos.x - feet.x, b.pos.y - feet.y, b.pos.z - feet.z) ||
    Math.hypot(a.pos.x - (left[0].x + 0.5), a.pos.z - (left[0].z + 0.5)) - Math.hypot(b.pos.x - (left[0].x + 0.5), b.pos.z - (left[0].z + 0.5))
  )
}
async function clearEntrance (ctx,branch) {
  const shaft=branch.plan.shaft,cells=shaft.entranceClear,triedStands=new Set()
  const world={getBlock:ctx.getBlock}
  const visibleFrom=(target,feet)=>selectVisibleBlockFace({eye:{x:feet.x,y:feet.y+1.62,z:feet.z},target,world,maxReach:4.5})
  for(let round=0;round<ENTRANCE_ROUNDS;round++){
    if(!live(ctx))return stopped()
    const feet=ctx.getFeet()
    if(!feet)return blocked('MINE_POSITION_UNKNOWN','入口を掘る位置を受信します。','position_changed')
    const unknown=cells.filter(p=>at(ctx,p)?.known!==true)
    if(unknown.length)return observe(ctx,unknown,'入口の掘削範囲を受信します。')
    const left=cells.filter(p=>!open(at(ctx,p))).sort((a,b)=>b.y-a.y || Math.hypot(a.x+0.5-feet.x,a.z+0.5-feet.z)-Math.hypot(b.x+0.5-feet.x,b.z+0.5-feet.z))
    if(!left.length)return {...results.completed('MINE_ENTRANCE_CLEAR'),serverConfirmed:true}
    let target=left.find(p=>ctx.hands?.canMine?.(p))
    if(!target){
      const held=ctx.runtime?.raw?.()?.heldItem ?? null, items=inventory(ctx)?.items ?? []
      const prepare=left.find(p=>{
        const name=at(ctx,p)?.name, tool=name && toolNeeded(name) && digTool(items,name,held)
        return tool && (tool.slot!==held?.slot || tool.name!==held?.name) && visibleFrom(p,feet)
      })
      if(prepare && typeof ctx.hands?.pick==='function' && await ctx.hands.pick(prepare)){
        if(!live(ctx))return stopped()
        target=left.find(p=>ctx.hands?.canMine?.(p))
      }
      if(!target && left.some(p=>toolNeeded(at(ctx,p)?.name)) &&
          left.every(p=>!toolNeeded(at(ctx,p)?.name) || !digTool(items,at(ctx,p).name,held))){
        return blocked('MINE_TOOL_SUPPLY','入口を掘るためのツルハシを補給します。','supplies_changed')
      }
    }
    if(target){
      if(round===0)ctx.log?.(`採掘場: 入口を平らにするため、${left.length} マスの土や石を掘ります`)
      const out=await digCell(ctx,branch,target)
      if(!received(out))return out
      triedStands.clear()
      continue
    }
    const stands=entranceStands(ctx,shaft,left,feet,triedStands)
    if(!stands.length || triedStands.size>=ENTRANCE_STAND_LIMIT){
      const why=ctx.hands?.reason?.(left[0])
      const detail=`入口の (${key(left[0])}) に届く足場がありません${why?`（${why}）`:''}。`
      const sig=`${key(left[0])}:${detail}`
      if(ctx.shared && ctx.shared.mineEntranceRefusedSaid!==sig){
        ctx.shared.mineEntranceRefusedSaid=sig
        ctx.log?.(`採掘場: 入口の (${key(left[0])}) を掘れません（足元 ${feet.x.toFixed(1)},${feet.y.toFixed(1)},${feet.z.toFixed(1)}・足場候補 ${stands.length}・試行 ${triedStands.size}${why?`・理由: ${why}`:''}）`)
      }
      return blocked('MINE_ENTRANCE_DIG_REFUSED',detail,'position_changed')
    }
    triedStands.add(stands[0].id)
    const walked=await walkCell(ctx,branch,stands[0].pos,'shaft_entry')
    if(!received(walked) && !['MINE_WALK_REFUSED','MINE_POSITION_UNCONFIRMED'].includes(walked.code))return walked
  }
  return blocked('MINE_ENTRANCE_DIG_ROUNDS','入口の掘削をいったん区切って再確認します。','position_changed')
}

// Direct-down 1x1 shaft construction:
// 1. Verify enough ladders for every unplaced rung down to target.y are carried.
// 2. Verify received rock (no voids/liquids) down the 1x1 ladder column to target.y - 1.
// 3. Reconcile any pending ladder placement and repair any already-dug unladdered cells
//    before descending further (from below or from above the gap).
// 4. Dig straight down 1x1 (`shaft_descent`), immediately sealing side walls and placing
//    a ladder at each dug cell so no dug shaft cell is left without a ladder.
// 5. Verify all rungs target.y..topY are installed, confirm ladder traversal on newly dug
//    depth, and finish the layer landing.
async function ensureShaft (ctx,branch,layer) {
  noteMineProgress(ctx)
  if(!live(ctx))return stopped()
  const plan=branch.plan,shaft=plan.shaft,target=plan.layers.find(p=>p.id===layer)
  if(!target)return blocked('MINE_LAYER_INVALID','採掘層を確認します。')
  branch.shaft ??= {depth:shaft.topY,landings:{}}
  if(branch.shaft.depth===shaft.topY && !branch.pendingAction &&
    air(at(ctx,here(shaft.ladder,shaft.topY))) && solid(at(ctx,here(shaft.ladder,shaft.topY-1)))){
    const backingPos=here(shaft.ladder.support,shaft.topY), backing=at(ctx,backingPos)
    if(backing?.known===true && (!shaftEntryBackingUsable(backing) || shaftEntryBackingSupportable(p=>at(ctx,p),backingPos)===false)){
      return blocked('MINE_SHAFT_ENTRY_BACKING_BLOCKED','最初のはしごを支える位置を安全に使えません。')
    }
  }
  if(!branch.shaft.entry && shaft.entranceClear?.length){
    const out=await clearEntrance(ctx,branch)
    if(!received(out))return out
  }
  if(!branch.shaft.entry && shaft.entryTorch){
    const to=topStand(plan),moved=await walkCell(ctx,branch,to,'shaft_entry')
    if(!received(moved))return moved
    const p={x:Math.floor(to.x),y:shaft.topY,z:Math.floor(to.z)},out=await action(ctx,branch,{kind:'shaft_entry_finish'},()=>ctx.minePorts.ensureSegment(plan,{id:'shaft:entry',shaft:true,clear:[p,{...p,y:p.y+1}],floor:[],torch:[shaft.entryTorch],lightTargets:[p],stand:to}))
    if(!received(out))return out
    branch.shaft.entry=true
  }

  // A landing already confirmed, with the Bot standing on that layer inside the mine, needs no new look at the column:
  // from the far corridor the column above is not received, and the look walked the Bot back to the shaft and down
  // again every minute (live 2026-11-29 11:54-12:02 JST, 「縦坑を施工します（地形を受信します）」 and 「坑道を施工しています」
  // four times over). The column is looked at again on the way up or down.
  // A suspended corridor dig is the segment's work. Rechecking a worn
  // top rung from the far end of the corridor cannot resolve that dig.
  const dig = branch.pendingAction?.kind === 'dig' && branch.segmentTask?.layer === layer && branch.pendingAction.position
  const inCorridor = dig && Number.isInteger(dig.x) && Number.isInteger(dig.z) &&
    Math.abs(dig.y - target.y) <= 2 && !shaft.columns.some(p => p.x === dig.x && p.z === dig.z)
  if(branch.shaft.landings?.[layer] && (!branch.pendingAction || inCorridor)){
    const feet=ctx.getFeet?.()
    const onLayer=feet && Math.abs(feet.y-target.y)<1.2 && require('./mine-location').insideMine(ctx,branch)
    if(onLayer)return {...results.completed('MINE_SHAFT_READY'),serverConfirmed:true}
  }
  // A new doorway can be ordered at the end of a different corridor.
  // Return via that corridor's floor, including half-height slabs, before
  // attempting to mount the ladder or asking for the whole shaft column.
  if (!branch.shaft.landings?.[layer] && !branch.pendingAction && !branch.segmentTask && !branch.vein) {
    const here = ctx.getFeet?.()
    const landing = here && shaft.landings?.find(l => branch.shaft.landings?.[l.layer] &&
      (Math.abs(here.y - l.y) < 0.15 || Math.abs(here.y - l.stand.y) < 0.15))
    if (landing && Math.abs(Math.floor(here.x) - shaft.ladder.x) + Math.abs(Math.floor(here.z) - shaft.ladder.z) > 1 &&
        require('./mine-location').insideMine(ctx, branch)) {
      ctx.activity?.(`Y${landing.y}の坑道から縦坑の踊り場に戻っています。`)
      const moved = await require('./mine-route').walkLayer(ctx, branch, landing.layer, landing.stand)
      if (!received(moved)) return moved
    }
  }
  // Check missing terrain along the 1x1 column down to target.y - 1.
  const unknownColumn=[]
  for(let y=shaft.topY;y>=target.y-1;y--){
    const p=here(shaft.ladder,y)
    if(at(ctx,p)?.known!==true)unknownColumn.push(p)
  }
  if(unknownColumn.length)return observe(ctx,unknownColumn,'直下掘りする縦坑の地形を受信します。')

  // Check ladder count before digging straight down.
  let missingLadders=0
  for(let y=target.y;y<=shaft.topY;y++)if(!rungInstalled(ctx,shaft,y))missingLadders++
  if(missingLadders>0 && count(ctx,'ladder')<missingLadders){
    wantLadders(branch,p=>at(ctx,p))
    return blocked('MINE_LADDER_SUPPLY',`縦坑に必要なはしごを補給します（${count(ctx,'ladder')}/${missingLadders}）。`,'supplies_changed')
  }

  // Reconcile any already-received pending ladder placement along this shaft before moving.
  const pendingLadderY = branch.pendingAction?.kind === 'place' && branch.pendingAction.name === 'minecraft:ladder' &&
    branch.pendingAction.position && branch.pendingAction.position.x === shaft.ladder.x &&
    branch.pendingAction.position.z === shaft.ladder.z ? branch.pendingAction.position.y : null
  if (pendingLadderY != null && pendingLadderY >= target.y && pendingLadderY <= shaft.topY && rungInstalled(ctx, shaft, pendingLadderY)) {
    const reconciled = await rung(ctx, branch, pendingLadderY)
    if (!received(reconciled)) return reconciled
  }

  const progressLog = createLadderProgressLog(ctx, shaft, target.y)
  let dugAny = false
  try {
    // Install the top surface rung (and its backing) while still standing on the surface,
    // so climbing back out after direct-down digging always has a continuous top rung.
    const pendingTopLadder = branch.pendingAction?.kind === 'place' && branch.pendingAction.name === 'minecraft:ladder' &&
      branch.pendingAction.position && key(branch.pendingAction.position) === key(here(shaft.ladder, shaft.topY))
    if(!rungInstalled(ctx,shaft,shaft.topY) || pendingTopLadder){
      const feet=ctx.getFeet()
      if(pendingTopLadder || feet && Math.abs(feet.y-shaft.topY)<=0.6){
        const alreadyTop=rungInstalled(ctx,shaft,shaft.topY)
        const topRung=await rung(ctx,branch,shaft.topY)
        if(!received(topRung))return topRung
        if(!alreadyTop && rungInstalled(ctx,shaft,shaft.topY))progressLog.record(shaft.topY)
      }
    }

    // Phase 1: Dig straight down 1x1 from the highest remaining solid cell down to target.y,
    // placing each rung immediately as each cell is dug so no dug cell stays unladdered.
    if(!branch.shaft.landings?.[layer]){
      for(let y=shaft.topY-1;y>=target.y;y--){
        const p=here(shaft.ladder,y), below=here(shaft.ladder,y-1)
        if(air(at(ctx,p)) && !rungInstalled(ctx,shaft,y) && air(at(ctx,below)) && shaftLandingHasAnchor(q=>at(ctx,q),below)===false){
          return blocked('MINE_SHAFT_LANDING_UNSUPPORTED','足場を取り付ける面がない空洞のため、直下掘りを中止します。')
        }
      }
    }
    let firstSolidY=null
    for(let y=shaft.topY-1;y>=target.y;y--){
      if(!open(at(ctx,here(shaft.ladder,y)))){firstSolidY=y;break}
    }

    // Before descending further, repair every already-dug cell above firstSolidY that lacks a ladder,
    // whether the Bot is below the gap or above it.
    const openBottomY=firstSolidY!=null ? firstSolidY+1 : target.y
    const missingOpen=[]
    for(let y=openBottomY;y<=shaft.topY;y++){
      if(!rungInstalled(ctx,shaft,y))missingOpen.push(y)
    }
    if(missingOpen.length){
      const lowestMissing=missingOpen[0]
      const feet=ctx.getFeet()
      if(!feet)return blocked('MINE_POSITION_UNKNOWN','現在位置を確認します。')
      if(feet.y<=lowestMissing+0.6){
        progressLog.flush()
        const repaired=await installRungsUpward(ctx,branch,lowestMissing,shaft.topY)
        if(!received(repaired))return repaired
      } else {
        const repaired=await repairMissingFromAbove(ctx,branch,openBottomY,missingOpen,progressLog)
        if(!received(repaired))return repaired
      }
    }

    if(firstSolidY!=null){
      // Verify no void/hazard in the column to dig or the floor below target.y.
      if(!solid(at(ctx,here(shaft.ladder,target.y-1)))){
        return blocked('MINE_SHAFT_LANDING_UNSUPPORTED','目的Y座標の真下に固い床がないため、直下掘りを中止します。')
      }
      for(let y=firstSolidY;y>=target.y;y--){
        const b=at(ctx,here(shaft.ladder,y))
        if(air(b))return blocked('MINE_SHAFT_LANDING_UNSUPPORTED','直下掘りの途中に空洞があるため中止します。')
      }
      // An unladdered air gap above firstSolidY with no anchor is a void below the current depth.
      for(let y=shaft.topY-1;y>firstSolidY;y--){
        const p=here(shaft.ladder,y)
        if(air(at(ctx,p)) && !rungInstalled(ctx,shaft,y) && shaftLandingHasAnchor(q=>at(ctx,q),here(shaft.ladder,y-1))===false){
          return blocked('MINE_SHAFT_LANDING_UNSUPPORTED','足場を取り付ける面がない空洞のため、直下掘りを中止します。')
        }
      }
      const startFeet=centre(here(shaft.ladder,firstSolidY+1))
      const feet=ctx.getFeet()
      if(!feetAt(ctx,startFeet)){
        const moved=Math.abs(feet.y-startFeet.y)>0.6
          ? await climb(ctx,branch,startFeet)
          : await walkCell(ctx,branch,startFeet,'shaft_descent_entry')
        if(!received(moved))return moved
      }
      for(let y=firstSolidY;y>=target.y;y--){
        if(!live(ctx))return stopped()
        const cellPos=here(shaft.ladder,y)
        const dug=await digCell(ctx,branch,cellPos,'shaft_descent')
        if(!received(dug))return dug
        dugAny=true
        const landed=await confirmDescentLanding(ctx,cellPos)
        if(!received(landed))return landed
        branch.shaft.dugDepth=y
        const sealed=await sealShaftSides(ctx,branch,y)
        if(!received(sealed))return sealed
        const already=rungInstalled(ctx,shaft,y)
        const made=await rung(ctx,branch,y)
        if(!received(made))return made
        if(!already && rungInstalled(ctx,shaft,y))progressLog.record(y)
        noteMineProgress(ctx)
      }
      if(!await save(ctx,branch))return blocked('MINE_CHECKPOINT','直下掘りの到達深さを保存します。','owner_released')
    }
  } finally {
    progressLog.flush()
  }

  // Phase 2: Place ladders from bottom (target.y) upward to shaft.topY.
  const laddered = await installRungsUpward(ctx, branch, target.y, shaft.topY)
  if (!received(laddered)) return laddered

  // Verify the newly dug ladder section is actually climbable before committing the new shaft depth
  // (Phase 3 then descends back to target.y on the ladder).
  if (dugAny && branch.shaft.depth > target.y && target.y < shaft.topY) {
    const checkY = Math.min(shaft.topY, target.y + 1)
    const checkDest = checkY === shaft.topY ? topStand(plan) : centre(here(shaft.ladder, checkY))
    const verified = await climb(ctx, branch, checkDest, { midLadderStop: checkY < shaft.topY })
    if (!received(verified)) return verified
  }

  // All rungs from target.y to shaft.topY are confirmed installed.
  if(branch.shaft.depth>target.y){
    const prevDepth=branch.shaft.depth
    branch.shaft.depth=target.y
    if(!await save(ctx,branch)){
      branch.shaft.depth=prevDepth
      return blocked('MINE_CHECKPOINT','縦坑の確認済みの深さを保存します。','owner_released')
    }
    noteMineProgress(ctx)
  }
  if(branch.shaft.landings[layer])return {...results.completed('MINE_SHAFT_READY'),serverConfirmed:true}

  // Phase 3: Descend to target.y (if we climbed up while placing ladders) and finish the landing.
  // When a deeper layer was dug first (e.g. diamond lower Y=-55 before upper Y=16), the ladder column continues
  // below target.y with no solid floor at target.y - 1: descend with midLadderStop so ladderPlan accepts the rung
  // instead of looping on LADDER_TARGET_UNSUPPORTED (live 2026-12-04 21:32-21:49 JST).
  const bottomFeet=centre(here(shaft.ladder,target.y))
  const midStop=!solid(at(ctx,here(shaft.ladder,target.y-1)))
  const feetNow=ctx.getFeet()
  const atBottom=midStop
    ? (!!feetNow && Math.floor(feetNow.x)===shaft.ladder.x && Math.floor(feetNow.z)===shaft.ladder.z && Math.abs(feetNow.y-target.y)<=0.28)
    : feetAt(ctx,bottomFeet)
  // After an upward correction the player can already be holding this
  // very rung (e.g. Y-18.63 on rung -19). Verify the actual pose before
  // digging from it, instead of requesting a fractional ladder descent.
  const onTargetRung = midStop && !atBottom && feetNow && feetNow.y > target.y && feetNow.y <= target.y + 0.45 &&
    Math.hypot(feetNow.x - bottomFeet.x, feetNow.z - bottomFeet.z) <= 0.16 && rungInstalled(ctx, shaft, target.y)
  if (onTargetRung && ctx.minePorts?.confirmPosition) {
    const stand = await walkCell(ctx, branch, feetNow, 'landing_rung')
    if (!received(stand)) return stand
  } else if(!atBottom){
    const down=await climb(ctx,branch,bottomFeet,{midLadderStop:midStop})
    if(!received(down))return down
  }
  return finishLanding(ctx,branch,layer)
}

module.exports = { ensureShaft, finishLanding, fillCell, climb, shaftFinish, topStand, installRungsUpward, rungInstalled }
