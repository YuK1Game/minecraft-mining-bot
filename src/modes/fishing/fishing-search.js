'use strict'

// One complete fishing survey per received terrain and search footprint. The
// terrain witness includes unknown sections, so later receipts, eviction and
// world resets invalidate the result. No timeout/partial result becomes "there
// is no fishing spot". Rankings, enemies and rested stands remain live inputs.
const { fishingSpotSurvey, rankFishingSpots } = require('./fishing-spot')

const surveys = new WeakMap()
const SLICE_MS = 4
const pauseTurn = () => new Promise(resolve => setImmediate(resolve))

function footprint ({ origin = null, feet = null, baseRadius = 20, localRadius = 16, height = 6 }) {
  const cell = p => p ? [Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)] : null
  const local = feet && (!origin || Math.hypot(feet.x - origin.x, feet.z - origin.z) > 8)
  return JSON.stringify([cell(origin), origin ? baseRadius : null, local ? cell(feet) : null, local ? localRadius : null, height])
}

function observe (world) {
  const reader = world?.getBlock, witness = world?.observeTerrain?.(), revision = world?.revision?.()
  const revisioned = Number.isSafeInteger(revision)
  const current = () => reader === world?.getBlock && (witness ? witness.current() : !revisioned || revision === world?.revision?.())
  return {
    run: fn => witness ? witness.run(fn) : fn(),
    current,
    reusable: !!witness || revisioned,
    reuse: () => current() && (witness ? witness.reuse() : revisioned)
  }
}

// Null means cancellation or a changed observation, not an empty survey. The
// caller can retry on the next ordinary decision without resting the fishery.
async function findFishingSpotsAsync (getBlock, options = {}) {
  const { world = null, cancelled = () => false, pause = pauseTurn, clock = () => performance.now(), sliceMs = SLICE_MS } = options
  if (cancelled()) return null
  const cachedWorld = world && (typeof world === 'object' || typeof world === 'function') ? world : null
  const key = footprint(options), cached = cachedWorld ? surveys.get(cachedWorld) : null
  if (cached && cached.key === key && cached.reader === getBlock && cached.observation.reuse()) return rankFishingSpots(cached.geometry, options)
  const observation = observe(world), run = fishingSpotSurvey(getBlock, options)
  const budget = Number.isFinite(sliceMs) && sliceMs > 0 ? Math.min(sliceMs, SLICE_MS) : SLICE_MS
  let until = clock() + budget
  try {
    for (;;) {
      if (cancelled() || !observation.current()) return null
      const next = observation.run(() => run.next())
      if (next.done) {
        if (cancelled() || !observation.current()) return null
        if (cachedWorld && observation.reusable) surveys.set(cachedWorld, { key, reader: getBlock, observation, geometry: next.value })
        return rankFishingSpots(next.value, options)
      }
      if (clock() >= until) {
        await pause()
        if (cancelled() || !observation.current()) return null
        until = clock() + budget
      }
    }
  } finally { run.return() }
}

module.exports = { findFishingSpotsAsync, SLICE_MS }
