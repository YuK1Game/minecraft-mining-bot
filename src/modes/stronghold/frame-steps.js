'use strict'

const { air, center, cell, dir, distance, flat, frames, read } = require('../dragon-stronghold-navigation')
const { clearLine, stands } = require('../house/house-steps')
const { observedScope } = require('../../movement/server-position-verifier')
const { receipt } = require('./stand-receipt')

const COBBLE = 'minecraft:cobblestone'
const support = b => b?.known === true && b.boundingBox === 'block' && !b.extra?.length && !b.protected && !b.protectionSource &&
  /^minecraft:(?:cobblestone|(?:cracked_|mossy_)?stone_bricks|stonebrick|deepslate|stone)$/.test(b.name)
const shift = (p, dy) => ({ ...p, y: p.y + dy })
const ring = (get, p) => frames(p).every(q => {
  const frame = read(get, q)
  return frame?.known === true && frame.name === 'minecraft:end_portal_frame' &&
    [false, true, 0, 1].includes(frame.properties?.end_portal_eye_bit)
})

// The room floor can be two levels below the frame. Each landing on
// the outside of the ring has a lower step and an open approach. Never
// support a block on a frame, a partial block, or over a lava pocket.
function choices (get, portal, feet, empty, seenFrom, entry = false) {
  if (!ring(get, portal)) return []
  const out = []
  const dry = q => support(read(get, shift(q, -1))) && [0, 1, 2].every(h => air(read(get, shift(q, h))))
  for (const [dx, dz] of dir) for (const sign of [1, -1]) {
    const side = (d, across, dy) => ({ x: portal.x + d * dx + across * sign * dz, y: portal.y + dy, z: portal.z + d * dz + across * sign * dx })
    for (const corner of entry ? [false] : [false, true]) {
      const top = corner ? side(2, 2, 0) : side(3, 0, 0)
      const step = side(3, corner ? 2 : 1, -1)
      const start = [side(4, corner ? 2 : 1, -2), side(3, corner ? 3 : 2, -2)].find(dry)
      if (!start || ![top, step].every(q => [0, 1, 2].every(h => air(read(get, shift(q, h)))))) continue
      const base = shift(top, -2), rise = shift(top, -1), lower = shift(step, -1)
      if (![shift(base, -1), shift(lower, -1)].every(q => support(read(get, q)))) continue
      const blocks = [base, lower, rise]
      if (!blocks.every(q => air(read(get, q)) || support(read(get, q)))) continue
      if (support(read(get, rise)) && !support(read(get, base))) continue
      const cuts = blocks.filter(q => air(read(get, q)))
      const seen = entry ? 1 : empty.filter(f => seenFrom(f, shift(center(top), 1.62))).length
      if (!seen) continue
      const cost = distance(feet, center(top)) + cuts.length * 2 - seen * 3 + (corner ? 2 : 0)
      out.push({ start, top, step, blocks: cuts, cost })
    }
  }
  return out.sort((a, b) => a.cost - b.cost)
}

async function frameSteps (ctx, s, ports, empty, seenFrom, entry = false) {
  const { runtime, getBlock, hands, getFeet, cancelled } = ctx
  const p = s.portal, feet = getFeet(), scope = observedScope(runtime.mineState?.())
  if (!s.spawnAt || !s.bed || !s.stair?.entered || (!entry && !empty.length) || !feet || !scope || !runtime.mineConfirmPosition ||
      distance(feet, center(p)) > 12 || !ports.place || !hands.walk) return null
  const live = () => !cancelled() && !ctx.shared.inventoryUncertain && !runtime.combatOwns?.() &&
    runtime.raw()?.dimension === 'overworld' && observedScope(runtime.mineState()) === scope && ring(getBlock, p) &&
    (!entry || s.prepared && require('../dragon-stronghold-navigation').active(getBlock, p))
  const plans = choices(getBlock, p, feet, empty, seenFrom, entry)
  if (!live() || !plans.length) return null
  const plan = plans[0], position = plan.blocks[0]
  if (!position) {
    for (const q of [plan.top, plan.step, plan.start]) {
      if (!live() || distance(getFeet(), center(q)) < 0.36) continue
      if (await hands.walk(center(q))) return 'ポータル枠の上面が見える足場へ上がります。'
    }
    return '枠の外の段への移動を確認しています。' + String(hands.why?.() ?? '').slice(0, 100)
  }
  const amount = () => {
    const bag = runtime.inventory()
    return bag?.known === true && !bag.uncertain ? bag.items.reduce((n, i) => n + (i.name === COBBLE ? i.count : 0), 0) : null
  }
  const before = amount()
  if (!(before >= 32 + plan.blocks.length)) return null
  const clicked = shift(position, -1)
  const request = { position, clicked, face: 1 }
  const canPlace = at => {
    if (!at || flat(at, center(position)) < 0.92 || !support(read(getBlock, clicked)) || !air(read(getBlock, position))) return false
    const eye = shift(at, 1.62), point = center(position)
    return eye.y > point.y && distance(eye, point) < 4.2 && clearLine(getBlock, eye, point, clicked)
  }
  if (!canPlace(getFeet())) {
    const options = [center(plan.start), ...stands(getBlock, request, request, getFeet())].filter(at =>
      flat(at, center(p)) >= 2.8 && support(read(getBlock, shift(cell(at), -1))) && canPlace(at))
    for (const at of options.slice(0, 5)) {
      if (!live()) return null
      if (await hands.walk(at) && canPlace(getFeet())) break
    }
  }
  if (!live() || !canPlace(getFeet())) return 'ポータルの外側で段を置ける足元を確かめます。'
  const proof = await receipt(ctx, scope, { radius: 0.14, operationId: 'stronghold_frame_step' })
  if (!live() || !proof?.valid() || !canPlace(getFeet()) || amount() !== before) return 'ポータル脇の足元を照合します。'
  const done = await ports.place(COBBLE, request)
  const actual = read(getBlock, position)
  if (live() && done && actual?.known && actual.name === COBBLE && amount() === before - 1) return `ポータルの外側に丸石の段を設置しました（${position.x}, ${position.y}, ${position.z}）。`
  return '枠の外の段と丸石の消費を照合しています。' + String(ports.why?.() ?? '').slice(0, 100)
}

module.exports = { frameSteps, choices }
