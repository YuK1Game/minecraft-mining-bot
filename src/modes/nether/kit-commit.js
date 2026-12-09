'use strict'

// The nether kit, once accepted, stays accepted until the Bot is through the gate.
//
// The kit is judged again on every step of the walk to the gate, and each of its lines has its own way back in:
// a count the walk spent, a skip that runs out, a top-up that became possible again. Live 2026-12-09 JST the kit
// was accepted at 16:08:37 with food 16 of 32 and the Bot left for the gate 178 m away; at 16:13 the pickaxe top-up's
// half-hour skip ran out and it walked back to the house, at 16:19 the arrows' skip had run out as well and it
// walked to an old mine for two gravel, at 16:22 the food stood at 15 (one eaten on the way) and the kit asked for
// food again. Earlier walks turned back for feathers 9 m from the gate (2026-12-08 03:42) and for a pickaxe from
// 19 m (23:09). Each of those got a rule of its own; this is the rule they share.
// From the moment the whole kit is accepted, for COMMIT_MS or until the Bot stands in the nether, only what the trip
// cannot do without sends it back: a working pickaxe, a working sword (dragon-supplies.js checks both first) and food
// at the line the nether's own hunt turns back at (nether-food.js NETHER_FOOD_MIN).
const COMMIT_MS = 30 * 60000

function commit (shared, now = Date.now()) {
  if (!shared) return false
  if (shared.netherKitCommit && now - shared.netherKitCommit.at < COMMIT_MS) return false
  shared.netherKitCommit = { at: now }
  return true
}

function committed (shared, now = Date.now()) {
  const held = shared?.netherKitCommit
  if (!held) return false
  if (!(now - held.at < COMMIT_MS) || now < held.at) { delete shared.netherKitCommit; return false }
  return true
}

const release = shared => { if (shared) delete shared.netherKitCommit }

// After a death in the nether with every item kept (keepInventory), the kit the Bot stands in at its bed is the kit
// it went in with: it is accepted as it is, as on the walk to the gate. Judged in full again, each death was a kit of
// its own: 51 to 142 minutes of armour, arrows, food and pickaxes between the respawn and the next 「出発します」
// (live 2026-12-09 JST: deaths at 13:27, 17:33 and 19:12, the nether entered again at 16:09, 18:29 and 20:03), for
// 24 minutes in the nether that day. What the trip cannot do without is still asked (a pickaxe for rock, a sword,
// food at the turn-back line: dragon-supplies.js).
// At most REENTRY_MAX times in REENTRY_WINDOW_MS: past that the kit is judged in full, so a death that repeats is not
// walked into every few minutes with whatever is left.
// A trip that brought a blaze rod home through its death is not a death that repeats: with more rods carried than at
// the entry before (`rods`), the count begins again. The fourth death in an hour cost 45 minutes at home (leggings
// that could not be made, food by fishing: live 2026-12-10 04:11-04:56 JST) against five and a half for a re-entry,
// after a trip that had brought the first rod.
// `rods` is what the trips are for, counted by the caller so that crafting changes nothing: rods, the powder made
// of them, pearls and eyes (dragon-recovery.js `tripGains`). A hunt for pearls that brings one is no repeated death either.
const REENTRY_MAX = 3
const REENTRY_WINDOW_MS = 60 * 60000
function reenter (shared, now = Date.now(), { rods = null } = {}) {
  if (!shared) return false
  const before = shared.netherReentries
  const gained = Number.isFinite(rods) && Number.isFinite(before?.rods) && rods > before.rods
  const recent = gained ? [] : (before?.at ?? []).filter(at => at <= now && now - at < REENTRY_WINDOW_MS)
  const carried = Number.isFinite(rods) ? rods : before?.rods
  if (recent.length >= REENTRY_MAX) { shared.netherReentries = { at: recent, rods: carried }; return false }
  shared.netherReentries = { at: [...recent, now], rods: carried }
  shared.netherKitCommit = { at: now, reentry: true }
  return true
}

// What the base's build may do while the kit is committed (dragon-runtime.js hands this to runWaterguard in
// house/waterguard-runtime.js): a flooding leak where the Bot stands at home, nothing that calls it back. Live
// 2026-12-09 20:11:50 JST, 93 m from the gate eight minutes after 「ネザー用の装備がそろったため出発します」: the step
// decided again after a hot reload, a hole a creeper left at the base (20:03) made its repair the forced work, and
// 「施工の続きへ戻っています」 walked the Bot 100 m back to the house. The repair waits for the next time at home.
const buildOptions = (shared, now = Date.now()) => committed(shared, now) ? { urgentLeakOnly: true } : {}

// With the kit accepted and the Bot still on the overworld, the steps that walk it away for anything but its safety
// are passed by (dragon-runtime.js): the stash's walk home with a crowded bag (what may go is thrown where the Bot
// stands) and the plank for the house door's button. Healing, hunger with nothing to eat and a weapon stay.
const onTrip = (shared, dim, now = Date.now()) => dim === 'overworld' && committed(shared, now)

module.exports = { commit, committed, release, reenter, onTrip, buildOptions, COMMIT_MS, REENTRY_MAX, REENTRY_WINDOW_MS }
