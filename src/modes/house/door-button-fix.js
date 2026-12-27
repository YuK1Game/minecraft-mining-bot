'use strict'

// A door's button knocked off its wall (a creeper by the outer door, live 2026-12-07 22:50 JST: button-3 at
// (15342, 80, 11518) received as air, its cobblestone support still there) left the iron door shut from that side:
// 「外扉を入る向きに通れません（ボタンがありません）」 19 times, the home furnace out of reach, and no field furnace within
// 48 m of the base. A stone button needs stone, which needs that furnace; a wooden button opens an iron door as well
// and is made from one plank in the inventory grid. The Bot puts back whichever button it holds or can make.
const FACES = { down: 0, up: 1, north: 2, south: 3, west: 4, east: 5 }
const DELTA = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]]
const BUTTON = /^minecraft:[a-z_]*button$/
const PLANKS = /^minecraft:([a-z_]+)_planks$/
const AIR = /^minecraft:(?:air|cave_air|void_air)$/

function createButtonFix ({ operations, getBlock, getInventory, craftSmall, log = () => {}, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now }) {
  const items = () => (getInventory()?.items ?? []).filter(stack => stack?.name && stack.count > 0)
  const read = p => getBlock(p.x, p.y, p.z)
  async function until (test, ms) {
    const end = now() + ms
    while (now() < end) { if (test()) return true; await sleep(100) }
    return test()
  }
  async function buttonInHand () {
    const pick = () => items().find(stack => stack.name === 'minecraft:stone_button') ?? items().find(stack => BUTTON.test(stack.name))
    if (!pick()) {
      const plank = items().find(stack => PLANKS.test(stack.name))
      if (!plank || typeof craftSmall !== 'function') return null
      const wood = PLANKS.exec(plank.name)[1]
      const made = wood === 'oak' ? 'minecraft:wooden_button' : `minecraft:${wood}_button` // Bedrock names the oak one wooden_button
      if (!await craftSmall(made, 1)) return null
    }
    let stack = pick()
    if (!stack) return null
    if (stack.slot > 8) {
      try { await operations.inventory.equip(stack.slot) } catch { return null }
      stack = pick()
    }
    return stack && stack.slot <= 8 ? stack : null
  }
  // True once a button of any kind is received in the drawn cell.
  return async function fixButton (step) {
    const at = step?.position, support = step?.support
    const face = FACES[support?.face]
    // Each refusal says why in the log: the first deploy put nothing back and said nothing (live 2026-12-07 23:33 JST).
    const no = why => { log(`プレイヤーモード: 扉のボタン${at ? ` (${at.x}, ${at.y}, ${at.z})` : ''} を付け直せません（${why}）`); return false }
    if (!at || !support?.position || face == null) return no('設計の支えがありません')
    const here = read(at)
    if (here?.known === true && BUTTON.test(here.name ?? '')) { wanted = null; return true }
    const wall = read(support.position)
    if (here?.known !== true || !AIR.test(here.name ?? '')) return no(`ボタンの場所が ${here?.known === true ? here.name : '未受信'}`)
    if (wall?.known !== true || wall.boundingBox !== 'block') return no(`支えが ${wall?.known === true ? wall.name : '未受信'}`)
    const [dx, dy, dz] = DELTA[face]
    if (support.position.x + dx !== at.x || support.position.y + dy !== at.y || support.position.z + dz !== at.z) return no('支えの面が合いません')
    const stack = await buttonInHand()
    if (!stack) {
      // Said, then wanted: the station that waits on the house's furnace behind this door gets a plank first
      // (dragon-supplies.js / mine-supplies.js `station`). Only said, the Bot stood at the outer door for eight minutes
      // with no plank and no log, 643 times 「付け直すボタンも板材もありません」 (live 2026-12-09 04:01-04:09 JST, (15342, 80, 11518)).
      wanted = { at: now(), position: { ...at } }
      log(`プレイヤーモード: 扉のボタン (${at.x}, ${at.y}, ${at.z}) を付け直すボタンも板材もありません`)
      return false
    }
    wanted = null
    // The house's own placement (house-placement.js) takes buttons; the plain placeAgainst takes only seal and floor
    // blocks: 「指定スロットに止水・足場用のブロックがありません」 five times (live 2026-12-07 23:42-23:43 JST).
    const options = { position: at, slot: stack.slot, clicked: support.position, face, clickY: 0.5 }
    try {
      const preview = operations.interactions.previewHouseBlock(options)
      if (preview?.ready !== true) return no(String(preview?.errors?.[0] ?? preview?.reason ?? '設置の確認が通りません').slice(0, 80))
      await operations.interactions.placeHouseBlock(options)
    } catch (error) { return no(String(error?.message ?? error).slice(0, 80)) }
    const placed = await until(() => BUTTON.test(read(at)?.name ?? ''), 5000)
    if (!placed) return no('設置を受信できません')
    if (placed) log(`プレイヤーモード: 外れていた扉のボタンを (${at.x}, ${at.y}, ${at.z}) に付け直しました（${stack.name.replace('minecraft:', '')}）`)
    return placed
  }
}

// Every crossing of the doors uses the fixer the running mode registered: the crossings to the furnace, the chests and
// the build go through crossWaterguard directly, not only through the mode's own house door (live 2026-12-07 23:33 JST:
// the first deploy reached only the latter, and the way to the furnace still stopped at the missing button).
let registered = null
// A button that could not be put back for want of a plank, kept WANT_MS or until a button stands there: { at, position }.
let wanted = null
const WANT_MS = 10 * 60000 // a tree may be minutes away
const buttonWantsPlank = (at = Date.now()) => !!wanted && at - wanted.at < WANT_MS
const clearButtonWant = () => { wanted = null }
function setButtonFixer (fix, onDispose) {
  registered = typeof fix === 'function' ? fix : null
  // Module parents may outlive the generation whose operations were
  // registered here. Never retain that generation or unlink a newer one.
  if (registered) onDispose?.(() => { if (registered === fix) registered = null })
}
const buttonFixer = () => registered

module.exports = { createButtonFix, setButtonFixer, buttonFixer, buttonWantsPlank, clearButtonWant, BUTTON }
