'use strict'

const { at, air, open, wet, solid, standY, centre, key, live, inventory, received, observe, action, feetAt, blocked, stopped, results } = require('./mine-common')
const { mineSteps, stepCells, classifyMineCell } = require('./mine-geometry')
const { FILL_BLOCKS, bottomSlab } = require('./mine-observed')
const SIDES = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]]
const {isMineNaturalBlock}=require('./mine-vein-geometry')
const { supportedGravel } = require('../../common/supported-gravel')
const { selectVisibleBlockFace } = require('../../combat/aim')
const { digTool, toolNeeded } = require('../dig-tool')
const { clearableSitePlant } = require('../../quarry/storage/storage-site-terrain')
const cell = (p, dx, dy, dz) => ({ x: p.x + dx, y: p.y + dy, z: p.z + dz })
// Rounds without a block dug in between.
const EXCAVATE_ROUNDS = 40

function inspectDig (ctx, target, branch = null, kind = null) {
  const block = at(ctx, target)
  if (block?.known !== true) return { unknown: [target] }
  if (open(block)) return { clear: true }
  const ownedSeal = FILL_BLOCKS.includes(block.name) && branch?.temporarySeals?.some(p =>
    key(p) === key(target) && (p.name ?? 'minecraft:cobblestone') === block.name)
  const owned = ownedSeal || branch?.supportFills?.some(p => key(p) === key(target) && p.name === block.name)
  const shaft = branch?.plan?.shaft
  const clearEntryPlant = kind === 'shaft_entry_plant' && [shaft?.topY, (shaft?.topY ?? -999) - 1].includes(target.y) && clearableSitePlant(block) &&
    [shaft.ladder, shaft.ladder.support].some(p => p.x === target.x && p.z === target.z)
  const clearMineGravel = kind === 'corridor' && block.name === 'minecraft:gravel' && block.natural !== false && !block.protected && !block.protectionSource && !block.extra?.length
  const shaftDescent = kind === 'shaft_descent' && shaft?.ladder && target.x === shaft.ladder.x && target.z === shaft.ladder.z
  const gravelStep = p => shaftDescent && supportedGravel(q => at(ctx, q), p)
  // A vein may lift the Bot's own block off an ore (owner 2026-12-05 08:06 JST: the exposed diamonds under a refilled
  // pocket and under a corridor's floor slab are taken too): a fill block, or the floor slab of a finished corridor,
  // that holds nothing back. Every neighbour is received, nothing wet, and any open neighbour is the mine's own
  // corridor, never a cave the block seals.
  // …and a fill block in a planned corridor cell between a walled-in Bot and its corridor (mine-route.js digThroughColumn).
  // …and one standing in a storage room's planned cell, which cannot be skipped as a corridor is: the pillar the Bot once
  // climbed out on crossed a second level's room, MINE_PROTECTED_OR_UNSAFE with no end (live 2027-01-01 12:24 JST,
  // cobbled deepslate (-83, 16..18, 77)).
  const roomFill = kind === 'corridor' && !!branch?.plan && FILL_BLOCKS.includes(block.name) && inRoom(branch.plan, target)
  const lift = !!branch?.plan && (roomFill || (kind === 'vein' || kind === 'mine_route_through') && FILL_BLOCKS.includes(block.name) || kind === 'vein_floor' && bottomSlab(block) && classifyMineCell(branch.plan, target).role === 'floor') &&
    !block.extra?.length && sealsNothing(ctx, branch.plan, target, branch.vein?.opened ?? [], roomFill)
  // A fill block over the way out of a worn shaft top (cobblestone at (15360, 75, 11502), live 2026-12-07 14:54 JST).
  const headFill = kind === 'shaft_head' && FILL_BLOCKS.includes(block.name)
  // A fill or soil block over the mine entrance's own stand (mine-route.js enterMine), never a protected one.
  const entryFill = kind === 'mine_entry_clear' && block.boundingBox === 'block' && (FILL_BLOCKS.includes(block.name) || /(?:^|:)(?:dirt|coarse_dirt|grass_block|podzol|rooted_dirt|mud|cobblestone|stone|andesite|diorite|granite|gravel|sand)$/.test(block.name ?? ''))
  if (block.protected || block.protectionSource || !owned && !lift && !headFill && !entryFill && !isMineNaturalBlock(block) && !clearEntryPlant && !clearMineGravel && !gravelStep(target) || wet(block)) return { code: 'MINE_PROTECTED_OR_UNSAFE', target }
  const neighbours = SIDES.map(([x,y,z]) => cell(target,x,y,z))
  const unknown = neighbours.filter(p => at(ctx, p)?.known !== true)
  if (unknown.length) return { unknown }
  if (neighbours.some(p => wet(at(ctx,p))) || /gravel|sand$/.test(at(ctx,cell(target,0,1,0))?.name ?? '')) return { code: 'MINE_HAZARD', target }
  const below = cell(target, 0, -1, 0)
  if (shaftDescent && !solid(at(ctx, below)) && !gravelStep(below)) return { code: 'MINE_SHAFT_LANDING_UNSUPPORTED', target }
  if (shaftDescent && shaft.ladder.support) {
    const backing = { ...shaft.ladder.support, y: target.y }
    if (at(ctx, backing)?.name === 'minecraft:gravel' && !gravelStep(backing)) return { code: 'MINE_SHAFT_LANDING_UNSUPPORTED', target }
  }
  const feet = ctx.getFeet()
  if (!shaftDescent && feet && Math.floor(feet.x) === target.x && Math.floor(feet.z) === target.z && target.y < feet.y && feet.y - target.y <= 1.05) return { code: 'MINE_OWN_FLOOR', target }
  // 'shaft_head': the block over the head of a Bot clinging to the shaft's top rung (mine-route.js enterMine). From the
  // rung every dig was refused 「通常の地面に静止していることを確認できません。」 (live 2026-12-07 10:17 JST).
  const onLadder = (kind === 'landing' || kind === 'shaft_head' && !!feet && Math.abs(target.x - Math.floor(feet.x)) + Math.abs(target.z - Math.floor(feet.z)) <= 1 && target.y > feet.y) && !!feet &&
    at(ctx, { x: Math.floor(feet.x), y: Math.floor(feet.y + 0.01), z: Math.floor(feet.z) })?.name === 'minecraft:ladder' &&
    !solid(at(ctx, { x: Math.floor(feet.x), y: Math.floor(feet.y - 0.01), z: Math.floor(feet.z) }))
  return { clear: false, ...(lift && kind === 'vein_floor' ? { liftFloor: true } : {}), ...(clearEntryPlant ? { clearEntryPlant: true } : {}), ...(clearMineGravel ? { clearMineGravel: true } : {}), ...(shaftDescent ? { shaftDescent: true } : {}), ...(onLadder ? { onLadder: true } : {}) }
}

// An open neighbour may be the mine's corridor, a torch of it, or a cell this vein itself opened.
// In a storage room the cells kept for its chests and torches are open as well.
const inRoom = (plan, p) => ['storage', 'lighting'].includes(classifyMineCell(plan, p).role)
function sealsNothing (ctx, plan, target, opened = [], room = false) {
  return SIDES.every(([x, y, z]) => {
    const p = cell(target, x, y, z), b = at(ctx, p)
    if (b?.known !== true || wet(b)) return false
    if (solid(b) || bottomSlab(b)) return true
    return open(b) && (classifyMineCell(plan, p).allowedDig === true || room && inRoom(plan, p) || b.name === 'minecraft:torch' || opened.some(q => key(q) === key(p)))
  })
}

function digTarget (target, block, checked) {
  if (checked?.clearEntryPlant) return { ...target, accessPreparation: 'quarry', expectedName: block.name, expectedRuntimeId: block.runtimeId ?? null }
  if (checked?.clearMineGravel) return { ...target, accessPreparation: 'mine_gravel', expectedName: block.name, expectedRuntimeId: block.runtimeId ?? null }
  // The corridor's own floor slab over an ore: the mining check digs no slab on its own (「自動採掘の対象外」 seven times,
  // live 2026-12-05 08:26-08:41 JST), only this one received block.
  if (checked?.liftFloor) return { ...target, accessPreparation: 'mine_floor', expectedName: block.name, expectedRuntimeId: block.runtimeId ?? null }
  if (checked?.shaftDescent) return { ...target, accessPreparation: 'shaft_descent', expectedName: block.name, expectedRuntimeId: block.runtimeId ?? null }
  if (checked?.onLadder) return { ...target, onLadder: true }
  return target
}

async function digCell (ctx, branch, target, kind = 'corridor') {
  if (!live(ctx)) return stopped()
  const checked = inspectDig(ctx, target, branch, kind)
  if (checked.unknown) return observe(ctx, checked.unknown, '坑道の掘削面と周囲の地形を受信します。')
  if (checked.code) return blocked(checked.code, '坑道の予定範囲に掘れない地形があります。', 'position_changed')
  if (checked.clear) return { ...results.completed('MINE_ALREADY_CLEAR'), serverConfirmed: true }
  const block = at(ctx, target)
  const miningTarget = digTarget(target, block, checked)
  const out = await action(ctx, branch, { kind: 'dig', purpose: kind, target: { ...target }, expectedName: block.name },
    () => ctx.minePorts.mine(miningTarget), () => air(at(ctx,target)))
  if (received(out) && Object.isExtensible(branch)) for (const name of ['temporarySeals','supportFills']) if (branch[name]) branch[name]=branch[name].filter(p=>key(p)!==key(target))
  return out
}

async function walkCell (ctx, branch, feet, kind = 'corridor') {
  if (!live(ctx)) return stopped()
  return action(ctx, branch, { kind: 'walk', purpose: kind, target: { ...feet } },
    () => feetAt(ctx,feet) && ctx.minePorts.confirmPosition ? ctx.minePorts.confirmPosition(feet) : ctx.minePorts.walk(feet), () => feetAt(ctx, feet))
}

// A segment is a small permitted volume, not a route to an ore. The first two open cells let the ordinary
// navigator advance to the next face; no unlisted cell can become a shortcut around a refusal.
async function excavateSegment (ctx, branch, step, cells) {
  if (!live(ctx)) return stopped()
  const world = { getBlock: ctx.getBlock }, triedStands = new Set()
  const visibleFrom = (target, feet) => selectVisibleBlockFace({ eye: { ...feet, y: feet.y + 1.62 }, target, world, maxReach: 4.5 })
  let moved = false, rounds = 0
  while (live(ctx)) {
    // Bounded: a round whose awaits all resolve at once never lets the
    // connection's packets or the API in, and the process froze at 100% CPU and 3.5 GB three times (live 2026-11-29
    // 10:26, 10:33, 10:38 JST, each right after 「upper:branch-104-right:27 を掘れません」).
    if (++rounds > EXCAVATE_ROUNDS) {
      ctx.log?.(`採掘場: ${step?.id ?? '?'} の掘削が ${EXCAVATE_ROUNDS} 回で進まないため、いったん区切ります`)
      return blocked('MINE_EXCAVATE_ROUNDS', '坑道の掘削をいったん区切って再確認します。', 'position_changed')
    }
    const feet = ctx.getFeet()
    if (!feet) return blocked('MINE_POSITION_UNKNOWN', '掘削地点の位置を受信します。', 'position_changed')
    const far = p => Math.hypot(p.x + 0.5 - feet.x, p.y - feet.y, p.z + 0.5 - feet.z)
    const remaining = cells.clear.filter(p => !open(at(ctx, p)))
      .sort((a, b) => far(a) - far(b) || b.y - a.y)
    if (!remaining.length) break

    const candidateChecks = new Map()
    const candidates = remaining.filter(p => {
      const checked = inspectDig(ctx, p, branch, 'corridor')
      if (checked.clear === false) { candidateChecks.set(key(p), checked); return true }
      return false
    })
    const previewTarget = p => digTarget(p, at(ctx, p), candidateChecks.get(key(p)))
    // A nearer block can be hidden behind the next visible face. Prefer a
    // face the normal mining preview accepts now and reconsider the rest
    // after the received air update.
    let target = candidates.find(p => ctx.hands.canMine(previewTarget(p)))
    if (!target && candidates.length) {
      // Finishing a previous segment may have left a torch or slab in the
      // hand. Prepare a suitable tool for a visible face, then use the same
      // live preview before sending any mining input.
      const held = ctx.runtime.raw().heldItem, items = inventory(ctx)?.items ?? []
      const prepare = candidates.find(p => {
        const name = at(ctx, p).name, tool = toolNeeded(name) && digTool(items, name, held)
        return tool && (tool.slot !== held?.slot || tool.name !== held?.name) && visibleFrom(p, feet)
      })
      if (prepare && await ctx.hands.pick(prepare)) {
        if (!live(ctx)) return stopped()
        target = candidates.find(p => ctx.hands.canMine(previewTarget(p)))
      }
      // If the last usable pickaxe just broke mid-segment, return MINE_TOOL_SUPPLY immediately
      // instead of walking 6 stands and counting MINE_DIG_REFUSED toward closing the corridor
      // (live 2026-12-04 21:18:30 JST: lower:main:0 deepslate refused 6 stands after pick broke).
      if (!target && candidates.some(p => toolNeeded(at(ctx, p).name)) &&
          candidates.every(p => !toolNeeded(at(ctx, p).name) || !digTool(items, at(ctx, p).name, held))) {
        return blocked('MINE_TOOL_SUPPLY', '採掘に必要なツルハシを補給します。', 'supplies_changed')
      }
    }
    if (target) {
      const mined = await digCell(ctx, branch, target)
      if (!received(mined)) return mined
      // Only a cell received open counts as progress: a dig answered at once with the cell unchanged loops otherwise.
      triedStands.clear(); if (open(at(ctx, target))) rounds = 0
      continue
    }
    if (!candidates.length) return digCell(ctx, branch, remaining[0])

    const standMap = new Map()
    const addStand = p => {
      if (!open(at(ctx, p)) || !open(at(ctx, cell(p, 0, 1, 0))) || !solid(at(ctx, cell(p, 0, -1, 0)))) return
      const s = { ...centre(p), y: standY(at(ctx, cell(p, 0, -1, 0)), p.y) }
      standMap.set(`${p.x},${p.z}`, s)
    }
    for (const p of cells.clear) addStand(p)
    // Include already-confirmed floor cells of this layer (e.g. the prior 8-wide storage slice)
    // within reach of remaining targets so wide rooms are never limited to a single approach column.
    const layerSteps = branch?.plan && step?.layer ? mineSteps(branch.plan, { layer: step.layer }) : []
    const layerY = branch?.plan?.layers?.find(l => l.id === step?.layer)?.y ?? null
    const cursor = branch?.progress?.[step?.layer]?.cursor ?? 0
    for (const prev of layerSteps.slice(0, cursor)) {
      for (const p of stepCells(branch.plan, prev).clear) {
        if ((layerY == null || p.y === layerY) && candidates.some(t => Math.hypot(p.x - t.x, p.z - t.z) <= 5)) addStand(p)
      }
    }
    if (cells.approach) standMap.set(`${Math.floor(cells.approach.x)},${Math.floor(cells.approach.z)}`, cells.approach)
    const stands = [...standMap.values()]
    stands.sort((a, b) => Math.hypot(a.x - feet.x, a.y - feet.y, a.z - feet.z) -
      Math.hypot(b.x - feet.x, b.y - feet.y, b.z - feet.z))
    const stand = stands.find(p => !triedStands.has(key(p)) && !feetAt(ctx, p) && candidates.some(target => {
      const ownFloor = Math.floor(p.x) === target.x && Math.floor(p.z) === target.z && target.y <= Math.floor(p.y)
      return !ownFloor && visibleFrom(target, p)
    }))
    if (!stand || triedStands.size >= 6) {
      // No stand sees a face: said as such, so the controller's hazard rule closes the branch after its tries. The hand's
      // own reason (a slab still held) read as a tool problem, and the branch waited for a move that never came (live
      // 2026-11-29 09:54-10:05 JST, upper:branch-98-right:60, 13 failures, 「適切なツルハシの装備を確認できません」).
      const why = ctx.hands.reason?.(previewTarget(candidates[0]))
      const detail = !stand ? `確認済みの足場から採掘面に届きません${why ? `（${why}）` : ''}` : why ?? '確認済みの足場から採掘面に届きません。'
      const said = ctx.shared && (ctx.shared.mineDigRefusedSaid ??= {})
      const sig = `${step?.id}:${key(candidates[0])}:${detail}`
      if (said && said.sig !== sig) {
        said.sig = sig
        ctx.log?.(`採掘場: ${step?.id ?? '?'} の (${key(candidates[0])}) を掘れません（足元 ${feet.x.toFixed(1)},${feet.y.toFixed(1)},${feet.z.toFixed(1)}・足場候補 ${stands.length}・試行 ${triedStands.size}・理由: ${detail}）`)
      }
      return blocked('MINE_DIG_REFUSED', detail, 'position_changed')
    }
    triedStands.add(key(stand))
    const walked = await walkCell(ctx, branch, stand)
    if (!received(walked)) {
      if (['MINE_WALK_REFUSED', 'MINE_POSITION_UNCONFIRMED'].includes(walked.code) && triedStands.size < 6) continue
      return walked
    }
    moved = true
  }
  if (!live(ctx)) return stopped()
  if (!cells.clear.every(p => open(at(ctx,p)))) return blocked('MINE_CLEAR_UNCONFIRMED', '坑道の空間を再確認します。')
  const finish = await action(ctx,branch,{ kind:'finish',step:step.id },() => ctx.minePorts.ensureSegment(branch.plan,{...cells,id:step.id,layer:step.layer,kind:step.kind}),
    () => cells.clear.every(p => { const b=at(ctx,p); return air(b) || b?.known === true && /(?:torch|ladder)$/.test(b.name ?? '') }))
  if (!received(finish)) return finish
  const walked = await walkCell(ctx,branch,cells.stand)
  if (!received(walked)) return walked
  return { ...results.completed('MINE_SEGMENT_CONFIRMED',{ evidence:{ step:step.id,moved,...(cells.retainedTorchSupport?{retainedTorchSupport:cells.retainedTorchSupport}:{}) } }),serverConfirmed:true,receivedAir:true,walkConfirmed:true,finishConfirmed:true }
}

module.exports = { inspectDig, digCell, walkCell, excavateSegment }
