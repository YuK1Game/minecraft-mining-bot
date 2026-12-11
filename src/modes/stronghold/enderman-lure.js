'use strict'

// An enderman in reach of the eyes is drawn to the Bot and struck with the sword.
//
// The stand is a cell under a roof two high with a clear line to the enderman's head: it cannot follow under the
// roof, and the sword reaches it from there. Moved out of dragon-stronghold.js `pearls` unchanged so the nether's
// warped forest (nether/warped-forest.js) hunts the same way; `openField` lets the Bot draw and strike from where it
// stands when no roofed cell sees the enderman (the mouth of a tunnel dug up into the forest has none at first).
const { walkableCells } = require('../player-drops')
const { clearLine } = require('../house/house-steps')
const { cell, center, distance, floor } = require('../dragon-stronghold-navigation')

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const HEAD = 2.55

// → { mob, result }: `mob` the nearest live enderman of the dimension (or null), `result` the step taken (or null).
async function lureEnderman (ctx, { dimension = 'overworld', signal = null, working, range = 40, openField = false } = {}) {
  const { runtime, getBlock, getFeet, hands } = ctx
  const cancelled = ctx.cancelled ?? (() => false)
  const feet = getFeet()
  const all = runtime.host().entities.snapshot({ kind: 'all' })
    .filter(a => a.entityType === 'minecraft:enderman' && a.alive && a.position && a.dimension === dimension)
    .sort((a, b) => distance(a.position, feet) - distance(b.position, feet))
  const nearest = all[0] ?? null
  if (!nearest || distance(nearest.position, feet) >= range) return { mob: nearest, result: null }
  const head = { ...nearest.position, y: nearest.position.y + 2.5 }
  const cells = [...walkableCells({ ...feet, y: feet.y + 1.62 }, getBlock).values()]
  const roofs = cells.filter(p => floor(getBlock(p.x, p.y + 2, p.z)) && clearLine(getBlock, { x: p.x + 0.5, y: p.y + 1.62, z: p.z + 0.5 }, head, cell(head)))
  roofs.sort((a, b) => distance(center(a), nearest.position) - distance(center(b), nearest.position))
  const stand = roofs[0]
  if (stand && distance(center(stand), feet) > 0.45) {
    await hands.walk(center(stand))
    return { mob: nearest, result: working('エンダーマンから身を守れる高さ2の通路へ移動します。') }
  }
  // In the open only one whose head is in clear sight of the eyes is looked at (the nearest such): live 2026-12-11
  // 14:58:35-15:00:58 JST the Bot stared 142 times in 20 s at one 25 m off behind the rock, and none came.
  const eye = { x: feet.x, y: feet.y + 1.62, z: feet.z }
  const inSight = m => { const h = { ...m.position, y: m.position.y + HEAD }; return clearLine(getBlock, eye, h, cell(h)) }
  const mob = stand || distance(nearest.position, feet) <= 2.9 ? nearest : all.find(m => distance(m.position, feet) < range && inSight(m)) ?? null
  if (!mob) return { mob: nearest, result: null }
  if ((stand || openField) && !cancelled()) {
    if (distance(feet, mob.position) <= 2.9) await runtime.expeditionStrike(mob, 'melee', { signal })
    else {
      const input = runtime.dragonItems.input()
      if (!input.stats().target) {
        const started = !input.stats().running
        input.lookAt({ ...mob.position, y: mob.position.y + HEAD })
        if (started) input.start()
        try { for (let n = 0; n < 12 && !cancelled(); n++) await sleep(70) } finally { if (started && !cancelled()) input.stop() }
      }
    }
    return { mob, result: working(stand ? '屋根の下からエンダーマンを誘い、接近した個体を剣で狙います。' : 'エンダーマンを誘い、接近した個体を剣で狙います。') }
  }
  return { mob, result: null }
}

module.exports = { lureEnderman }
