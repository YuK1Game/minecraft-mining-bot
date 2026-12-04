'use strict'

// Water exit onto a one-block ledge (2026-11-14, live at spawn: the bot bobbed
// in a water corner next to a dry ledge one block above the surface and every
// ordinary plan ended in "replan" after a server correction). Bedrock lifts a
// swimmer onto the ledge while forward and jump stay held against it, so this
// is a finite tape of exactly that input:
// - only toward a ledge whose standing cell and the two cells above it are
//   received terrain (known:true) and passable, on a received solid floor;
// - the physics tape must end standing on that cell, out of water, within
//   MAX_TICKS; nothing is sent beyond the tape;
// - arrival is judged from the server's received position by the caller.

const swim = require('./water-swim')
const corner = require('./water-corner')

const copy = value => structuredClone(value)
const cloneState = state => ({ ...state, position: { ...state.position }, velocity: { ...state.velocity }, ...(state.controls ? { controls: { ...state.controls } } : {}) })
const point = value => ({ x: value.x, y: value.y, z: value.z })
// Live 2026-11-14 20:00: in a lake the shore was three blocks away and no
// adjacent ledge existed; the tape may swim up to six blocks toward a ledge.
const MAX_TICKS = 120
const VIA_TICKS = 200
const MAX_REACH = 6
const MAX_DEPTH = 8
const HAZARD = /lava|fire|magma|cactus|campfire|powder_snow|cobweb|wither_rose|dripstone/

function ledgeCellsKnown (physics, cell) {
  try {
    const floor = physics.blockAt({ x: cell.x, y: cell.y - 1, z: cell.z })
    if (floor?.known === false || !Array.isArray(floor?.shapes) || !floor.shapes.length || HAZARD.test(floor.name ?? '')) return false
    for (const dy of [0, 1]) {
      const b = physics.blockAt({ x: cell.x, y: cell.y + dy, z: cell.z })
      if (!b || b.known === false || !Array.isArray(b.shapes) || b.shapes.length || /water|lava/.test(b.name ?? '') || HAZARD.test(b.name ?? '')) return false
    }
    // Head room above the swimmer at the start is checked by the physics tape.
    return true
  } catch { return false }
}

function * planWaterExitSteps ({ physics, initial, target, control = null }) {
  const empty = reason => ({ ready: false, reason, waypoints: [], predictionOnly: true, serverConfirmed: false })
  // Bobbing at the surface counts: the feet cell or the one below is water.
  const wet = p => { try { const b = physics.blockAt({ x: Math.floor(p.x), y: Math.floor(p.y + 1e-6), z: Math.floor(p.z) }), u = physics.blockAt({ x: Math.floor(p.x), y: Math.floor(p.y + 1e-6) - 1, z: Math.floor(p.z) }); return /water/.test(b?.name ?? '') || /water/.test(u?.name ?? '') } catch { return false } }
  if (!initial?.isInWater && !(initial?.position && wet(initial.position))) return empty('Water exit starts only in water')
  if (!target || ![target.x, target.y, target.z].every(Number.isFinite)) return empty('Water exit needs an exact ledge cell')
  // A water cell as the target is a swim across open water toward a far shore (water-swim.js).
  if (swim.target(physics, target)) return yield * swim.planSteps({ physics, initial, target, control })
  const cell = { x: Math.floor(target.x), y: Math.round(target.y), z: Math.floor(target.z) }
  const feet = initial.position
  // The rise is measured from the water surface above a sunken body (live
  // 2026-11-18 16:44 JST: feet on the lake bottom at y=61, the top water block
  // at y=62, the shore a standing cell at y=63; forward+jump first swims up).
  const column = y => { try { return /water/.test(physics.blockAt({ x: Math.floor(feet.x), y, z: Math.floor(feet.z) })?.name ?? '') } catch { return false } }
  let top = Math.floor(feet.y + 1e-6)
  if (!column(top)) top -= 1
  for (let i = 0; i < MAX_DEPTH && column(top + 1); i++) top += 1
  const from = Math.max(feet.y, top)
  if (Math.hypot(cell.x + 0.5 - feet.x, cell.z + 0.5 - feet.z) > MAX_REACH || cell.y - from > 1.6 || cell.y - feet.y < -0.6) return empty('Water exit reaches only a ledge within six blocks, at most one block up')
  if (!ledgeCellsKnown(physics, cell)) return empty('Water exit ledge, its floor and head room must be received and passable')
  const centre = { x: cell.x + 0.5, z: cell.z + 0.5 }
  const straight = Math.atan2(-(centre.x - feet.x), centre.z - feet.z) * 180 / Math.PI
  // The straight heading first; then around a corner, through each water cell beside the ledge (water-corner.js).
  const tapes = [{ yaw: () => straight, ticks: MAX_TICKS, waterExit: { yaw: straight } }]
  for (const via of corner.sides(physics, cell, top, feet)) tapes.push({ yaw: p => corner.aim(p, via, centre), ticks: VIA_TICKS, waterExit: { yaw: straight, via } })
  let unknown = null, lava = false
  for (const tape of tapes) {
    let predicted = cloneState(initial)
    const frames = []
    let anchor = predicted.position, stillTicks = 0
    try {
      for (let tick = 0; tick < tape.ticks; tick++) {
        if (control?.shouldYield()) yield
        const controls = { forward: true, jump: true }
        predicted = physics.step({ ...predicted, yaw: tape.yaw(predicted.position), pitch: 0 }, controls)
        frames.push({ controls, state: cloneState(predicted) })
        if (predicted.isInLava) { lava ||= tape === tapes[0]; break }
        const p = predicted.position
        if (predicted.onGround && !predicted.isInWater && Math.floor(p.x) === cell.x && Math.floor(p.z) === cell.z && Math.abs(p.y - cell.y) < 1e-3) {
          return { ready: true, origin: point(initial.position), target: { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }, waypoints: [{ position: { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }, action: 'swim', medium: 'land' }], waterExit: tape.waterExit, exitFrames: frames, predictionOnly: true, serverConfirmed: false }
        }
        if (Math.hypot(p.x - anchor.x, p.z - anchor.z) >= 0.03 || Math.abs(p.y - anchor.y) >= 0.03) {
          anchor = p; stillTicks = 0
        } else if (predicted.isCollidedHorizontally && ++stillTicks >= 24) {
          break
        }
      }
    } catch (error) { unknown ??= error.message }
  }
  if (lava) return empty('Water exit tape enters lava')
  if (unknown) return empty(`Water exit terrain is unknown or unsupported: ${unknown}`)
  return empty('Water exit tape did not stand on the ledge within its tick bound')
}

// Forward+jump stay held every tick until the prediction stands on the ledge
// (bounded). A server correction re-seeds the prediction and the same input
// continues (Bedrock lifts the swimmer while it presses the ledge); the
// received position decides arrival.
function createWaterExitStepper ({ route, initial, physics, maxTicks = route.waterExit?.via ? VIA_TICKS + 60 : 160 }) {
  if (route.waterExit?.swim === true) return swim.stepper({ route, initial, physics })
  let predicted = copy(initial); let index = 0; let phase = 'moving'; let reason = null
  const target = route.waypoints[0].position
  const cell = { x: Math.floor(target.x), y: Math.round(target.y), z: Math.floor(target.z) }
  const controls = { forward: true, jump: true }
  const via = route.waterExit?.via
  const heading = p => (via ? corner.aim(p, via, { x: cell.x + 0.5, z: cell.z + 0.5 }) : route.waterExit.yaw)
  const snapshot = (sent = {}) => ({ phase, predictedState: copy(predicted), packetPosition: physics.toServerPosition(predicted), controls: copy(sent), waypointIndex: 0, waypoint: route.waypoints[0], reason })
  function next () {
    if (phase !== 'moving') return snapshot()
    try {
      if (index >= maxTicks) throw new Error('Water exit did not reach the ledge within its tick bound')
      predicted = physics.step({ ...predicted, yaw: heading(predicted.position), pitch: 0 }, controls)
      index++
      if (predicted.isInLava) throw new Error('Water exit entered lava')
      const p = predicted.position
      if (predicted.onGround && !predicted.isInWater && Math.floor(p.x) === cell.x && Math.floor(p.z) === cell.z && Math.abs(p.y - cell.y) < 1e-3) {
        phase = 'awaiting_server_confirmation'; reason = 'Water exit stands on the ledge in prediction; server verification remains pending'
      }
      return snapshot(controls)
    } catch (error) { phase = 'failed'; reason = error.message; return snapshot() }
  }
  function resumeReplay (state) {
    if (phase !== 'moving' || !state?.position) return { accepted: false, reason: 'Water exit is not moving' }
    predicted = copy(state)
    return { accepted: true, frame: snapshot(controls) }
  }
  function stop (message = 'Water exit stopped') { phase = 'stopped'; reason = message; return snapshot() }
  function reconcile (state) { predicted = copy(state); phase = 'replan_required'; reason = 'Authoritative server position received'; return snapshot() }
  return { next, snapshot, stop, reconcile, resumeReplay, setSprint: () => {} }
}

function planWaterExit (options) { const iterator = planWaterExitSteps(options); let next; do { next = iterator.next() } while (!next.done); return next.value }

module.exports = { planWaterExit, planWaterExitSteps, createWaterExitStepper, ledgeCellsKnown }
