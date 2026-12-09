'use strict'

// The finished waterguard keeps none of the Bot's temporary blocks (user 2026-12-05 01:26 JST: 「拠点作るための仮ブロック
// が残ってるけど、今後は仮ブロックはすべて撤去する仕様にしてほしい」). The dig-and-stack way stacks dirt to reach the walls,
// the roof and the doors (player-scaffold-ports.js FILL), and dirt stood in the room's aisles and by the ladder after the
// base was complete; the Bot was boxed in on it for forty minutes (live 2026-12-05 00:12-00:53 JST, (15327,79,11511)).
//
// Two sources, the same `cut` step of the build's own levelling (waterguard-place.js), highest first so that no stack is
// left hanging:
// - the scaffold ledger (scaffold-ledger.js): every pillar and floor block the Bot placed on its way, as long as the
//   received block there is still the one it placed, inside the base's surroundings (REACH around the plot);
// - for blocks stacked before the ledger existed: dirt above the floor inside the levelled plot (dx -1..18, dz -1..17).
//   The plot is levelled before anything is built (waterguard-site.js) and the blueprint has no dirt.
// A blueprint cell is never taken, whatever the ledger says.
const model = require('./waterguard-blueprint')

const SCAFFOLD = /^minecraft:(?:dirt|coarse_dirt)$/
const HEIGHT = 10
const key = p => `${p.x},${p.y},${p.z}`

const REACH = 16, BELOW = 8, ABOVE = 24
const step = position => ({ id: `sweep:${key(position)}`, kind: 'cut', position, cells: [position], component: 'site.sweep', stage: 'B4' })
const plugged = (position, getBlock) => holdsWater(position, getBlock) ? { ...step(position), plug: true } : step(position)
const unprotected = block => !block.protected && !block.protectionSource
// A temporary block that holds water back is swapped, not left: beside a water source or a waterlogged wall/stair,
// taking it alone lets the water out of the base's wall (live 2026-12-05 02:35-02:57 JST: dirt (15342,80,11521) against
// the waterlogged porch wall (15341,80,11521) was refused 「対象の隣に液体・落下ブロックなどがあります。」 every ten
// minutes). It is cut as the build's opener cuts (a waterlogged neighbour allowed) and cobblestone, the wall's own
// material, is set into the cell at once (the levelling's `ground` step, which places into flowing water). Coordinator
// for the user, 2026-12-05 03:06 JST: every temporary block goes; one that holds water is replaced by a permanent one.
const WATER = /^minecraft:(?:flowing_)?water$/
const wet = block => block?.known === true && (WATER.test(block.name ?? '') || (block.extra ?? []).some(layer => WATER.test(layer?.name ?? '')))
const SIDES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
// The cut's own exceptions (waterguard-owned-removal.js) stay cuttable: a watered floor slab below, a watered lower slab
// above, a waterlogged stair whose solid back faces the cell. Only a cell an unknown neighbour may also flood is left.
function holdsWater (position, getBlock) {
  const { wateredFloorBelow, wateredCeilingAbove, wateredStairBackBeside } = require('../../actions/waterguard-owned-removal')
  return SIDES.some(([dx, dy, dz]) => {
    const block = getBlock(position.x + dx, position.y + dy, position.z + dz), offset = { x: dx, y: dy, z: dz }
    if (!wet(block)) return false
    return !wateredFloorBelow(offset, block) && !wateredCeilingAbove(offset, block) && !wateredStairBackBeside(offset, block)
  })
}

// The plot's corners (rotated) widened by REACH: the base's surroundings where the Bot's footings are taken back.
function around (origin) {
  const corners = [[-1, -1], [18, -1], [-1, 17], [18, 17]].map(([dx, dz]) => model.transform([dx, 0, dz], origin))
  const xs = corners.map(c => c.x), zs = corners.map(c => c.z)
  return position => position.x >= Math.min(...xs) - REACH && position.x <= Math.max(...xs) + REACH &&
    position.z >= Math.min(...zs) - REACH && position.z <= Math.max(...zs) + REACH &&
    position.y >= origin.y - BELOW && position.y <= origin.y + ABOVE
}

// A footing walled in on all four sides fills a hole in the ground (the climb's pillar up its own shaft, 「土の柱は
// 残します」): taking it digs into the hill for nothing. The sweep walked back into the hill north-east of the house
// for such pillars (15354, 94-109, 11538) and climbed out again, leaving a new one each time (live 2026-12-09
// 14:06-14:24 JST). It leaves the ledger.
const SOLID_SIDE = block => block?.known === true && block.boundingBox === 'block' && !wet(block)
// A side that is itself a recorded footing does not wall it in (a stack two wide stays scaffold).
const walledIn = (position, getBlock, placed = new Set()) => [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([dx, dz]) => {
  const side = { x: position.x + dx, y: position.y, z: position.z + dz }
  return !placed.has(key(side)) && SOLID_SIDE(getBlock(side.x, side.y, side.z))
})

// The base's highest block is BUILT_TOP above its origin, and no footing for it stands higher than one below that: a
// recorded footing above origin + BUILT_TOP + 1 is a climb out of the hill around the base, not the build's. Taking
// one took the Bot into the hill, out of which it climbed on a new pillar higher up, which the next sweep took again:
// stands at Y 88-92, then 96-100, then 24-32 rungs up to Y 123 four times (live 2026-12-09 16:36-16:49 JST,
// (15353-15356, 88-100, 11535-11539), the iron for the helmet waiting in the house chest). Such cells stay recorded.
const BUILT_TOP = 8
// The ledger's cells still standing as placed; a cell that holds something else now leaves the ledger.
function ledgerLeftovers (origin, getBlock, ledger, blueprint) {
  if (!ledger?.cells) return []
  const out = [], entries = [...ledger.cells(around(origin))], placed = new Set(entries.map(entry => key(entry.position)))
  for (const entry of entries) {
    const block = getBlock(entry.position.x, entry.position.y, entry.position.z)
    if (block?.known !== true) continue
    if (block.name !== entry.name || blueprint.has(key(entry.position)) || walledIn(entry.position, getBlock, placed)) { try { ledger.drop(entry.position) } catch {} continue }
    if (entry.position.y > origin.y + BUILT_TOP + 1) continue
    if (unprotected(block)) out.push(plugged(entry.position, getBlock))
  }
  return out
}

// The steps up to the nether gate stay: the gate stands on a ledge beside the base, and taking the pillar the Bot stacked
// to reach it dropped the Bot back below the gate every time it stepped in (live 2026-12-07 19:34-19:35 JST, gate
// (15330,80,11520), pillar under (15330,79,11522): climb, 「仮ブロックを撤去しました」, climb again).
const PORTAL = /^minecraft:(?:nether_)?portal$/
function byGate (position, getBlock) {
  for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) for (let dy = -2; dy <= 6; dy++) {
    const block = getBlock(position.x + dx, position.y + dy, position.z + dz)
    if (block?.known === true && PORTAL.test(block.name ?? '')) return true
  }
  return false
}

function scaffoldLeftovers (origin, getBlock, ledger = null) {
  if (!origin || ![origin.x, origin.y, origin.z].every(Number.isFinite)) return []
  const blueprint = new Set(model.plan(origin).cells.map(cell => key(cell.position)))
  const out = ledgerLeftovers(origin, getBlock, ledger, blueprint).filter(s => !byGate(s.position, getBlock)), seen = new Set(out.map(s => s.id))
  for (let dx = -1; dx <= 18; dx++) for (let dz = -1; dz <= 17; dz++) {
    const column = model.transform([dx, 0, dz], origin)
    for (let y = origin.y + 1; y <= origin.y + HEIGHT; y++) {
      const position = { x: column.x, y, z: column.z }
      if (blueprint.has(key(position))) continue
      const block = getBlock(position.x, y, position.z)
      if (block?.known !== true || !SCAFFOLD.test(block.name ?? '') || !unprotected(block) || seen.has(`sweep:${key(position)}`) || byGate(position, getBlock)) continue
      out.push(plugged(position, getBlock))
    }
  }
  return out.sort((a, b) => b.position.y - a.position.y)
}

// The next leftover to take: the highest, then the nearest; three failed tries rest a cell for RETRY_MS.
const RETRY_MS = 10 * 60000
function nextLeftover (origin, getBlock, feet, failures = {}, now = Date.now(), ledger = null, { plugs = true } = {}) {
  const rested = step => (failures[step.id]?.tries ?? 0) >= 3 && now - (failures[step.id]?.at ?? 0) < RETRY_MS
  const far = s => feet ? Math.hypot(s.position.x + 0.5 - feet.x, s.position.y + 0.5 - feet.y, s.position.z + 0.5 - feet.z) : 0
  return scaffoldLeftovers(origin, getBlock, ledger).filter(step => !rested(step) && (plugs || !step.plug)).sort((a, b) => b.position.y - a.position.y || far(a) - far(b))[0] ?? null
}

// Misses in a row across cells rest the whole sweep: each cell rests only after its own three, so a dozen leftovers
// out of reach held the Bot at home for eight minutes while the expedition waited (live 2026-12-09 12:35-12:43 JST,
// 「施工で積んだ仮ブロックへの足場と視線を確認します」 with NO_BUILD_ROUTE 24 times, stand (15355,87,11538) unreached).
const SWEEP_MISSES = 6
// The sweep's share of the Bot's time at home: SWEEP_BUDGET_MS of every SWEEP_WINDOW_MS, a water plug excepted. Every
// trip home stacks new footings on the dig-and-stack way, and the sweep that took them down one at a time drew the Bot
// from the pond, the chest and the kit back to the hill east of the house again and again while the nether waited
// (live 2026-12-09 16:16-16:26 JST: 「施工で積んだ仮ブロックを撤去しました」 between the pickaxe fetches, then from
// fishing with food 15/32 to (15356, 75, 11537) and 「真上へ掘る途中で止まりました」). What is left waits for the next window.
const SWEEP_BUDGET_MS = 3 * 60000, SWEEP_WINDOW_MS = 15 * 60000
const COBBLE = 'minecraft:cobblestone'
const held = (inventory, name) => (inventory?.items ?? []).filter(item => item?.name === name).reduce((sum, item) => sum + (item.count ?? 0), 0)

// One step of the sweep for the finished base: a cell left open by a swap gets its cobblestone first, then the next
// leftover is cut (and, holding water, swapped). Returns { done, reason, code } or null when nothing is left.
async function sweepOnce (ctx, state, execute, opts) {
  const ledger = ctx.shared?.scaffoldLedger, origin = state.origin, base = { origin, dependencies: [], expectedCells: [], look: null }
  const seal = async position => execute(ctx, { ...base, id: `ground:${key(position)}`, kind: 'ground', item: 'cobblestone', nativeItem: COBBLE, position, cells: [position], component: 'site.sweep', stage: 'B4' }, opts)
  if (state.plugPending) {
    const at = state.plugPending, out = await seal(at)
    if (out?.status === 'completed') { delete state.plugPending; return { done: true, code: 'WATERGUARD_SCAFFOLD_PLUG', reason: `水をせき止めていた仮ブロックの跡 (${at.x}, ${at.y}, ${at.z}) に丸石を置きました。` } }
    return { done: false, code: out?.code ?? 'WATERGUARD_SCAFFOLD_PLUG_BLOCKED', reason: out?.reason ?? `仮ブロックの跡 (${at.x}, ${at.y}, ${at.z}) へ丸石を置き直します。` }
  }
  const clock = typeof ctx.now === 'function' ? ctx.now : Date.now
  if (state.sweepRest != null && clock() - state.sweepRest < RETRY_MS) return null
  if (state.sweepWindow == null || clock() - state.sweepWindow.at >= SWEEP_WINDOW_MS) state.sweepWindow = { at: clock(), spent: 0 }
  if (state.sweepWindow.spent >= SWEEP_BUDGET_MS) return null
  const next = nextLeftover(origin, ctx.getBlock, ctx.getFeet(), state.failures, clock(), ledger, { plugs: held(ctx.getInventory?.(), COBBLE) > 0 })
  if (!next) return null
  const began = clock()
  let out
  try { out = await execute(ctx, { ...next, ...base, ...(next.plug ? { waterguardOpener: true } : {}) }, opts) } finally {
    state.sweepWindow.spent += Math.max(0, clock() - began)
    // One cut can outrun the share (a dig-and-stack way of six minutes, live 2026-12-09 16:49:06 JST, rested only three):
    // the next window then begins a whole window after this one ended.
    if (state.sweepWindow.spent >= SWEEP_BUDGET_MS) {
      ctx.log?.(`プレイヤーモード: 仮ブロックの撤去にこの ${SWEEP_WINDOW_MS / 60000} 分で ${Math.round(state.sweepWindow.spent / 60000)} 分使ったため、残りは ${SWEEP_WINDOW_MS / 60000} 分後にします`)
      state.sweepWindow = { at: clock(), spent: SWEEP_BUDGET_MS }
    }
  }
  if (out?.status !== 'completed') {
    state.failures[next.id] = { tries: Math.min(3, (state.failures[next.id]?.tries ?? 0) + 1), code: out?.code, at: Date.now() }
    state.sweepMisses = (state.sweepMisses ?? 0) + 1
    if (state.sweepMisses >= SWEEP_MISSES) { state.sweepRest = Date.now(); state.sweepMisses = 0 }
    return { done: false, code: out?.code ?? 'WATERGUARD_SCAFFOLD_SWEEP_BLOCKED', reason: out?.reason ?? '施工で積んだ仮ブロックへの足場と視線を確認します。' }
  }
  delete state.failures[next.id]
  delete state.sweepMisses; delete state.sweepRest
  try { ledger?.drop(next.position) } catch { /* read again on the next look */ }
  if (!next.plug) return { done: true, code: 'WATERGUARD_SCAFFOLD_SWEEP', reason: '施工で積んだ仮ブロックを撤去しました。' }
  state.plugPending = { ...next.position }
  const sealed = await seal(next.position)
  if (sealed?.status === 'completed') { delete state.plugPending; return { done: true, code: 'WATERGUARD_SCAFFOLD_PLUG', reason: `水をせき止めていた仮ブロック (${next.position.x}, ${next.position.y}, ${next.position.z}) を丸石に置き換えました。` } }
  return { done: false, code: sealed?.code ?? 'WATERGUARD_SCAFFOLD_PLUG_BLOCKED', reason: sealed?.reason ?? '仮ブロックの跡へ丸石を置き直します。' }
}

module.exports = { sweepOnce, scaffoldLeftovers, nextLeftover, around, holdsWater, SCAFFOLD, RETRY_MS, REACH, SWEEP_MISSES, SWEEP_BUDGET_MS, SWEEP_WINDOW_MS }
