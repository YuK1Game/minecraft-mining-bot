'use strict'

// Night stop during long travel (2026-11-14, coordinator relay: the user keeps
// the Realm at day only for debugging and expects the day/night cycle to run).
// Before sunset (judged only from the received world clock) the trip pauses,
// the bot digs a covered pit at its feet and waits there until morning.
// - The clock must be received from the server (sync_world_clocks / set_time);
//   an unknown clock never counts as day: the trip holds instead.
// - The pit is three cells straight down from the feet, every cell received,
//   solid and diggable; its walls and floor received solid (no cave openings,
//   no liquid); the cover is placed in the top cell against a wall face.
// It only judges and plans; mining and placing are the ordinary ones and their
// results are confirmed by received terrain.

const SHELTER_AT = 11500 // dusk; hostile mobs spawn from about 13000
const RESUME_BEFORE = 11000 // after the clock wraps to sunrise (0)

function dayPhase (clock) {
  const time = clock?.time
  if (!Number.isSafeInteger(time) || !/^server_/.test(String(clock?.source ?? ''))) return { known: false, dayTime: null, shelter: false, resume: false }
  const dayTime = ((time % 24000) + 24000) % 24000
  return { known: true, dayTime, shelter: dayTime >= SHELTER_AT, resume: dayTime < RESUME_BEFORE }
}

const AIRY = /^minecraft:(?:air|cave_air|void_air)$/
const BAD = /water|lava|fire|magma|bedrock|obsidian|chest|shulker|barrel|furnace|spawner|bed$|_bed$|door|log|leaves|wood|planks|gravel|sand$|red_sand|concrete_powder|powder_snow|cobweb|portal/
const solid = b => b?.known === true && b.boundingBox === 'block' && !BAD.test(b.name ?? '')

// A player 0.6 blocks wide can stay supported by a neighbouring block
// even after the block directly below was removed.
const fitsPit = feet => [feet.x, feet.z].every(v => Math.abs(v - Math.floor(v) - 0.5) <= 0.2)

function planPit (getBlock, feet) {
  if (!feet || ![feet.x, feet.y, feet.z].every(Number.isFinite)) return { ready: false, reason: 'POSITION_UNKNOWN' }
  const x = Math.floor(feet.x), z = Math.floor(feet.z), g = Math.round(feet.y)
  if (!fitsPit(feet)) return { ready: false, reason: 'PIT_EDGE' }
  const at = (xx, y, zz) => getBlock(xx, y, zz)
  const dig = [g - 1, g - 2, g - 3].map(y => ({ x, y, z }))
  for (const c of dig) { const b = at(c.x, c.y, c.z); if (b?.known !== true) return { ready: false, reason: 'UNRECEIVED', cell: c }; if (!solid(b)) return { ready: false, reason: 'NOT_DIGGABLE', cell: c, name: b.name ?? null } }
  const floor = at(x, g - 4, z)
  if (!solid(floor) && !(floor?.known === true && floor.boundingBox === 'block' && /bedrock|obsidian/.test(floor.name ?? ''))) return { ready: false, reason: 'NO_FLOOR', name: floor?.name ?? null }
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const y of [g - 1, g - 2, g - 3]) {
    const w = at(x + dx, y, z + dz)
    if (w?.known !== true) return { ready: false, reason: 'UNRECEIVED', cell: { x: x + dx, y, z: z + dz } }
    if (w.boundingBox !== 'block' || /water|lava|fire|magma/.test(w.name ?? '') || AIRY.test(w.name ?? '')) return { ready: false, reason: 'OPEN_WALL', cell: { x: x + dx, y, z: z + dz }, name: w.name ?? null }
  }
  return { ready: true, dig, stand: { x: x + 0.5, y: g - 3, z: z + 0.5 }, cover: { x, y: g - 1, z } }
}

// A combat claim can interrupt an equip after the floor is already
// gone. Re-read the source each time and trust only a received hotbar.
async function coverItem ({ inventory, equip, cancelled, sleep }) {
  const usable = /^minecraft:(?:dirt|cobblestone|cobbled_deepslate|stone|andesite|diorite|granite|deepslate|netherrack)$/
  for (let i = 0; i <= 5 && !cancelled(); i++) {
    const bag = inventory()
    if (!bag?.known || bag.uncertain || !Array.isArray(bag.items)) return null
    const blocks = bag.items.filter(b => b.count > 0 && b.slot >= 0 && b.slot < 36 && usable.test(b.name))
    const item = blocks.find(b => b.slot < 9)
    if (item) return item
    if (!blocks.length || i === 5) break
    try { await equip(blocks[0].slot) } catch { /* combat has priority */ }
    if (!cancelled()) await sleep(350)
  }
  return null
}

// The two cells under the lid are the player's breathing space. The
// support is a wall of the pit, never the empty cell under the lid.
async function closePit ({ plan, item, getBlock, inventory, interactions, cancelled }) {
  const { x, y, z } = plan.cover
  const amount = () => {
    const bag = inventory()
    if (bag?.known !== true || bag.uncertain || !Array.isArray(bag.items)) return null
    return bag.items.reduce((n, i) => n + (i.name === item.name ? i.count : 0), 0)
  }
  const before = amount(), target = getBlock(x, y, z)
  if (!(before > 0) || !target?.known || target.extra?.length || !AIRY.test(target.name)) return { ok: false, reason: 'COVER_UNCONFIRMED' }
  for (const [dx, dz, face] of [[1, 0, 4], [-1, 0, 5], [0, 1, 2], [0, -1, 3]]) {
    const wall = getBlock(x + dx, y, z + dz)
    if (!solid(wall) || wall.extra?.length || wall.protected || wall.protectionSource) continue
    const request = { position: plan.cover, clicked: { x: x + dx, y, z: z + dz }, face, slot: item.slot }
    if (cancelled()) return { ok: false, reason: 'LONG_TRAVEL_CANCELLED' }
    if (!interactions.previewPlaceAgainst(request)?.ready) continue
    try {
      await interactions.placeAgainst(request)
    } catch (error) { return { ok: false, reason: 'COVER_REFUSED:' + String(error.message ?? error).slice(0, 60) } }
    const b = getBlock(x, y, z)
    if (!cancelled() && solid(b) && b.name === item.name && !b.extra?.length && amount() === before - 1) return { ok: true, cover: plan.cover }
    return { ok: false, reason: 'COVER_UNCONFIRMED' }
  }
  return { ok: false, reason: 'NO_COVER_FACE' }
}

// The way home to the bed after dusk: modes/dragon-night.js marks the trip it starts in `shared.travelNightHome`
// ({ until }), and that trip stops for no night pit and no food on the way (runtime/long-travel-runtime.js), as the bed
// is the night's place.
const homeward = (shared, now = Date.now()) => now < Number(shared?.travelNightHome?.until ?? 0)

// In the pit under `lid` (its cover cell): the feet in the lid's column, below its top and above the pit's floor.
const inPit = (lid, feet) => !!lid && !!feet && Math.floor(feet.x) === lid.x && Math.floor(feet.z) === lid.z && feet.y < lid.y + 0.99 && feet.y > lid.y - 4

// A sunrise packet alone is not a safe exit. Allow the night wave to
// disperse while still covered. A creeper on the lid remains a direct
// threat at any time, so its movement, not the clock, ends that hold.
function exitThreat (lid, hostiles, getBlock, dayTime) {
  if (!lid || !Array.isArray(hostiles)) return null
  for (const a of hostiles) {
    if (!a?.position || a.alive === false || a.positionKnown === false || Math.abs(a.position.y - lid.y - 1) > 5) continue
    const d = Math.hypot(a.position.x - lid.x - 0.5, a.position.z - lid.z - 0.5)
    const onLid = a.entityType === 'minecraft:creeper' && d <= 5 && Math.abs(a.position.y - lid.y - 1) <= 2
    const inReach = d <= 4 && Math.abs(a.position.y - lid.y - 1) <= 2
    if (!onLid && !inReach && !(Number.isFinite(dayTime) && dayTime < 1200 && d <= 16)) continue
    const top = getBlock(lid.x, lid.y, lid.z)
    if (!top?.known || top.boundingBox !== 'block') return null
    return onLid ? '穴の上にクリーパーがいるため、ふたを保って離れるのを待ちます。'
      : '夜明けの敵が近いため、ふたを閉じたまま周囲を確認しています。'
  }
  return null
}

module.exports = { dayPhase, fitsPit, planPit, closePit, coverItem, homeward, inPit, exitThreat, SHELTER_AT, RESUME_BEFORE }
