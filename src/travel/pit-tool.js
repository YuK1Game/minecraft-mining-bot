'use strict'

// The pickaxe in the hand before a cell of the covered pit is mined (runtime/long-travel-runtime.js
// `travelNightPit`: the long trip's night pit, the ordinary play's shelter, the expedition's rest pit; and the
// lid when the long trip leaves its pit).
// The mining check reads the hand (actions/mining.js: rock needs a pickaxe of its tier in the selected slot).
// The pit never changed the hand, so with a sword there the first rock cell ended it.
// Real Realm 2026-11-23 JST, the expedition's wait for health with stone pickaxes in the bag (one with 24 uses,
// six with 2) and the stone sword in the hand after two hits (15.4 → 10.5 → 5.5 at 17:50): 17:52:56
// 「回復の穴を作れませんでした（DIG_REFUSED:適切なツルハシの装備を確認できません: stone）」 at (9904, 61, 10142),
// the same at 18:00:36 at (9981, 61, 10177); it waited in the open for 25 minutes and was hit again at 18:05.
// - The pickaxe is the one every other dig of the play chooses (modes/dig-tool.js `digTool`: the working pickaxe
//   of the lowest tier that mines the block; two uses left or fewer is not chosen). It goes into the hand
//   through the inventory, as the hands do (player-scaffold-ports.js `pick`).
// - A block a bare hand digs (dirt, grass) leaves the hand as it is.
// - No working pickaxe for a cell: the pit is not begun (`unmined`), so no half-dug hole is left.
const { digTool, toolNeeded } = require('../modes/dig-tool')

const SETTLE_MS = 250
const bare = name => String(name ?? '').replace(/^minecraft:/, '')

// names: the blocks the pit will mine. → the first one no working pickaxe of `items` mines, or null.
function unmined (items, names) {
  const name = names.find(name => name && toolNeeded(name) && !digTool(items, name))
  return name ? bare(name) : null
}

// name: the block to mine next. hand: the row in the hand. equip(slot): the inventory's equip.
// → { ok: true } with the hand ready (or left alone), or { ok: false, reason }.
async function holdPitTool ({ name, items, hand = null, equip, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  if (!name || !toolNeeded(name)) return { ok: true }
  const tool = digTool(items, name, hand)
  if (!tool) return { ok: false, reason: `NO_WORKING_PICKAXE:${bare(name)}` }
  if (hand && hand.slot === tool.slot && hand.name === tool.name) return { ok: true }
  try {
    const moved = await equip(tool.slot)
    if (moved?.phase !== 'completed') return { ok: false, reason: 'PICKAXE_NOT_HELD' }
    // Already in the hand: nothing was swapped and nothing is waited for.
    if (moved.selectedSlotChanged === false && moved.slot === moved.sourceSlot) return { ok: true }
  } catch (error) { return { ok: false, reason: `PICKAXE_NOT_HELD:${String(error?.message ?? error).slice(0, 50)}` } }
  await sleep(SETTLE_MS)
  return { ok: true }
}

const AIR = /^minecraft:(?:air|cave_air)$/
const LID_POLLS = 175, POLL_MS = 200
const NO_PICK = /適切なツルハシの装備を確認できません/

// The lid of a covered pit, opened by whoever leaves the pit: the long trip in the morning
// (runtime/long-travel-runtime.js), the ordinary shelter (player-shelter.js `uncover`, wired in mode-runtime.js) and the
// expedition's rest or night pit when its climb left the Bot under the lid (dragon-rest-pit.js `leave`). The lid is the
// pit's own cover block, often cobblestone: its pickaxe goes into the hand first (`holdPitTool`), then the ordinary
// mining, counted once the received block there is air (or `opened()` says so).
// With no working pickaxe for it, or a hand the mining check still refuses, plain rock is dug by hand (actions/mining.js
// 'hand_dig': slow, nothing drops), so a pit is never a cell the Bot cannot leave.
// Live 2026-12-24 16:01:28-16:10:39 JST: the ordinary shelter mined the long trip's cobblestone lid at (226, 116, 125)
// with no pickaxe in the hand and a stone pickaxe in the bag: 「避難の処理に失敗 226,116,125: 適切なツルハシの装備を
// 確認できません: cobblestone」 276 times, the whole morning under the lid, and nothing else ran.
// → { ok: true } or { ok: false, reason, refused } (refused: the mining's own words).
async function openLid (lid, { getBlock, items = () => [], hand = () => null, equip, start, cancelled = () => false, opened = null, polls = LID_POLLS, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const open = typeof opened === 'function' ? opened : () => { const found = getBlock(lid.x, lid.y, lid.z); return found?.known === true && AIR.test(found.name ?? '') }
  if (open()) return { ok: true }
  // Opening the recorded lid is a travel step even if the block has
  // no destination slot. Still require the observed opening below.
  const full = items().filter(row => row.slot >= 0 && row.slot < 36 && row.count > 0).length >= 36
  const at = { x: lid.x, y: lid.y, z: lid.z, ...(full && { travelStep: true }) }
  await holdPitTool({ name: getBlock(lid.x, lid.y, lid.z)?.name, items: items() ?? [], hand: hand() ?? null, equip, sleep })
  if (cancelled()) return { ok: false, reason: 'CANCELLED' }
  let refused = null
  for (const cell of [at, { ...at, accessPreparation: 'hand_dig' }]) {
    try { start([cell]); refused = null; break } catch (error) {
      refused = String(error?.message ?? error).slice(0, 80)
      // Only the tool's refusal is tried by hand; any other refusal is the same whichever hand digs.
      if (!NO_PICK.test(refused)) break
    }
  }
  if (refused) return { ok: false, reason: 'LID_REFUSED', refused }
  for (let i = 0; i < polls && !open() && !cancelled(); i++) await sleep(POLL_MS)
  return open() ? { ok: true } : { ok: false, reason: 'LID_UNCONFIRMED' }
}

// The pit's own column above the ground: the head cell must be air and the feet cell air or a plant, leaf litter or a
// snow layer, taken by hand before the first dig. A ray from the eye passes only through air (combat/aim.js), and with
// the walls solid the top face under the feet is the first dig's only face: a plant there hid it, and every dig was
// refused 「射程内の採掘面への視線が遮られているか、未取得です」. Live 2026-12-24 JST, the new world's two nights with the
// starter home: 17:15 (231, 116, 94) under leaf litter, and 17:39:58 (243, 108, 147); each time the night was spent
// standing in the open, and at 17:41:11 the Bot died to skeletons' arrows.
const LIQUID = /water|lava/
const clearAir = block => block?.known === true && AIR.test(block.name ?? '') && !block.extra?.length
// cover: the pit's lid cell (night-stop.js planPit). The head cell is two above it.
const headClear = (getBlock, cover) => clearAir(getBlock(cover.x, cover.y + 2, cover.z))

// → { ok: true } once the feet cell is received air, or { ok: false, reason }. start(cells): the ordinary mining.
async function clearStand (cover, { getBlock, start, polls = 15, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const head = getBlock(cover.x, cover.y + 2, cover.z), feet = { x: cover.x, y: cover.y + 1, z: cover.z }
  if (!clearAir(head)) return { ok: false, reason: `HEAD_BLOCKED:${bare(head?.name)}` }
  const block = getBlock(feet.x, feet.y, feet.z)
  if (clearAir(block)) return { ok: true }
  if (block?.known !== true || block.boundingBox === 'block' || LIQUID.test(block.name ?? '') || block.extra?.length) return { ok: false, reason: `FEET_BLOCKED:${bare(block?.name)}` }
  // A step of the trip (actions/mining.js `travelStep`): a full bag does not refuse it.
  try { start([{ ...feet, travelStep: true }]) } catch (error) { return { ok: false, reason: `FEET_REFUSED:${bare(block.name)}:${String(error?.message ?? error).slice(0, 50)}` } }
  for (let i = 0; i < polls && !clearAir(getBlock(feet.x, feet.y, feet.z)); i++) await sleep(POLL_MS)
  return clearAir(getBlock(feet.x, feet.y, feet.z)) ? { ok: true } : { ok: false, reason: `FEET_UNCONFIRMED:${bare(block.name)}` }
}

module.exports = { holdPitTool, unmined, openLid, headClear, clearStand, LID_POLLS }
