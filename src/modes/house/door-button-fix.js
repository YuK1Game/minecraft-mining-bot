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
    if (!at || !support?.position || face == null) return false
    const here = read(at)
    if (here?.known === true && BUTTON.test(here.name ?? '')) return true
    const wall = read(support.position)
    if (here?.known !== true || !AIR.test(here.name ?? '') || wall?.known !== true || wall.boundingBox !== 'block') return false
    const [dx, dy, dz] = DELTA[face]
    if (support.position.x + dx !== at.x || support.position.y + dy !== at.y || support.position.z + dz !== at.z) return false
    const stack = await buttonInHand()
    if (!stack) { log(`プレイヤーモード: 扉のボタン (${at.x}, ${at.y}, ${at.z}) を付け直すボタンも板材もありません`); return false }
    const options = { position: at, slot: stack.slot, clicked: support.position, face }
    try {
      const preview = operations.interactions.previewPlaceAgainst?.(options)
      if (preview && preview.ready !== true) return false
      await operations.interactions.placeAgainst(options)
    } catch { return false }
    const placed = await until(() => BUTTON.test(read(at)?.name ?? ''), 5000)
    if (placed) log(`プレイヤーモード: 外れていた扉のボタンを (${at.x}, ${at.y}, ${at.z}) に付け直しました（${stack.name.replace('minecraft:', '')}）`)
    return placed
  }
}

module.exports = { createButtonFix, BUTTON }
