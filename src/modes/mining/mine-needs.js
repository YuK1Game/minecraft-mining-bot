'use strict'

const {held,slabHeld,solid,air}=require('./mine-observed')
const {commissioningPlan}=require('./mine-commissioning')
// Two stacks: one lasted about one lower branch, and each refill was a climb from Y-45 to a table on the surface (live
// 2026-11-29 07:47, 08:02, 08:09 JST, 「cobblestone_slab 57」 each after a climb).
const SLAB_REFILL = 128

// A short, surveyed iron run can finish on the tools already carried.
// Count the complete remaining sections and leave room for the vein.
// Only the spare workbench and optional refill are waived, never a rung,
// placement, light, or receipt required for the actual work.
function shortIronRun (branch, layer, inventory) {
  const request = branch.request, cursor = branch.progress?.[layer]?.cursor
  if (request?.resource !== 'raw_iron' || request.layer !== layer || !branch.lobbyReady?.[layer] ||
      !Number.isSafeInteger(request.targetHeld) || request.targetHeld <= 0 ||
      !Number.isSafeInteger(cursor) || cursor < 0 || !inventory?.known || inventory.uncertain ||
      request.targetHeld - held(inventory, 'raw_iron') > 3 || held(inventory, 'torch') < 8) return false
  const route = branch.plan.layers.find(l => l.id === layer)?.oreRoute
  const survey = route?.followUps?.at(-1)
  if (!Number.isSafeInteger(survey?.start) || (survey.resource ?? route.resource) !== request.resource || survey.start > cursor + 1) return false
  const { mineSteps, stepCells } = require('./mine-geometry')
  const steps = mineSteps(branch.plan, { layer })
  let lights = 2, slabs = 2, uses = 16
  for (const step of steps.slice(cursor, cursor + 3)) {
    const cells = stepCells(branch.plan, step)
    lights += cells.torch.length
    slabs += cells.floor.length
    uses += cells.clear.length + cells.floor.length
    if (survey.ends?.[step.segmentId] === step.offset) {
      return lights <= held(inventory, 'torch') && slabs <= slabHeld(inventory) &&
        inventory.items.some(i => /^minecraft:(?:stone|iron|diamond|netherite)_pickaxe$/.test(i.name) &&
          i.count > 0 && i.durabilityKnown && i.durabilityRemaining >= uses)
    }
  }
  return false
}

// Use the same upper bound for every planned placement right up to a
// surveyed seam. Count the whole active section and two spare items
// for repairs, even if parts of its floor or lighting already exist.
function seamNeeds (branch, layer) {
  if (branch.request?.resource !== 'diamond' || branch.request.layer !== layer || !branch.lobbyReady?.[layer]) return null
  const end = branch.plan.layers.find(l => l.id === layer)?.lastDiamondStep
  const cursor = branch.progress?.[layer]?.cursor
  if (!end || !Number.isSafeInteger(cursor) || cursor < 0) return null
  const { mineSteps, stepCells } = require('./mine-geometry')
  const steps = mineSteps(branch.plan, { layer })
  const need = { torch: 2, cobblestone_slab: 2 }
  for (let i = cursor; i < steps.length; i++) {
    const cells = stepCells(branch.plan, steps[i])
    need.torch += cells.torch.length
    need.cobblestone_slab += cells.floor.length
    if (need.torch >= 8 && need.cobblestone_slab >= 12) return null
    if (steps[i].id === end) return need
  }
  return null
}

// What the saved record of a mine confirms about work whose cells are not received now. The shaft's depth
// is saved only after the rung at that depth was received (mine-shaft.js, ensureShaft), and a chest pair is
// registered only after its 54 slots were received (mine-storage.js, ensure). A shaft still at its top has
// no confirmed rung. Away from the mine its chunks are not received; reading those cells as "nothing
// installed" asked for every rung and chest again.
// Live 2026-11-23 14:29-14:48 JST, plan 4fdd1ba65ef1daceb473 (shaft Y64-Y32, 33 rungs installed and received):
// in the home and at a tree, 70-80 m away, the planks gathered for the storage room's four chests were made
// into sticks and ladders twice (ladder 26, then 38); the planks reached 32 only after 19 minutes. At 50 m
// GET /blocks returned every cell of the shaft as known:false.
function builtWork (branch) {
  return { shaftDepth: Number.isInteger(branch?.shaft?.depth) ? branch.shaft.depth : null, pairs: Object.keys(branch?.storage?.pairs ?? {}) }
}

// Replenishment and capacity relief share the remaining construction budget:
// storing ladders still needed below would immediately withdraw them again.
// A received cell is read as it is. A cell that is not received is read from `built` (builtWork): installed
// when the saved record confirms it, still to be built otherwise.
// A shaft found broken at the entrance (a rung received as air, LADDER_CONTINUITY_UNCONFIRMED) asks for ladders there;
// away from the mine its cells are not received, the saved depth reads every rung as installed, and the ladder need
// was 0 again. Live 2026-12-09 09:25-09:46 JST, retired mine dc8ed48e reused (15359, 11501): 「planks 0/2 ← log 0/1」
// at the entrance, a 128 m trip for wood, and on arrival the need was gone, so the Bot walked straight back to the
// shaft to receive its terrain, found the rung missing again, and left again: no log in 20 minutes. The ask is kept
// on the branch (wantLadders) and read here while any rung of the shaft is not received, for LADDER_WANT_MS.
const LADDER_WANT_MS = 30 * 60000
function shaftLow (plan, branch) {
  const low = Math.min(...plan.layers.map(p => p.y))
  return Number.isInteger(branch?.shaft?.depth) ? Math.max(low, branch.shaft.depth) : low
}
function wantLadders (branch, getBlock, now = Date.now()) {
  const plan = branch?.plan
  if (!plan?.shaft?.ladder || !Array.isArray(plan.layers) || !Object.isExtensible(branch)) return
  let missing = 0
  for (let y = shaftLow(plan, branch); y <= plan.shaft.topY; y++) {
    const seen = getBlock({ x: plan.shaft.ladder.x, y, z: plan.shaft.ladder.z })
    if (seen?.known === true && seen.name !== 'minecraft:ladder') missing++
  }
  const count = Math.max(1, missing) + 1, last = branch.ladderWant
  branch.ladderWant = { at: now, count: last && now - last.at < LADDER_WANT_MS ? Math.max(last.count, count) : count }
}

// The shaft asked for ladders and the Bot does not carry them: nothing that needs the shaft walks to it first (the stock
// look and the fetch from its rooms). Live 2026-12-09 10:58-11:07 JST: the 128 m trip for wood arrived and the next
// tick walked straight back to the entrance to read the upper room's stock, where the climb asked for ladders again.
function laddersPending (branch, held, now = Date.now()) {
  const want = branch?.ladderWant
  return !!want && Number.isFinite(want.count) && now - want.at < LADDER_WANT_MS && (Number(held) || 0) < want.count
}

function supplyNeeds(plan,layer,{inventory,getBlock,refillCobblestone=false,refillTorches=false,built=null,singleLayer=false,branch=null,request=branch?.request,now=Date.now()}){
  const level=plan.layers.find(p=>p.id===layer),room=plan.storage.find(p=>p.layer===layer)
  if(!level || !room)return null
  const have=name=>held(inventory,name)??0
  let installed=0,unseen=false
  for(let y=level.y;y<=plan.shaft.topY;y++){
    const seen=getBlock({x:plan.shaft.ladder.x,y,z:plan.shaft.ladder.z})
    if(seen?.known!==true)unseen=true
    if(seen?.known===true ? seen.name==='minecraft:ladder' : Number.isInteger(built?.shaftDepth) && built.shaftDepth<plan.shaft.topY && y>=built.shaftDepth)installed++
  }
  const remainingRungs=plan.shaft.topY-level.y+1-installed
  // A spare is useful while installing rungs. A finished ladder does not
  // need another supply trip just to meet a carried reserve.
  let ladders=remainingRungs>0?remainingRungs+1:0
  // Received rungs are read as they are; the ask from the entrance stands only for a shaft not received now.
  const want=branch?.ladderWant
  if(unseen && want && Number.isFinite(want.count) && now-want.at<LADDER_WANT_MS)ladders=Math.max(ladders,want.count)
  const commissioning=commissioningPlan(plan,layer,{branch,request,singleLayer})
  const chests=commissioning.pairs.reduce((sum,pair)=>sum+pair.positions.filter(p=>{
    const block=getBlock(p)
    return block?.known===true ? block.name!=='minecraft:chest' : !built?.pairs?.includes(pair.id)
  }).length,0)
  const deepslate=have('cobbled_deepslate')
  const fillReserve=refillCobblestone || have('cobblestone')+deepslate<32?64:32
  const keptDeepslate=Math.min(deepslate,fillReserve)
  return {ladder:ladders,torch:refillTorches || have('torch')<8?32:8,cobblestone_slab:(slabHeld(inventory)??0)<12?SLAB_REFILL:12,
    cobblestone:fillReserve-keptDeepslate,cobbled_deepslate:keptDeepslate,chest:chests}
}

// Only the initial dry, single-column descent has no corridor to fill or
// pave yet. Recheck every wall and the foot of the shaft on each look.
// Missing terrain, caves and requested refills use the usual full stock.
function firstShaftNeeds (branch, layer, getBlock) {
  const plan = branch?.plan, shaft = plan?.shaft, column = shaft?.ladder
  const landing = shaft?.landings?.find(l => l.layer === layer)
  if (!column || !landing?.floor?.length || plan.layers.length !== 1 || plan.schedule?.[layer] !== 'progressive_v1' ||
      layer !== 'upper' || branch.refillCobblestone || branch.shaft?.landings?.[layer] || branch.segmentTask || branch.vein ||
      ![column.x, column.z, shaft.topY, landing.y].every(Number.isInteger) || landing.y >= shaft.topY) return null
  const block = (dx, y, dz) => getBlock({ x: column.x + dx, y, z: column.z + dz })
  const firm = b => solid(b) && !/gravel|sand$|magma|powder_snow/.test(b.name)
  if (!firm(block(0, landing.y - 1, 0))) return null
  for (let y = shaft.topY; y >= landing.y; y--) {
    const centre = block(0, y, 0)
    if (!firm(centre) && !air(centre) && !(centre?.known && centre.name === 'minecraft:ladder' && !centre.extra?.length)) return null
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const wall = block(dx, y, dz)
      if (firm(wall)) continue
      if (air(wall) && (y === shaft.topY || landing.clear?.some(p => p.y === y && p.x === column.x + dx && p.z === column.z + dz))) continue
      return null
    }
  }
  return { cobblestone: 16, cobblestone_slab: landing.floor.length + 1 }
}

const ladderBatches = (target, current) => Math.min(8, Math.max(0, Math.ceil((target - current) / 3)))

function constructionSupplies(plan, layer, options) {
  const needs = supplyNeeds(plan, layer, options)
  if (!needs) return null
  return { ...needs, cobblestone_slab: SLAB_REFILL, stick: 7 * ladderBatches(needs.ladder, held(options.inventory, 'ladder') ?? 0) }
}

// A mine whose way in was refused (its entrance floor dug away, the shaft short of ladders) twice within ten minutes is
// shut for ten: no trip goes to its rooms meanwhile (the stock fetch, the full bag). The Bot stood at the entrance for
// 74 minutes with a full bag (live 2026-12-10 16:48-18:03 JST), and again 21:15-21:20 JST for the 8 logs in its upper
// room, 「採掘場の入口の床と頭上を再確認します」 MINE_ENTRY_UNREACHABLE, with three deaths in the dug-out hole beside it.
const ENTRY_SHUT=new Set(['MINE_ENTRY_UNREACHABLE','MINE_LADDER_SUPPLY'])
const ENTRY_SHUT_MS=10*60000
// Shut again on the first refusal after a rest, each time longer: 10, 30, 60 minutes. The ten minutes ran out and the
// Bot went straight back to the same dug-out entrance for the logs (live 2026-12-10 22:32 shut, 22:47 「log は採掘場の
// 収納室…取りに下ります」 again). An entry that works opens the mine and starts the steps over.
const ENTRY_SHUT_STEPS=[10*60000,30*60000,60*60000]
// Returns true when this refusal shuts the mine (the second within ten minutes, or the first after a rest).
function noteEntry(mine,result,now=Date.now()){
  if(!mine || !Object.isExtensible(mine))return false
  if(!ENTRY_SHUT.has(result?.code)){if(result?.status==='completed' || result?.serverConfirmed===true)delete mine.entryShut;return false}
  const last=mine.entryShut
  if(last && Number.isFinite(last.until) && now<last.until)return true
  const shuts=last?.shuts??0
  if(last && (shuts>0 || Number.isFinite(last.at) && now-last.at<ENTRY_SHUT_MS)){
    const ms=ENTRY_SHUT_STEPS[Math.min(shuts,ENTRY_SHUT_STEPS.length-1)]
    mine.entryShut={at:now,until:now+ms,code:result.code,shuts:shuts+1}
    return true
  }
  mine.entryShut={at:now,until:null,code:result.code,shuts:0}
  return false
}
function entryShut(mine,now=Date.now()){const shut=mine?.entryShut;return !!shut && Number.isFinite(shut.until) && now<shut.until}

module.exports={noteEntry,entryShut,ENTRY_SHUT,supplyNeeds,seamNeeds,shortIronRun,firstShaftNeeds,wantLadders,laddersPending,LADDER_WANT_MS,constructionSupplies,ladderBatches,builtWork}
