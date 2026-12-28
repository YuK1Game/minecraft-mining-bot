'use strict'

// Where a night pit can be dug when the Bot's own column cannot take one (night-stop.js `planPit`).
//
// The long trip's pit (runtime/long-travel-runtime.js `travelNightPit`, also the ordinary shelter's and the
// expedition's) was planned only under the Bot's feet: on a slope, at a lake's edge or over a cave the plan was refused,
// three tries were made where the Bot stood, and the night was spent in the open.
// Live 2026-12-24 07:11-09:15 JST (the new world without a fixed day, a mountain and its lake): 「夜です。穴を作れなかった
// ため、その場で朝まで待ちます」 120 times, four deaths to skeletons and zombies in the same hours.
// Here: the nearest cells within NEAR across and RISE up or down where the Bot can stand (feet and head received open,
// no liquid) and whose pit plans, nearest first; then the ordinary movement walks to the first it previews, one at a
// time, at most TRIES of them. The pit is then planned again where the Bot arrived.
const { planPit, fitsPit } = require('./night-stop')
const { headClear } = require('./pit-tool')

const NEAR = 4, RISE = 2, TRIES = 6, WAIT_MS = 8000
const LIQUID = /water|lava/

const open = b => b?.known === true && b.boundingBox !== 'block' && !LIQUID.test(b.name ?? '') &&
  !(Array.isArray(b.extra) && b.extra.some(layer => LIQUID.test(layer?.name ?? '')))

// Feet positions (cell centres) around `feet` where a pit plans, nearest first. Pure. skip(at): cells left out.
function pitSites (getBlock, feet, { near = NEAR, rise = RISE, skip = null } = {}) {
  if (!feet || ![feet.x, feet.y, feet.z].every(Number.isFinite)) return []
  const fx = Math.floor(feet.x), fz = Math.floor(feet.z), fy = Math.round(feet.y)
  const out = []
  for (let dx = -near; dx <= near; dx++) for (let dz = -near; dz <= near; dz++) for (let dy = -rise; dy <= rise; dy++) {
    if (!dx && !dz && !dy && fitsPit(feet)) continue
    const x = fx + dx, y = fy + dy, z = fz + dz, at = { x: x + 0.5, y, z: z + 0.5 }
    if (!open(getBlock(x, y, z)) || !open(getBlock(x, y + 1, z)) || skip?.(at) === true) continue
    // The head cell air (pit-tool.js `headClear`): a plant in the feet cell is taken first, one in the head cell is not.
    const plan = planPit(getBlock, at)
    if (plan.ready !== true || !headClear(getBlock, plan.cover)) continue
    out.push({ at, far: Math.hypot(dx, dz) + Math.abs(dy) * 0.5 })
  }
  return out.sort((a, b) => a.far - b.far).map(site => site.at)
}

// Walks to the first site the movement previews and arrives at. Returns the site, or null.
// preview(site) → { ready }, start(site) begins the ordinary movement, moving() while it goes on, feet() the Bot's feet.
async function walkToSite ({ sites, preview, start, moving, feet, cancelled = () => false, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, tries = TRIES, waitMs = WAIT_MS }) {
  let tried = 0
  for (const site of sites) {
    if (tried >= tries || cancelled()) return null
    let ready = false
    try { ready = preview(site)?.ready === true } catch { ready = false }
    if (!ready) continue
    tried++
    try { start(site) } catch { return null }
    const until = now() + waitMs
    while (now() < until && !cancelled() && moving()) await sleep(200)
    const at = feet()
    if (at && fitsPit(at) && Math.floor(at.x) === Math.floor(site.x) && Math.floor(at.z) === Math.floor(site.z) && Math.abs(at.y - site.y) < 0.6) return site
  }
  return null
}

module.exports = { pitSites, walkToSite, NEAR, RISE, TRIES }
