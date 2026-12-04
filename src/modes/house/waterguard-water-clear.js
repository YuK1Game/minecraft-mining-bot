'use strict'

// Clear a residual plain-water column (e.g. Bedrock falling water depth 8 left
// at (15339, 81->79, 11518) blocking torch-13) by temporarily plugging from the
// top down with a solid block and mining it back out. Never plugs a blueprint
// waterlogged cell. Only blocks accepted by actions/house-placement.js HOUSE
// and mineable by cut() (cobblestone, cobbled_deepslate, logs) are used.
const PLUG_ITEMS = [
  { native: 'minecraft:cobblestone', item: 'cobblestone' },
  { native: 'minecraft:cobbled_deepslate', item: 'cobbled_deepslate' }
]
const PLUG_LOG = /^minecraft:(?:oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|bamboo|crimson|warped)_(?:log|stem)$/
const MAX_COLUMN_HEIGHT = 4
const DRAIN_WAIT_MS = 1000
const DRAIN_POLL_MS = 100
const key = at => `${at.x},${at.y},${at.z}`
const isPlainWater = block => block?.known === true && Array.isArray(block.extra) && !block.extra.length && /^minecraft:(?:flowing_)?water$/.test(block.name ?? '')

function pickPlugItem (inventory) {
  const items = inventory?.items ?? []
  for (const cand of PLUG_ITEMS) {
    if (items.some(row => row.name === cand.native && row.count > 0)) return cand
  }
  const logRow = items.find(row => row.count > 0 && PLUG_LOG.test(row.name ?? ''))
  if (logRow) return { native: logRow.name, item: logRow.name.replace(/^minecraft:/, '') }
  return null
}

function needsWaterDrain (step, getBlock) {
  if (!step || step.kind !== 'place' || step.intoFlow === true || step.intoWater === true || !Array.isArray(step.expectedCells)) return false
  if (step.expectedCells.length === 1 && step.expectedCells[0].shape === 'full_block' && /^minecraft:(?:cobblestone|cobbled_deepslate)$/.test(step.nativeItem ?? '')) return false
  return step.expectedCells.some(cell => isPlainWater(getBlock(cell.position.x, cell.position.y, cell.position.z)))
}

async function clearWaterColumn (ctx, cellPosition, { origin, options, execute, read, plainAir, plainWater, model, finalOf }) {
  const { getBlock, getInventory } = ctx
  const cancelled = ctx.cancelled ?? (() => false)
  const plug = pickPlugItem(getInventory())
  if (cancelled()) return false
  if (!plug) {
    ctx.log?.(`水守の倉庫: (${cellPosition.x}, ${cellPosition.y}, ${cellPosition.z}) の残水を抜く一時ブロック（丸石など）が手持ちにありません`)
    return false
  }
  const ownPlan = options.prepared ?? model.plan(model.isWaterguardOrigin(origin) ? finalOf(origin) : origin)
  const waterloggedCells = new Set((ownPlan?.cells ?? []).filter(c => c.state?.waterlogged === true).map(c => key(c.position)))
  const column = []
  for (let dy = 0; dy <= MAX_COLUMN_HEIGHT; dy++) {
    const at = { x: cellPosition.x, y: cellPosition.y + dy, z: cellPosition.z }
    if (waterloggedCells.has(key(at)) || !plainWater(read(getBlock, at))) break
    column.push(at)
  }
  if (!column.length) return false
  const pause = ctx.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
  for (const at of column.reverse()) {
    if (cancelled() || plainAir(read(getBlock, cellPosition))) break
    if (!plainWater(read(getBlock, at))) continue
    const currentPlug = pickPlugItem(getInventory())
    if (!currentPlug) break
    ctx.log?.(`水守の倉庫: (${cellPosition.x}, ${cellPosition.y}, ${cellPosition.z}) をふさぐ残水 (${at.x}, ${at.y}, ${at.z}) を一時ブロックで抜きます`)
    const plugStep = {
      id: `drain-plug:${key(at)}`,
      kind: 'place',
      item: currentPlug.item,
      nativeItem: currentPlug.native,
      position: at,
      cells: [at],
      expectedCells: [{ id: `drain-plug:${key(at)}`, position: at, item: currentPlug.item, nativeItem: currentPlug.native, shape: 'full_block', state: {} }],
      intoWater: true,
      dependencies: [],
      origin
    }
    const placed = await execute(ctx, plugStep, { ...options, origin })
    if (cancelled()) return false
    if (placed?.status === 'completed' || read(getBlock, at)?.name === currentPlug.native) {
      await execute(ctx, { id: `drain-clear:${key(at)}`, kind: 'cut', position: at, cells: [at], expectedCells: [], dependencies: [], origin, waterguardOpener: true }, { ...options, origin })
    }
    for (let waited = 0; waited < DRAIN_WAIT_MS && !cancelled() && !plainAir(read(getBlock, cellPosition)); waited += DRAIN_POLL_MS) {
      await pause(DRAIN_POLL_MS)
    }
  }
  return !cancelled() && plainAir(read(getBlock, cellPosition))
}

module.exports = { clearWaterColumn, pickPlugItem, needsWaterDrain }
