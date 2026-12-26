'use strict'

// Exposed valuable ores along the mine's finished corridors are taken and stored in the layer's chest even when nothing
// asks for them now (owner 2026-12-05 07:09 JST: 「レッドストーン、ラピスラズリ、金鉱石も掘ってチェストに格納するように
// してください。基本的にブランチマイニング時に掘れたものはチェストに預け、必要なときに取り出して使うようにして」; and
// again after the diamond armour was done at 08:56 JST with four exposed diamonds left in the walls and floor).
//
// One ore at a time, through the vein's own work (mine-veins.js `workVein`: its pocket, refill and torch/slab put back).
// An ore no stand reaches or the vein refuses is left for this sweep; when none is left the bag's cargo goes into the
// layer's chest and the Bot climbs out. The ores seen then are remembered (`branch.sweepLeft`): only an ore seen for the
// first time later starts another sweep, so the ones left behind never pull the Bot down again.

const { mineSteps, stepCells } = require('./mine-geometry')
const { at, key, count, fillCount, received, save, pending, blocked, live, scope } = require('./mine-common')
const { walkLayer, reachLayer, leaveMine } = require('./mine-route')
const { workVein, restoreVein, sectionOre } = require('./mine-veins')
const { ensureShaft, fillCell } = require('./mine-shaft')
const { depositMine, reachStorage } = require('./mine-stock')
const { insideMine } = require('./mine-location')
const { constructionKeep } = require('./mine-carry')
const { cellRest } = require('../supply-cell-rest')

const VALUABLE = /^(?:lit_)?(?:deepslate_)?(?:lit_)?(gold|diamond|redstone|lapis|emerald)_ore$/
const RESOURCE = { gold: 'raw_gold', diamond: 'diamond', redstone: 'redstone', lapis: 'lapis_lazuli', emerald: 'emerald' }
const bare = name => String(name ?? '').replace(/^minecraft:/, '')
const resourceOf = name => RESOURCE[VALUABLE.exec(bare(name))?.[1]] ?? null
// The ores left are tried again once when the way they are worked changes (2: a torch wall over a floor ore).
const SWEEP_REV = 2
const SCAN_MS = 30000, NEAR_M = 8
// Fill for the pockets and a slab for a floor lifted off an ore, taken from the layer's own chests: the first sweep
// went down with the bag's stone just stored and gave up five of seven ores 「採掘の条件がそろわない」 (live 2026-12-05
// 09:19 JST, cobbled_deepslate 0). An ore still there after TRIES tries is left for this sweep.
const FILL_LOW = 6, FILL_WANT = 16, TRIES = 3
// Beside a corridor's cleared cells: its walls, the row over its ceiling, the floor's row beside it and the cell under
// its floor slab (mine-veins.js `candidates`: wall, ceiling, floorOre and underFloor).
const AROUND = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [1, -1, 0], [-1, -1, 0], [0, -1, 1], [0, -1, -1], [0, -2, 0]]

function finishedSections (branch, layerId) {
  const progress = branch.progress?.[layerId]
  if (!progress?.cursor) return []
  return mineSteps(branch.plan, { layer: layerId }).slice(0, progress.cursor)
    .filter((step, index) => step.kind !== 'storage' && !progress.blocked?.some(span => index >= span.fromCursor && index < span.toCursor))
    .map(step => stepCells(branch.plan, step)).filter(Boolean)
}

// Every received valuable ore touching a finished corridor: [{ x, y, z, name, layer, resource }]. Read again at most
// every SCAN_MS (a layer of a few hundred sections is some ten thousand cells).
function exposedValuables (ctx, branch) {
  const revision = JSON.stringify(Object.entries(branch.progress ?? {}).map(([id, p]) => [id, p?.cursor ?? 0]))
  const cached = ctx.shared?.mineSweepScan, now = ctx.now?.() ?? Date.now()
  if (cached && cached.plan === branch.plan.id && cached.revision === revision && now - cached.at < SCAN_MS) return cached.ores
  const ores = [], seen = new Set()
  for (const layer of branch.plan.layers ?? []) {
    for (const cells of finishedSections(branch, layer.id)) {
      const clear = new Set(cells.clear.map(key))
      for (const c of cells.clear) for (const [dx, dy, dz] of AROUND) {
        const p = { x: c.x + dx, y: c.y + dy, z: c.z + dz }, id = key(p)
        if (seen.has(id) || clear.has(id)) continue
        seen.add(id)
        const b = at(ctx, p)
        if (b?.known !== true || b.protected || b.protectionSource || !VALUABLE.test(bare(b.name))) continue
        ores.push({ ...p, name: b.name, layer: layer.id, resource: resourceOf(b.name) })
      }
    }
  }
  if (ctx.shared) ctx.shared.mineSweepScan = { plan: branch.plan.id, revision, at: now, ores }
  return ores
}

const oreKey = ore => `${key(ore)}:${bare(ore.name).replace(/lit_/g, '')}`

// The sweep's next ore, or null when none is wanted. Never while another order of the mine is open.
function sweepTarget (ctx, branch) {
  const request = branch?.request
  if (!branch?.plan || branch.retiring || request && request.delivered !== true && !request.sweep) return null
  const active = request?.sweep === true && request.delivered !== true
  const seenBefore = new Set(branch.sweepRev === SWEEP_REV ? branch.sweepLeft ?? [] : []), skipped = new Set(active ? request.skipped ?? [] : [])
  const resting = cellRest(ctx.shared, ctx.runtime.raw().dimension, { now: ctx.now, getBlock: ctx.getBlock })
  const ores = exposedValuables(ctx, branch).filter(ore => !skipped.has(oreKey(ore)) && !resting.resting(ore))
  const wanted = active ? ores : ores.filter(ore => !seenBefore.has(oreKey(ore)))
  if (!wanted.length) return null
  const feet = ctx.getFeet(), here = branch.plan.layers.find(layer => feet && Math.abs(feet.y - layer.y) <= 2.5 && insideMine(ctx, branch))?.id
  const distance = ore => feet ? Math.hypot(ore.x + 0.5 - feet.x, ore.y - feet.y, ore.z + 0.5 - feet.z) : 0
  return wanted.sort((a, b) => (a.layer === here ? 0 : 1) - (b.layer === here ? 0 : 1) || distance(a) - distance(b))[0]
}

// The stone of the layer's own rock: deepslate's below y 0.
const layerFill = (branch, layer) => (branch.plan.layers.find(l => l.id === layer)?.y ?? 64) < 0 ? 'cobbled_deepslate' : 'cobblestone'

const said = (ctx, line) => { if (ctx.shared && ctx.shared.mineSweepSaid !== line) { ctx.shared.mineSweepSaid = line; ctx.log?.('採掘場: ' + line) } }

// One step of the sweep. null: nothing to sweep (the caller goes on with its own work).
async function sweepMine (ctx, { prepare, enter } = {}) {
  const branch = ctx.memory?.early?.mine?.branch
  if (!branch?.plan || !ctx.minePorts || ctx.runtime.raw()?.dimension !== 'overworld') return null
  const request = branch.request, active = request?.sweep === true && request.delivered !== true
  if (active && branch.vein) return pending('露出していた鉱石を回収し、埋め戻します。', await workVein(ctx, branch))
  const ore = sweepTarget(ctx, branch)
  if (!ore) return active ? finish(ctx, branch) : null
  if (!active || request.resource !== ore.resource || request.layer !== ore.layer) {
    branch.request = { resource: ore.resource, targetHeld: Number.MAX_SAFE_INTEGER, requester: 'sweep', layer: ore.layer, sweep: true, skipped: active ? request.skipped ?? [] : [] }
    if (!await save(ctx, branch)) return pending('露出した鉱石の回収予定を保存します。', blocked('MINE_CHECKPOINT', '回収予定を保存します。', 'owner_released'))
    if (!active) said(ctx, `坑道に露出した ${bare(ore.name)} (${ore.x},${ore.y},${ore.z}) などを回収し、チェストへ預けます。`)
  }
  const skip = async why => {
    branch.request.skipped = [...new Set([...(branch.request.skipped ?? []), oreKey(ore)])]
    said(ctx, `露出した ${bare(ore.name)} (${ore.x},${ore.y},${ore.z}) は${why}ため、今回は見送ります。`)
    await save(ctx, branch)
    return pending('次の露出した鉱石へ向かいます。', { status: 'partial', code: 'MINE_SWEEP_SKIPPED', serverConfirmed: true })
  }
  const layer = ore.layer
  if (!(insideMine(ctx, branch) && Math.abs((ctx.getFeet()?.y ?? 1e9) - branch.plan.layers.find(l => l.id === layer).y) <= 2.5)) {
    const prepared = await prepare(ctx, branch, layer)
    if (!received(prepared)) return pending('露出した鉱石を回収する前に、採掘場の資材を確かめます。', prepared)
    const entered = await enter(ctx, branch, layer)
    if (!received(entered)) return pending('採掘場へ入ります。', entered)
    const shaft = await ensureShaft(ctx, branch, layer)
    if (!received(shaft)) return pending('縦坑のはしごを確かめます。', shaft)
    const reached = await reachLayer(ctx, branch, layer)
    if (!received(reached)) return pending('露出した鉱石のある層へ下ります。', reached)
  }
  if (fillCount(ctx) < FILL_LOW || count(ctx, 'cobblestone_slab') < 1) {
    const stocked = branch.request.stocked === scope(ctx)
    if (!stocked) {
      const reached = await reachStorage(ctx, branch, layer)
      if (!received(reached)) return pending('埋め戻し用の石を採掘場のチェストへ取りに行きます。', reached)
      const out = await ctx.minePorts.storage.take(branch.plan, { layer, needs: { [layerFill(branch, layer)]: FILL_WANT, cobblestone_slab: 2 } })
      if (!live(ctx)) return pending('埋め戻し用の石を取り出します。', out)
      branch.request.stocked = scope(ctx)
      await save(ctx, branch)
      if (fillCount(ctx) < 2) said(ctx, `埋め戻し用の石がチェストにもありません（${fillCount(ctx)} 個）。`)
    }
  }
  if (fillCount(ctx) < 2) return skip('埋め戻し用の石が足りない')
  const tries = branch.request.tries ??= {}, id = oreKey(ore)
  if ((tries[id] = (tries[id] ?? 0) + 1) > TRIES) return skip(`${TRIES} 回試しても取れない`)
  const sections = finishedSections(branch, layer)
    .map(cells => ({ cells, d: Math.hypot(cells.stand.x - ore.x - 0.5, cells.stand.z - ore.z - 0.5) }))
    .filter(s => s.d <= NEAR_M).sort((a, b) => a.d - b.d).map(s => s.cells)
  const found = sectionOre(ctx, branch, sections, branch.request, { allOres: false })
  if (!found) return skip('掘れる立ち位置が見つからない')
  const walked = await walkLayer(ctx, branch, layer, found.stand)
  if (walked?.code === 'MINE_ROUTE_BLOCKED' && await patchHoles(ctx, branch)) return pending('坑道の床の穴を埋めました。', walked)
  if (!received(walked)) return /^MINE_ROUTE_(?:UNKNOWN|BLOCKED)$/.test(walked?.code ?? '') ? skip('坑道から歩いて行けない') : pending('露出した鉱石の前へ歩きます。', walked)
  const out = await workVein(ctx, branch, found.cells)
  if (out?.code === 'MINE_NO_VEIN') return skip('採掘の条件がそろわない')
  return pending('露出していた鉱石を回収し、埋め戻します。', out)
}

// A hole a vein left in a finished corridor's floor near the Bot (mine-veins.js `restoreVein`, a pocket left open) is
// filled from where it stands, the lowest cell first: the way back to the chests ran over it (live 2026-12-05
// 09:46-09:51 JST, (15340,-56/-57,11526), MINE_ROUTE_BLOCKED 「確認済み坑道だけでは目的の枝へ届きません」).
async function patchHoles (ctx, branch) {
  const feet = ctx.getFeet()
  if (!feet) return 0
  let placed = 0
  for (const layer of branch.plan.layers ?? []) {
    if (Math.abs(feet.y - layer.y) > 2.5) continue
    for (const cells of finishedSections(branch, layer.id)) {
      for (const f of cells.floor ?? []) {
        const q = f.position ?? f
        if (Math.hypot(q.x + 0.5 - feet.x, q.z + 0.5 - feet.z) > 4.5) continue
        const column = [{ ...q, y: q.y - 1 }, q]
        if (at(ctx, q)?.known !== true || at(ctx, q).boundingBox !== 'empty' && !/air$/.test(at(ctx, q).name ?? '')) continue
        for (const p of column) {
          const b = at(ctx, p)
          if (b?.known !== true || !(b.boundingBox === 'empty' || /air$/.test(b.name ?? ''))) continue
          const out = await fillCell(ctx, branch, p, 'sweep_patch')
          if (received(out)) placed++
        }
      }
    }
  }
  if (placed) said(ctx, `坑道の床に開いていた穴を ${placed} マス埋めました。`)
  return placed
}

// Nothing more to take: the vein is closed, the bag's cargo goes into this layer's chest, and the Bot climbs out.
async function finish (ctx, branch) {
  if (branch.vein) { branch.vein.closing = true; return pending('鉱脈を埋め戻します。', await restoreVein(ctx, branch)) }
  const request = branch.request
  if (insideMine(ctx, branch)) {
    await patchHoles(ctx, branch)
    const before = scope(ctx)
    const stored = await depositMine(ctx, branch, request.layer, constructionKeep(ctx, branch, request.layer), { drain: true })
    if (!received(stored) && stored?.code !== 'MINE_CARGO_EMPTY') return pending('回収した鉱石を採掘場のチェストへ預けます。', stored)
    if (!live(ctx, before)) return pending('回収した鉱石を採掘場のチェストへ預けます。', stored)
    await require('./mine-trip-stock').tripStock(ctx, branch, request.layer)
    if (!live(ctx, before)) return pending('チェストと持ち物の受信を確認します。', stored)
    const supply = ctx.shared?.activeSupply
    const cooling = ctx.memory.stage === 'early' && ctx.memory.early.reserveReady && !ctx.memory.early.outfitted &&
      count(ctx, 'water_bucket') > 0 && (supply?.name === 'obsidian' && count(ctx, 'obsidian') < supply.target ||
        ctx.shared?.mineDescent?.since && !count(ctx, 'obsidian'))
    if (!cooling) {
      const left = await leaveMine(ctx, branch)
      if (!received(left)) return pending('採掘場から地上へ戻ります。', left)
    }
  }
  branch.sweepLeft = exposedValuables(ctx, branch).map(oreKey); branch.sweepRev = SWEEP_REV
  request.delivered = true
  if (!await save(ctx, branch)) return pending('回収の完了を保存します。', blocked('MINE_CHECKPOINT', '回収の完了を保存します。', 'owner_released'))
  said(ctx, `露出していた鉱石の回収を終え、チェストへ預けました（掘れる位置にない残り ${branch.sweepLeft.length} 個）。`)
  return pending('露出していた鉱石を回収し、チェストへ預けました。', { status: 'completed', code: 'MINE_SWEEP_DONE', serverConfirmed: true })
}

module.exports = { sweepMine, patchHoles, sweepTarget, exposedValuables, VALUABLE }
