'use strict'

// The dry first home has one wooden door in its east wall. Its return route
// stays in use while the final floor and outer enclosure grow around it.
const model = require('./waterguard-blueprint')
const starter = require('./waterguard-starter-blueprint')
const { low } = require('../low-block')
const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const DELTA = { east: [1, 0], west: [-1, 0], south: [0, 1], north: [0, -1] }
const read = (getBlock, at) => getBlock(at.x, at.y, at.z)
const plainAir = block => block?.known === true && AIR.test(block.name ?? '') && Array.isArray(block.extra) && !block.extra.length
const near = (a, b) => !!a && Math.hypot(a.x - b.x, a.z - b.z) <= 0.65 && Math.abs(a.y - b.y) <= 0.25
const centred = at => ({ x: at.x + 0.5, y: at.y, z: at.z + 0.5 })

function localFeet (origin, feet) {
  if (!origin || !feet) return null
  const x = feet.x - origin.x - 0.5, z = feet.z - origin.z - 0.5
  const p = ({ 0: [x, z], 90: [z, -x], 180: [-x, -z], 270: [-z, x] })[origin.rotation ?? 0]
  return p && { x: p[0] + 0.5, y: feet.y - origin.y, z: p[1] + 0.5 }
}

function inside (origin, feet) {
  const p = localFeet(origin, feet)
  return !!p && p.x >= 1 && p.x < 13 && p.z >= 7 && p.z < 12 && p.y >= 0 && p.y < 4
}

function room (origin, feet) {
  const p = localFeet(origin, feet)
  return !!p && p.x >= 2 && p.x < 12 && p.z >= 8 && p.z < 11 && p.y >= 1 && p.y < 4
}

function layout (origin) {
  const step = starter.plan(origin).placements.find(step => step.expectedCells[0]?.shape === 'door')
  const [dx, dz] = DELTA[step.expectedCells[0].state.closed_plane_side]
  const door = { step, outside: centred({ ...step.position, x: step.position.x + dx, z: step.position.z + dz }),
    inside: centred({ ...step.position, x: step.position.x - dx, z: step.position.z - dz }), buttons: [] }
  return { outer: door, inner: door, approach: door.outside, bottom: door.inside, roof: null, hatch: null, column: null }
}

const entryFloorCells = origin => [[11, 0, 9], [12, 0, 9], [13, 0, 9]].map(at => model.transform(at, origin))

function standKnown (getBlock, feet) {
  const at = { x: Math.floor(feet.x), y: feet.y, z: Math.floor(feet.z) }, floor = read(getBlock, { ...at, y: at.y - 1 })
  return floor?.known === true && floor.boundingBox === 'block' && !low(floor) && plainAir(read(getBlock, at)) && plainAir(read(getBlock, { ...at, y: at.y + 1 }))
}

function entranceStands (getBlock, origin) {
  const door = layout(origin).outer
  return { outside: standKnown(getBlock, door.outside) ? door.outside : null, entry: standKnown(getBlock, door.inside) ? door.inside : null }
}

function doorState (getBlock, step) {
  if (step.cells.every(at => plainAir(read(getBlock, at)))) return 'absent'
  if (!model.standing(step, getBlock)) return 'unknown'
  const property = read(getBlock, step.position).properties?.open_bit, open = property?.value ?? property
  return open === true || open === 1 ? 'open' : open === false || open === 0 ? 'closed' : 'unknown'
}

async function waitFor (test, ctx) {
  const end = ctx.now() + 3000
  for (let tick = 0; tick <= 60 && !ctx.aborted(); tick++) {
    if (test()) return true
    if (ctx.now() >= end) break
    await ctx.sleep(50)
  }
  return !ctx.aborted() && test()
}

async function walkTo (ctx, to) {
  if (ctx.aborted()) return false
  if (near(ctx.getFeet(), to)) return true
  try { return !!await ctx.walk(to) && !ctx.aborted() && near(ctx.getFeet(), to) } catch { return false }
}

async function cross (options) {
  const ctx = { aborted: () => false, now: Date.now, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)), ...options }
  const { origin, direction = 'enter' } = ctx, entering = direction !== 'leave'
  if (!ctx.getFeet() || ctx.aborted()) return false
  if (entering && room(origin, ctx.getFeet())) return true
  if (!entering && !inside(origin, ctx.getFeet())) return true
  const door = layout(origin).outer, from = entering ? door.outside : door.inside, to = entering ? door.inside : door.outside
  if (!standKnown(ctx.getBlock, from) || !standKnown(ctx.getBlock, to) || !await walkTo(ctx, from)) return false
  const state = () => doorState(ctx.getBlock, door.step)
  if (state() === 'absent') return walkTo(ctx, to)
  if (state() === 'unknown' || typeof ctx.useDoor !== 'function') return false
  const toggle = async expected => {
    if (state() === expected) return true
    if (state() === 'unknown' || ctx.aborted()) return false
    try { if (await ctx.useDoor(door.step.position) === false) return false } catch { return false }
    return waitFor(() => state() === expected, ctx)
  }
  if (!await toggle('open')) return false
  let crossed = await walkTo(ctx, to)
  // A movement correction just after the door opens can end the walk
  // on the original step. Recheck the passage before one local retry.
  if (!crossed && !ctx.aborted() && state() === 'open' && near(ctx.getFeet(), from) &&
      standKnown(ctx.getBlock, from) && standKnown(ctx.getBlock, to)) {
    crossed = await walkTo(ctx, to)
  }
  // Also close after a refused walk while still within reach. The sent click
  // alone cannot complete a return or make an open shelter safe again.
  const closed = await toggle('closed')
  if ((!crossed || !closed) && !ctx.aborted()) ctx.log?.(`プレイヤーモード: 木の扉の${!crossed ? '通過' : '閉鎖'}を再確認します（${entering ? '入室' : '退出'}・扉 ${state()}）`)
  return crossed && closed && (entering ? room(origin, ctx.getFeet()) : !inside(origin, ctx.getFeet()))
}

module.exports = { inside, room, layout, entryFloorCells, entranceStands, cross, doorState }
