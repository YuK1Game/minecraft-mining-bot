'use strict'

// Gold ore in the wall of the Bot's own nether tunnel is taken on the way.
//
// The nether wants gold boots (piglins leave a gold-shod Bot alone), a pair wears out in a trip or two, and each pair
// was four raw gold from the overworld's mine: about an hour of mining apiece, 250 minutes for one pair on
// 2026-12-09. The tunnel to the fortress runs through netherrack that holds gold ore, two to six nuggets a block,
// and nine nuggets are an ingot (gold-nuggets.js). Only ore that touches the Bot's body cell is taken: beside the
// feet, beside the head, and over the head. Never the floor. A cell with lava or unreceived rock beside it is left,
// so is one with anything but solid rock behind it (a cave behind the ore would open the tunnel to what walks
// there), and each cell is tried once. Inside the rock no piglin sees the gold being taken.
const ORE = 'minecraft:nether_gold_ore'
const NUGGET = 'minecraft:gold_nugget'
const AROUND = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1], [0, 2, 0]]
const KEEP = 200
// Three pairs of boots' worth carried is enough: the rest of the bag is the tunnel's.
const ENOUGH = 108
const SIDES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
const key = p => `${p.x},${p.y},${p.z}`

// Every side of the ore but the Bot's own two cells is solid: taking it leaves the tunnel closed.
function sealed (getBlock, at, p) {
  for (const [dx, dy, dz] of SIDES) {
    const n = { x: p.x + dx, y: p.y + dy, z: p.z + dz }
    if (n.x === at.x && n.z === at.z && (n.y === at.y || n.y === at.y + 1)) continue
    if (getBlock(n.x, n.y, n.z)?.boundingBox !== 'block') return false
  }
  return true
}

function goldBeside (getBlock, at, skipped, cellIssue) {
  for (const [dx, dy, dz] of AROUND) {
    const p = { x: at.x + dx, y: at.y + dy, z: at.z + dz }
    if (getBlock(p.x, p.y, p.z)?.name !== ORE || skipped.has(key(p))) continue
    if (cellIssue(getBlock, p) || !sealed(getBlock, at, p)) { skipped.add(key(p)); continue }
    return p
  }
  return null
}

// One step: a pending result while an ore block beside the Bot is being taken, else null.
async function mineGoldBeside (ctx, plan, at, { cellIssue, pending }) {
  const carried = (ctx.runtime?.inventory?.()?.items ?? []).reduce((sum, item) => sum + (item?.name === NUGGET ? item.count : 0), 0)
  if (carried >= ENOUGH) return null
  const skipped = new Set(plan.goldSkipped ?? [])
  const ore = goldBeside(ctx.getBlock, at, skipped, cellIssue)
  if (ore) skipped.add(key(ore))
  if (ore || skipped.size !== (plan.goldSkipped?.length ?? 0)) plan.goldSkipped = [...skipped].slice(-KEEP)
  if (!ore) return null
  if (!await ctx.hands.pick(ore) || !await ctx.hands.mine(ore)) return null
  plan.goldTaken = (plan.goldTaken ?? 0) + 1
  if (plan.goldTaken === 1 || plan.goldTaken % 8 === 0) ctx.log?.(`プレイヤーモード: 地下通路の壁の金鉱石を掘りました（${ore.x}, ${ore.y}, ${ore.z}・この通路で ${plan.goldTaken} 個目、金塊 ${carried} 個）。次の金のブーツに使います`)
  return pending(`地下通路の壁の金鉱石を掘ります（${ore.x}, ${ore.y}, ${ore.z}）`)
}

module.exports = { goldBeside, mineGoldBeside, ORE, ENOUGH }
