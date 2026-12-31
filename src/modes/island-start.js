'use strict'

// Player mode: a long trip does not start from a ledge no walk leads off.
// The long travel plans walks only (one block up or down). From a few cells
// with a drop all round it finds no relay, fails the same leg from the same
// feet and is started again (real Realm 2026-11-19 06:47-07:05 JST: a creeper
// blast at 01:34 had taken the ground in front of the house door; the Bot stood
// on the two cobblestones of the door step (-4898, 77, -4986) with four blocks
// of air to the south, 「歩ける中継点が見つかりません」 142 times and
// CHUNK_TRAVEL_NO_ROUTE over 400 times in 18 minutes, every food search trip and
// every trip beside a food source ended where it began; open ground at the
// same height lay six cells south).
// Before the trip starts: when the cells the Bot can walk to from its feet are
// few (LEDGE or fewer) and it stands under the open sky, it goes by the route
// that digs, stacks and bridges (modes/player-build-walk.js) to the nearest
// received ground with room to walk (ROOM cells or more), toward the
// destination first (not for a destination within 20 m). Only received terrain counts. A ledge it could not leave
// is not tried again for REST_MS while the Bot stands on the same cell.
// The same when the cells are many but the trip before this one started from
// this very cell within three minutes (it did not move the Bot; real Realm
// 07:30-07:32 JST, the same door step after a walk joined it to the ground:
// 「歩ける中継点が見つかりません」 and a cancelled leg every 26 s, walked 0.0 m).
// Then the ground is one under the open sky (not the house), AWAY cells or
// more from the Bot, toward the destination, and the trip starts from there.
const { cellKey } = require('../movement/plan-cache')

const LEDGE = 32, ROOM = 60, RANGE = 14, DOWN = 8, UP = 3, FILLS = 12, REST_MS = 60000, NEAR_M = 20, AWAY = 8, AGAIN_MS = 180000

function ground ({ start, island, walkable, toward = null, min = 2, open = () => true }) {
  const heading = toward && Number.isFinite(toward.x) && Number.isFinite(toward.z) ? Math.atan2(toward.z - start.z, toward.x - start.x) : null
  // Ground at the Bot's own height first: a bridge reaches it, a drop of several blocks is no step.
  const spots = []
  for (let dx = -RANGE; dx <= RANGE; dx++) for (let dz = -RANGE; dz <= RANGE; dz++) {
    const far = Math.hypot(dx, dz)
    if (far < min || far > RANGE) continue
    const along = heading === null ? 0 : dx * Math.cos(heading) + dz * Math.sin(heading)
    for (let dy = UP; dy >= -DOWN; dy--) spots.push({ dx, dy, dz, score: far + 1.5 * Math.abs(dy) - 0.5 * along })
  }
  spots.sort((a, b) => a.score - b.score)
  const small = new Set()
  let fills = 0
  for (const { dx, dy, dz } of spots) {
    const x = start.x + dx, y = start.y + dy, z = start.z + dz, id = cellKey(x, y, z)
    if (island.has(id) || small.has(id)) continue
    const cells = walkable({ x: x + 0.5, y, z: z + 0.5 })
    if (!cells?.size || !open({ x, y, z })) continue
    if (cells.size >= ROOM && ![...island.keys()].some(k => cells.has(k))) return { target: { x, y, z }, cells }
    for (const k of cells.keys()) small.add(k)
    if (++fills >= FILLS) return null
  }
  return null
}

// On top of the own pillar, higher than `ground` looks down: the ground beside the pillar's foot. The build route digs
// the pillar down block by block. Live 2027-01-01 02:26-02:30 JST: a climb had stacked 96 blocks into the open air, and
// from (-2,200,18), one cell wide, every trip ended with CHUNK_TRAVEL_NO_KNOWN_STAND; the ground lay at y 104.
const PILLAR_M = 160, OWN = /^minecraft:(?:dirt|grass_block|cobblestone|cobbled_deepslate)$/
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]
function pillarFoot ({ start, getBlock, walkable }) {
  for (let y = start.y - 1; y > start.y - PILLAR_M; y--) {
    const own = getBlock(start.x, y, start.z)
    // Only one section (16 cells) above and below the feet is received: from y 200 the column ended unreceived at y 175
    // (02:45 JST). As far as it is seen, two known blocks left under the feet; the next part is received from there.
    if (own?.known !== true) return start.y - (y + 3) >= 1 ? { target: { x: start.x, y: y + 3, z: start.z }, stage: true } : { waiting: true }
    if (!OWN.test(own.name ?? '')) return null
    for (const [dx, dz] of SIDES) {
      const x = start.x + dx, z = start.z + dz, floor = getBlock(x, y - 1, z)
      if (floor?.known !== true || floor.boundingBox !== 'block') continue
      const cells = walkable({ x: x + 0.5, y, z: z + 0.5 })
      if (cells?.size > LEDGE) return { target: { x, y, z }, cells }
    }
  }
  return null
}

const STAGES = 24, RECEIVE_WAITS = 40
function createIslandStart ({ getFeet, walkable, getBlock = null, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), openSky = () => true, skyAt = () => true, build, log = () => {}, now = Date.now }) {
  let rested = null, last = null
  const cellNow = () => { const feet = getFeet(); return feet && [feet.x, feet.y, feet.z].every(Number.isFinite) ? { x: Math.floor(feet.x), y: Math.floor(feet.y + 0.001), z: Math.floor(feet.z) } : null }
  // Down the own pillar part by part; what is left to do at its foot is a target like any other.
  async function downPillar (first) {
    let found = first, waits = 0
    for (let i = 0; i < STAGES; i++) {
      while (found?.waiting && waits++ < RECEIVE_WAITS) { await sleep(500); const at = cellNow(); found = at ? pillarFoot({ start: at, getBlock, walkable }) : null }
      if (!found?.stage) return found?.target ? { found } : { code: found?.waiting ? 'PILLAR_BELOW_UNRECEIVED' : 'NO_PILLAR_FOOT' }
      const { target } = found
      log(`プレイヤーモード: 自分の高い柱の上にいるため、柱を掘って受信済みの高さ ${target.y} まで下ります`)
      const went = await build(target, cell => cell.x === target.x && cell.z === target.z && cell.y <= target.y)
      const at = cellNow()
      if (!went?.ok || !at) return { code: went?.code ?? 'NO_POSITION' }
      waits = 0
      found = pillarFoot({ start: at, getBlock, walkable })
    }
    return { code: 'PILLAR_TOO_HIGH' }
  }
  return async function leaveIsland (toward = null) {
    const feet = getFeet()
    if (!feet || ![feet.x, feet.y, feet.z].every(Number.isFinite)) return null
    const start = { x: Math.floor(feet.x), y: Math.floor(feet.y + 0.001), z: Math.floor(feet.z) }
    const here = cellKey(start.x, start.y, start.z)
    // A destination this near is reached where the Bot stands.
    if (toward && Number.isFinite(toward.x) && Number.isFinite(toward.z) && Math.hypot(toward.x - feet.x, toward.z - feet.z) <= NEAR_M) return null
    // The trip before this one started from this very cell: it did not move the Bot.
    const again = last?.at === here && now() - last.time < AGAIN_MS
    last = { at: here, time: now() }
    const island = walkable({ x: feet.x, y: start.y, z: feet.z })
    if (!island?.size) return null
    const ledge = island.size <= LEDGE
    if (!ledge && !again) return null
    if (rested?.at === here && now() < rested.until) return null
    if (!openSky()) return null
    let found = ledge ? ground({ start, island, walkable, toward }) ?? (typeof getBlock === 'function' ? pillarFoot({ start, getBlock, walkable }) : null) : ground({ start, island: new Map(), walkable, toward, min: AWAY, open: skyAt })
    if (found?.stage || found?.waiting) {
      let down = null
      try { down = await downPillar(found) } catch (error) { down = { code: String(error?.code ?? error?.message ?? 'BUILD_FAILED').slice(0, 60) } }
      if (!down.found) { rested = { at: here, until: now() + REST_MS }; log(`プレイヤーモード: 柱を下りきれませんでした（${down.code}）`); return { ok: false, code: down.code } }
      found = down.found
    }
    if (!found) { rested = { at: here, until: now() + REST_MS }; log(`プレイヤーモード: ${ledge ? `歩いて出られない足場（${island.size} マス）にいますが` : '同じ場所からの長距離移動が進みませんでしたが'}、まわり ${RANGE} マスに歩ける広い地面が見つかりません`); return { ok: false, code: 'NO_GROUND' } }
    log(ledge
      ? `プレイヤーモード: 歩いて出られない足場（${island.size} マス）にいるため、長距離移動の前に、掘る・積む道で地面 (${found.target.x}, ${found.target.y}, ${found.target.z}) へ下ります`
      : `プレイヤーモード: 同じ場所からの長距離移動が進まなかったため、掘る・積む道で空の見える地面 (${found.target.x}, ${found.target.y}, ${found.target.z}) へ移ってから出発します`)
    const done = ledge
      ? cell => found.cells.has(cellKey(cell.x, cell.y, cell.z))
      : cell => cell.y === found.target.y && Math.abs(cell.x - found.target.x) <= 1 && Math.abs(cell.z - found.target.z) <= 1
    let went = null
    try { went = await build(found.target, done) } catch (error) { went = { ok: false, code: String(error?.code ?? error?.message ?? 'BUILD_FAILED').slice(0, 60) } }
    if (!went?.ok) { rested = { at: here, until: now() + REST_MS }; log(`プレイヤーモード: 足場から地面へ出られませんでした（${went?.code ?? '不明'}）`) }
    else last = null
    return went
  }
}

module.exports = { createIslandStart, ground, pillarFoot, LEDGE, ROOM }
