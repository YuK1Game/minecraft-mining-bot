'use strict'

// Inside the starter house a long trip cannot leave: the surface route sees the
// roof and the walls and finds no walkable relay (real Realm 2026-11-17
// 21:52-21:54 JST: after banking, standing on the house furnace, every leg to
// the western dig site ended with CHUNK_TRAVEL_NO_ROUTE and 「歩ける中継点が見つかりません」
// every 15 s; the same at 12:13-12:20 and 14:50-15:05). Before a long trip
// starts inside the house the Bot opens the door and walks out through it: to
// the stand inside the door, then the stand outside it.
const { doorOf, doorStands } = require('./house-door')
const { isWaterguardOrigin } = require('./waterguard-blueprint')
const { waterguardInside, waterguardPorch, accessLayout } = require('./waterguard-access')

const SIZE = 7, HEIGHT = 5

function inside (origin, feet) {
  if (!origin || !feet) return false
  if (isWaterguardOrigin(origin)) return waterguardInside(origin, feet)
  return feet.x >= origin.x && feet.x < origin.x + SIZE && feet.z >= origin.z && feet.z < origin.z + SIZE && feet.y >= origin.y && feet.y < origin.y + HEIGHT
}

// The door walk can fail on a damaged house (real Realm 2026-11-19 02:36-02:44
// JST: a creeper blast had taken the door and the floor under it; the walk
// across the gap was refused, 「家のドアから外へ出られませんでした」 twice, and
// the trip from under the roof found no relay for eight minutes). Then the
// route that digs, stacks and bridges (`build`, modes/player-build-walk.js)
// takes the Bot to the first cell outside, in front of the door.
// The porch between the two iron doors of the waterguard expansion lies outside the first (starter) home, so a trip
// from there never asked for a door: the outer door's button on the porch side comes late in the build, the dig-and-stack
// way does not pass doors, and every trip ended in 「掘る・積む道もありません（NO_BUILD_ROUTE・調べたマス 18）」 (live
// 2026-12-02 14:09 JST, feet (15337.5, 79, 11519.6), the outer door's porch button not yet placed). From the porch
// the Bot leaves by the outer door when it can, and otherwise goes back through the inner door into the room, from
// where the way over the walls is open.
const finalOrigin = origin => { const { constructionStage, ...rest } = origin; return rest }
function inPorch (origin, feet, getBlock) {
  // Only while the home is still the starter: the final home's own crossing already starts from its porch.
  if (!feet || !isWaterguardOrigin(origin) || origin.constructionStage !== 'starter') return false
  const final = finalOrigin(origin)
  if (!waterguardPorch(final, feet) || inside(origin, feet)) return false
  // A starter can stand on level ground long before either iron door is
  // built. Unknown terrain still goes through the door's normal checks.
  if (!getBlock) return true
  const { outer, inner } = accessLayout(final)
  return [outer, inner].some(({ step: { position: p } }) => {
    const b = getBlock(p.x, p.y, p.z)
    return b?.known !== true || b.name === 'minecraft:iron_door'
  })
}
async function leavePorch ({ origin, getFeet, getBlock, door, log }) {
  if (!inPorch(origin, getFeet(), getBlock)) return false
  const final = finalOrigin(origin)
  try { if (await door({ direction: 'leave', origin: final }) && !inPorch(origin, getFeet()) && !waterguardInside(final, getFeet())) return 'out' } catch {}
  let back = false
  try { back = await door({ direction: 'enter', origin: final }) } catch {}
  log(back ? 'プレイヤーモード: 水守の倉庫の扉の間から外へ出られないため、内扉から部屋へ戻りました' : 'プレイヤーモード: 水守の倉庫の扉の間から出られません')
  return 'back'
}

async function leaveHouse ({ house, getFeet, getBlock, walk, door = async () => true, why = () => null, build = null, log = () => {} }) {
  const origin = house?.origin
  const porch = await leavePorch({ origin, getFeet, getBlock, door, log })
  if (porch) return porch === 'out'
  if (!inside(origin, getFeet())) return false
  if (isWaterguardOrigin(origin)) {
    let passed = false
    try { passed = await door({ direction: 'leave' }) } catch {}
    const out = passed && !!getFeet() && !inside(origin, getFeet())
    if (origin.constructionStage === 'starter') log(out ? 'プレイヤーモード: 家のドアから外へ出ました' : 'プレイヤーモード: 家のドアからの退出と閉鎖を確認できません')
    else log(out ? 'プレイヤーモード: 水守の倉庫の二重扉を通って外へ出ました' : 'プレイヤーモード: 水守の倉庫の出口の通行を確認できません')
    return out
  }
  const at = doorOf(origin)
  if (!at) return false
  try { await door() } catch {}
  const centre = { x: origin.x + SIZE / 2, z: origin.z + SIZE / 2 }
  const away = stand => Math.hypot(stand.x - centre.x, stand.z - centre.z)
  const stands = doorStands(getBlock, at).sort((a, b) => away(a) - away(b))
  // The refusal of the walk is kept for the log: without it the stall cannot be told apart.
  let refused = stands.length < 2 ? 'ドアの前後に立てる場所がありません' : null
  if (stands.length >= 2) for (const stand of stands) { try { if (!await walk(stand)) refused = why() ?? refused } catch (error) { refused = error?.message ?? refused } }
  if (inside(origin, getFeet()) && typeof build === 'function') {
    const outside = cell => !inside(origin, cell) && cell.y >= origin.y && cell.y <= origin.y + 2 && Math.abs(cell.x - at.x) <= 3 && Math.abs(cell.z - at.z) <= 4
    try { const went = await build({ x: at.x, y: at.y, z: origin.z + SIZE + 1 }, outside); if (!went?.ok) refused = `${refused ?? '歩けません'}、掘る・積む道 ${went?.code ?? '不明'}` } catch (error) { refused = error?.message ?? refused }
  }
  const out = !inside(origin, getFeet())
  log(out ? 'プレイヤーモード: 家のドアから外へ出ました' : `プレイヤーモード: 家のドアから外へ出られませんでした${refused ? `（${String(refused).slice(0, 120)}）` : ''}`)
  return out
}

module.exports = { leaveHouse, inside, inPorch }
