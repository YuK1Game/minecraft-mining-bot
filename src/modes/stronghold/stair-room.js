'use strict'

const { createBuildWalk } = require('../player-build-walk')
const { stairPoint } = require('./portal-stairs')
const { cell } = require('../dragon-stronghold-navigation')
const { observedScope } = require('../../movement/server-position-verifier')
const { occupied } = require('../mining/mine-carry')
const { SIDE } = require('../discard-dig')
const { count } = require('../dragon-supply-kit')
const ROCK = /^minecraft:(?:stone|granite|andesite|diorite|deepslate|tuff)$/

// A staircase can connect to the surface hundreds of steps away in a
// two-block square. Do not climb out of it to clear a single pack slot.
function localCells (ctx, start) {
  const cells = ctx.cells()
  if (!ctx.memory?.stronghold?.stair || !cells?.entries) return cells
  return new Map([...cells.entries()].filter(([, p]) => Math.abs(p.y - start.y) <= 1))
}

// One short side gallery for an otherwise full bag. Never cut through the
// staircase, an ore, a cave wall, an unobserved cell, or a liquid boundary.
function gallery (ctx, start, target) {
  const plan = ctx.memory?.stronghold?.stair
  const from = cell(start), bag = ctx.runtime.inventory()
  if (!plan || plan.roof || plan.gallery || occupied(bag) !== 36 || count('coal', bag.items) > 0 ||
      plan.top - from.y < 6 || from.y - plan.bottom < 6 || !ctx.hands?.block) return false
  const at = stairPoint(plan, from.y)
  if (at.x !== from.x || at.z !== from.z || target.y !== from.y) return false
  const dx = (target.x - from.x) / SIDE, dz = (target.z - from.z) / SIDE
  if (![dx, dz].every(Number.isInteger) || Math.abs(dx) + Math.abs(dz) !== 1) return false
  const rock = (x, y, z) => {
    const b = ctx.hands.block(x, y, z)
    return b?.known === true && ROCK.test(b.name) && b.boundingBox === 'block' &&
      !b.extra?.length && !b.protected && !b.protectionSource && b.natural !== false
  }
  for (let n = 1; n <= SIDE; n++) {
    const x = from.x + n * dx, z = from.z + n * dz
    if (x >= plan.x && x <= plan.x + 1 && z >= plan.z && z <= plan.z + 1) return false
    for (let dh = -1; dh <= 2; dh++) if (!rock(x, from.y + dh, z)) return false
    for (const y of [from.y, from.y + 1]) {
      if (!rock(x + dz, y, z + dx) || !rock(x - dz, y, z - dx) || !rock(x + dx, y, z + dz)) return false
    }
  }
  return true
}

function sideDig (ctx, start, owner, threatened, safeFeet, checkStand) {
  if (!ctx.memory?.stronghold?.stair || !owner) return null
  return async target => {
    const interrupted = () => ctx.cancelled() || threatened() || ctx.shared.inventoryUncertain ||
      observedScope(ctx.runtime.mineState()) !== owner
    if (interrupted() || !safeFeet() || !gallery(ctx, start, target)) return false
    ctx.memory.stronghold.stair.gallery = { ...target }
    const walk = createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared.playerHouse, log: ctx.log })
    const out = await walk(target, {
      done: p => p.x === target.x && p.y === target.y && p.z === target.z,
      aborted: interrupted, limits: { pad: 0, rise: 0, blocks: 0, allowShaft: false }
    })
    return out?.ok === true && !interrupted() && !!await checkStand()
  }
}

module.exports = { localCells, gallery, sideDig }
