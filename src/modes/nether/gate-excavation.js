'use strict'

const { inPit, exitThreat } = require('../../travel/night-stop')
const { openLid } = require('../../travel/pit-tool')
const { nightPit } = require('../dragon-rest-pit')
const { underCover } = require('../player-surface')
const { air, solid } = require('../mining/mine-common')

function firstFrameOrder (record) {
  const n = record?.nether
  return record?.stage === 'nether' && !!n?.site && !n.homeGate &&
    /^(?:minecraft:)?obsidian$/.test(n.missing?.name ?? '') && n.missing.count > 0
}

// A cut from the mine to a lava pool often ends outside the planned
// corridor. It is still underground. Keep the lid of any actual surface
// pit and never treat the lid itself as the roof of a tunnel.
function undergroundGate (ctx) {
  const early = ctx.memory?.early, feet = ctx.getFeet?.()
  const frame = firstFrameOrder(ctx.memory)
  if (!feet || feet.y >= 0 || !early?.reserveReady || (!frame && (ctx.memory?.stage !== 'early' || early.outfitted)) ||
      ctx.runtime.raw?.()?.dimension !== 'overworld') return false
  const lava = early.mine?.pond?.lava
  const near = lava && Math.hypot(feet.x - lava.x, feet.y - lava.y, feet.z - lava.z) <= 64
  const carried = ctx.runtime.inventory?.()
  const gateLoad = carried?.known && !carried.uncertain && carried.items?.some(i => i.name === 'minecraft:obsidian' && i.count > 0 && i.count < 10) &&
    carried.items.some(i => i.name === 'minecraft:water_bucket' && i.count > 0)
  if (!frame && !near && !gateLoad && ctx.shared.activeSupply?.name !== 'obsidian') return false
  const lid = ctx.shared.travelNight?.cover
  return underCover(ctx.getBlock, { ...feet, y: (inPit(lid, feet) ? lid.y + 1 : feet.y) + 1.62 })
}

async function leaveTunnelPit (ctx) {
  const pit = ctx.shared.travelNight, lid = pit?.cover, feet = ctx.getFeet()
  const wait = reason => ({ phase: 'waiting', reason })
  if (!nightPit(ctx.shared) || !inPit(lid, feet) || !undergroundGate(ctx) || ctx.cancelled()) return null
  const enemies = ctx.runtime.hostiles?.(), bag = ctx.runtime.inventory()
  if (!Array.isArray(enemies) || !bag?.known || bag.uncertain || ctx.shared.inventoryUncertain ||
      !(ctx.runtime.raw()?.health >= 14)) return wait('地下の作業場へ戻る前に周囲と持ち物を確認します。')
  const danger = exitThreat(lid, enemies, ctx.getBlock)
  if (danger) return wait(danger)
  const read = y => ctx.getBlock(lid.x, y, lid.z)
  const y = Math.round(feet.y)
  if (Math.abs(feet.y - y) > 0.05 || !air(read(lid.y + 1)) || !air(read(lid.y + 2))) return wait('地下の通路の足場と頭上を確認しています。')
  if (y < lid.y && !air(read(lid.y))) {
    const top = read(lid.y)
    if (!solid(top) || !/^minecraft:(?:dirt|cobblestone|cobbled_deepslate)$/.test(top.name)) return wait('地下の避難穴のふたを再確認しています。')
    const opened = await openLid(lid, {
      getBlock: ctx.getBlock, items: () => ctx.runtime.inventory()?.items ?? [], hand: () => ctx.runtime.raw()?.heldItem,
      equip: slot => ctx.operations.inventory.equip(slot), start: cells => ctx.operations.mining.start(cells),
      cancelled: ctx.cancelled, sleep: ctx.sleep
    })
    if (!opened.ok || ctx.cancelled() || !air(read(lid.y))) return wait(`地下の避難穴のふたを確認しています（${opened.refused || opened.reason || 'ブロック受信待ち'}）。`)
  }
  if (!air(read(y)) || !air(read(y + 1)) || !air(read(y + 2)) || ctx.cancelled()) return wait('地下の通路への足場を確認しています。')
  const up = await ctx.hands.pillar({ x: lid.x, z: lid.z }, y, { any: true })
  if (up?.ok && !ctx.cancelled() && pit.cover === lid && solid(read(y)) && y === lid.y) {
    Object.assign(pit, { cover: null, reason: null, owner: null, pitTried: 0 })
  }
  return { phase: 'working', reason: '夜間も黒曜石を採掘するため、避難穴から元の坑道へ戻ります。' }
}

module.exports = { undergroundGate, leaveTunnelPit, firstFrameOrder }
