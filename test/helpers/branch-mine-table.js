'use strict'

// Live 2026-12-25 08:40-11:05 JST (plan 3ca68b347d83f0d158a9, Y48): in five of the eight nights the Bot stood in its
// mine for 5 to 9 of the night's 10 minutes. Four began on 「← stone_pickaxe 0/1」 and 「採掘場の入口へ戻り、必要な資材を
// 補給します」: the stone pickaxe for the rock was made only at a table on the surface, and the climb to it is held from
// dusk to morning (mine-night.js). The table now goes into the corridor's wall beside the Bot (mining/mine-table.js).
// Real: the mine's ports (mine-tools.js, mine-supplies.js), createDragonSupplies (its station and table craft), the
// storage ports, the open-stand rule, the controller that brings the Bot into its main. Stand-in: the peer of
// helpers/branch-mine-world.js, and below the table's placement, the crafts and the workstation pickup it answers.
const assert = require('node:assert/strict')
const { createMineWorld } = require('./branch-mine-world')
const { requestMine } = require('../../src/modes/mining/mine-controller')
const { insideMine } = require('../../src/modes/mining/mine-location')
const { classifyMineCell } = require('../../src/modes/mining/mine-geometry')
const { levelOf } = require('../../src/modes/mining/mine-table')
const { createDragonSupplies } = require('../../src/modes/dragon-supplies')

const NIGHT = { overworld: { name: 'minecraft:overworld', source: 'server_sync_world_clocks', time: 3 * 24000 + 15500 } }
const REQUEST = { resource: 'raw_iron', targetHeld: 8 }
const RECIPES = {
  'minecraft:furnace': [{ cobblestone: 8 }, 1, true],
  'minecraft:iron_chestplate': [{ iron_ingot: 8 }, 1, true],
  'minecraft:stone_pickaxe': [{ cobblestone: 3, stick: 2 }, 1, true],
  'minecraft:stone_sword': [{ cobblestone: 2, stick: 1 }, 1, true],
  'minecraft:diamond_sword': [{ diamond: 2, stick: 1 }, 1, true],
  'minecraft:diamond_pickaxe': [{ diamond: 3, stick: 2 }, 1, true],
  'minecraft:cobblestone_slab': [{ cobblestone: 3 }, 6, true],
  'minecraft:cobbled_deepslate_slab': [{ cobbled_deepslate: 3 }, 6, true],
  'minecraft:ladder': [{ stick: 7 }, 3, true],
  'minecraft:chest': [{ oak_planks: 8 }, 1, true],
  'minecraft:stick': [{ oak_planks: 2 }, 4, false],
  'minecraft:torch': [{ charcoal: 1, stick: 1 }, 4, false],
  'minecraft:arrow': [{ flint: 1, feather: 1, stick: 1 }, 4, true],
  'minecraft:oak_planks': [{ oak_log: 1 }, 4, false],
  'minecraft:crafting_table': [{ oak_planks: 4 }, 1, false]
}

// The Bot at the far end of its main (Y66 over the slab floor), every step up to the first branch done.
async function inMain (t) {
  const w = createMineWorld(t)
  for (let i = 0; i < 300 && !((w.branch.progress.upper.cursor ?? 0) >= 4 && insideMine(w.ctx, w.branch)); i++) await requestMine(w.ctx, REQUEST)
  assert.ok(insideMine(w.ctx, w.branch), 'the Bot stands inside the mine')
  assert.equal(classifyMineCell(w.plan, { x: Math.floor(w.feet().x), y: levelOf(w.feet()), z: Math.floor(w.feet().z) }).role, 'main')
  const count = name => w.items.filter(i => i.name === 'minecraft:' + name).reduce((n, i) => n + i.count, 0)
  const set = (name, n) => { for (const row of w.items.filter(i => i.name === 'minecraft:' + name)) row.count = 0; if (n > 0) w.give(name, n) }
  // The peer's answers to the table: a placement of the held block, the crafts in the bag's grid and at an open table,
  // and the pickup of a placed table (player-workstation-runtime.js recoverAt/recoverNearby).
  const ops = w.ctx.operations, placed = [], crafted = [], recovered = []
  let open = null
  const take = (name, n) => {
    for (const row of w.items.filter(i => i.name === 'minecraft:' + name && i.count > 0)) { const k = Math.min(row.count, n); row.count -= k; n -= k; if (!n) return }
    throw Error('missing ' + name)
  }
  ops.crafting.openInventory = async () => { open = { table: false } }
  ops.crafting.craft = async (output, { times = 1 } = {}) => {
    const [base, per, table] = RECIPES[output] ?? []
    let parts = base
    if (output === 'minecraft:stone_pickaxe' && w.ctx.runtime.deepPickRecipe?.() && count('cobblestone') < 3) parts = { cobbled_deepslate: 3, stick: 2 }
    if (output === 'minecraft:furnace' && w.ctx.runtime.deepFurnaceRecipe?.() && count('cobblestone') < 8) parts = { cobbled_deepslate: 8 }
    if (!parts) throw Error('no recipe ' + output)
    if (table && open?.table !== true) throw Error('作業台を開いていません')
    for (let i = 0; i < times; i++) {
      for (const [name, n] of Object.entries(parts)) take(name, n)
      // A tool is its own slot, with its received wear.
      if (/_(?:pickaxe|sword)$/.test(output)) {
        const slot = Array.from({ length: 36 }, (_, k) => k).find(k => !w.items.some(item => item.slot === k && item.count > 0))
        w.items.push({ slot, name: output, count: 1, durabilityKnown: true, durabilityRemaining: 131, durabilityUsed: 0 })
      } else w.give(output.replace('minecraft:', ''), per)
    }
    crafted.push({ output, times, at: open?.at ?? null })
    return { output: { name: output, count: per * times } }
  }
  const close = ops.crafting.closeContainer
  ops.crafting.closeContainer = () => { open = null; close() }
  ops.interactions.openCraftingTable = async at => {
    if (w.getBlock(at.x, at.y, at.z).name !== 'minecraft:crafting_table') throw Error('作業台がありません')
    open = { table: true, at: { ...at } }
  }
  ops.interactions.placeBlock = async ({ position, slot }) => {
    const row = w.items.find(i => i.slot === slot && i.count > 0)
    if (!row) throw Error('no held item')
    row.count--
    w.put(position, row.name.replace('minecraft:', ''))
    placed.push({ ...position, name: row.name })
    return { position: { ...position } }
  }
  const pick = async p => {
    if (w.getBlock(p.x, p.y, p.z).name !== 'minecraft:crafting_table') return { phase: 'deferred', code: 'STATION_NOT_OWNED' }
    w.put(p, 'air'); w.give('crafting_table'); recovered.push({ ...p })
    return { phase: 'completed' }
  }
  ops.playerWorkstations = { recoverAt: pick, recoverNearby: async () => { const out = []; for (const p of placed) if (w.getBlock(p.x, p.y, p.z).name === 'minecraft:crafting_table') out.push(await pick(p)); return out } }
  w.ctx.walk = to => w.ctx.hands.walk(to)
  w.ctx.supplies = createDragonSupplies(w.ctx)
  w.ctx.shared.worldClocks = NIGHT
  return { w, count, set, placed, crafted, recovered }
}

module.exports = { inMain, REQUEST, NIGHT }
