'use strict'

const { DIRECTIONS, mineSteps, stepCells } = require('./mine-geometry')
const {mineWorldScope,sameWorld}=require('./mine-state')
const { atLowLanding } = require('./mine-ladder-entry')

function undergroundCell (branch, feet, block = null) {
  const { plan } = branch
  const x = Math.floor(feet.x), z = Math.floor(feet.z)
  const sameColumn = point => point.x === x && point.z === z
  if (plan.shaft.columns.some(sameColumn)) return true
  const layer = plan.layers.find(({ y }) => Math.abs(feet.y - y) < 0.15 || Math.abs(feet.y - y + 0.5) < 0.15)
  if (!layer) return false
  const landing = plan.shaft.landings.find(landing => landing.layer === layer.id)
  const landingStarted = branch.shaft.landings?.[layer.id] ||
    branch.intent?.kind === 'shaft_landing' && branch.intent.layer === layer.id
  if (landingStarted && landing?.clear.some(sameColumn)) return true
  if (branch.vein?.layer === layer.id && [...(branch.vein.opened ?? []), ...(branch.vein.frontier ?? [])].some(sameColumn)) return true
  const progress = branch.progress?.[layer.id]
  const cursor = progress?.cursor ?? 0
  const steps = mineSteps(plan, { layer: layer.id })
  const active = branch.segmentTask
  const working = active?.layer === layer.id && active.cursor === cursor && active.stepId === steps[cursor]?.id
  const end = cursor + Number(working)
  // A section passed by (blocked) is still the mine where it was opened: the Bot stood in one after its close and,
  // read as outside, tried to climb through the rock for half an hour (live 2026-12-06 07:23-08:05 JST, (15334,15,11505)).
  const opened = () => { const y = layer.y; const cell = c => block?.(x, c, z); return [cell(y), cell(y + 1)].every(b => b?.known === true && /^minecraft:(?:air|cave_air|torch)$/.test(b.name ?? '')) }
  return (columnSteps(plan, layer.id, steps).get(`${x},${z}`) ?? []).some(index =>
    index < end && (!progress?.blocked?.some(span => index >= span.fromCursor && index < span.toCursor) || opened()))
}

// The steps that clear each column of a layer, worked out once per plan. Every look at "inside the mine" built the
// cells of every finished step again (1260 of them on the upper layer), several times a second; the process held the
// event loop and grew to 3.5 GB before it stopped answering (live 2026-11-29 10:26 JST, stalls in stepCells).
const COLUMN_STEPS = new WeakMap()
function columnSteps (plan, layerId, steps) {
  let byLayer = COLUMN_STEPS.get(plan)
  if (!byLayer) { byLayer = new Map(); COLUMN_STEPS.set(plan, byLayer) }
  const cacheKey = `${plan.id}:${layerId}:${steps.length}`, layerKey = cacheKey
  let columns = byLayer.get(layerKey)
  if (!columns) {
    columns = new Map()
    steps.forEach((step, index) => {
      for (const p of stepCells(plan, step).clear) {
        const id = `${p.x},${p.z}`, list = columns.get(id)
        if (!list) columns.set(id, [index])
        else if (list[list.length - 1] !== index) list.push(index)
      }
    })
    byLayer.set(layerKey, columns)
  }
  return columns
}

function veinColumn (ctx, branch, feet) {
  const vein = branch.vein, layer = vein && branch.plan.layers.find(row => row.id === vein.layer)
  if (!feet || !layer) return null
  const x = Math.floor(feet.x), z = Math.floor(feet.z)
  const base = Math.min(...(vein.opened ?? []).filter(p => p.x === x && p.z === z).map(p => p.y))
  if (!Number.isInteger(base) || feet.y < base - 0.15) return null
  if (feet.y <= layer.y + 0.15) return 'pocket'
  // An unrelated cave or corridor higher in the same column must not
  // be mistaken for a way back down to this opening.
  if (Math.abs(feet.y - Math.round(feet.y)) > 0.05 || feet.y - base > 96) return null
  for (let y = base; y < Math.round(feet.y); y++) {
    const block = ctx.getBlock?.(x, y, z)
    if (!block?.known || block.extra?.length || !/^minecraft:(?:cobbled_deepslate|cobblestone|dirt|grass_block)$/.test(block.name)) return null
  }
  return 'pillar'
}

// A durable mine belongs to one world and one bounded footprint. A low Y in
// an outdoor depression is not a reason to dispatch a ladder move either.
function mineLocation(ctx,branch){
  const plan=branch?.plan,feet=ctx.getFeet?.(),raw=ctx.runtime?.mineState?.()??ctx.runtime?.raw?.()
  if(!branch?.shaft || !feet || !sameWorld(plan?.scope,mineWorldScope(raw)))return null
  const direction=DIRECTIONS[plan.site.direction]
  if(!direction)return null
  const dx=feet.x-plan.site.anchor.x,dz=feet.z-plan.site.anchor.z,u=dx*direction.x+dz*direction.z,v=-dx*direction.z+dz*direction.x
  const margin=Math.min(3,plan.vein?.radius??3)+1
  if(u < -margin || u > plan.site.length+margin || v < -margin || v > plan.site.width+margin || feet.y > plan.shaft.topY+1.1)return null
  // The bottom of a vein may be below the last slab. Its exact opened
  // column still belongs to the mine during collection or an interrupted
  // pillar climb. This selects an owner, never a safe floor or a dig.
  if (feet.y < plan.shaft.topY - 1 && veinColumn(ctx, branch, feet)) return { feet, inside: true }
  if(feet.y < plan.shaft.bottomY-0.6)return null
  return { feet, inside: feet.y < plan.shaft.topY - 0.2 && undergroundCell(branch, feet, typeof ctx.getBlock === 'function' ? (x, y, z) => ctx.getBlock(x, y, z) : null) &&
    !atLowLanding(ctx, plan.shaft, feet) }
}
const insideMine=(ctx,branch)=>mineLocation(ctx,branch)?.inside===true
function insideAnyMine (ctx, record = ctx.memory) {
  const mine = record?.early?.mine
  if (insideMine(ctx, mine?.branch)) return true
  const fetched = ctx.shared?.mineFetch?.mine
  if (fetched && fetched !== mine?.branch && insideMine(ctx, fetched)) return true
  return (mine?.sites ?? []).some(site => site && site !== mine?.branch && site !== fetched && insideMine(ctx, site))
}

// Keep the entrance's walk cells and the shaft itself clear of temporary equipment.
function reservedShaftCell (plan, cell) {
  const shaft = plan?.shaft
  if (!shaft) return false
  const sameColumn = position => cell.x === Math.floor(position.x) && cell.z === Math.floor(position.z)
  if (cell.y >= shaft.bottomY - 1 && cell.y <= shaft.topY + 1 && shaft.columns.some(sameColumn)) return true
  return [shaft.approach, shaft.topLanding, shaft.entryTorch?.position].some(position =>
    position && sameColumn(position) && Math.abs(cell.y - position.y) <= 1)
}

module.exports={mineLocation,insideMine,insideAnyMine,reservedShaftCell,veinColumn}
