'use strict'

// Prepare tools after a respawn while sheltered, with no trip for parts.
// Only a single dirt cell at eye level may be removed, with every other
// face of that cell backed by received solid earth or rock.
const { matches, count } = require('./dragon-supply-kit')
const { inPit } = require('../travel/night-stop')
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const EARTH = /^minecraft:(?:dirt|grass_block|coarse_dirt|rooted_dirt)$/
const STONE = /^minecraft:(?:stone|andesite|diorite|granite|deepslate|cobblestone)$/
const solid = b => b?.known === true && b.boundingBox === 'block' && !b.extra?.length && (EARTH.test(b.name) || STONE.test(b.name))
const table = 'minecraft:crafting_table'

function pocket (get, cover) {
  const y = cover.y - 1
  for (const [dx, dz] of SIDES) {
    const x = cover.x + dx, z = cover.z + dz, face = get(x, y, z)
    if (!solid(face) || !EARTH.test(face.name) || face.natural === false || face.protected || face.protectionSource || face.houseBlock) continue
    if (!solid(get(x, y + 1, z)) || !solid(get(x, y - 1, z))) continue
    if (SIDES.every(([a, b]) => a === -dx && b === -dz || solid(get(x + a, y, z + b)))) return { x, y, z }
  }
  return null
}

async function prepareTools (pit, { getBlock, inventory, feet, cancelled, mine, craft, place, recover, log = () => {} }) {
  const lid = pit.cover
  if (!lid || pit.reason !== 'night' || pit.toolsAt === lid) return
  const read = p => getBlock(p.x, p.y, p.z)
  const rows = () => {
    const bag = inventory()
    return bag?.known && !bag.uncertain && Array.isArray(bag.items) ? bag.items : null
  }
  const live = () => !cancelled() && pit.cover === lid && inPit(lid, feet()) && Math.abs(feet().y - lid.y + 2) < 0.15 &&
    solid(read(lid)) && !!rows()
  if (!live()) return
  const bag = rows()
  if (bag.length > 30) return
  const needed = []
  if (!bag.some(i => i.count > 0 && /_sword$|_axe$/.test(i.name))) needed.push('sword')
  if (!bag.some(i => i.count > 0 && /_pickaxe$/.test(i.name))) needed.push('pickaxe')
  if (!needed.length) return
  const at = pocket(getBlock, lid)
  if (!at) return
  const have = name => count(name, rows() ?? [])
  const wood = have('planks') + 4 * have('log')
  const cost = (have('crafting_table') ? 0 : 4) + (have('stick') < needed.length + Number(needed.includes('pickaxe')) ? 2 : 0)
  if (wood < cost + (needed[0] === 'sword' ? 2 : 3)) return
  pit.toolsAt = lid
  const planks = async n => {
    for (let i = 0; live() && have('planks') < n && i < 2; i++) {
      const log = rows().find(row => matches('log', row))
      if (!log || !await craft(log.name.replace(/_(?:log|wood|stem|hyphae)$/, '_planks'), 1)) return false
    }
    return live() && have('planks') >= n
  }
  if (!have('crafting_table') && (!await planks(4) || !await craft(table, 1))) return
  if (!live() || !have('crafting_table') || !await mine(at) || !live() || read(at)?.name !== 'minecraft:air') return
  const before = have('crafting_table')
  if (!await place(at, table) || !live() || read(at)?.name !== table || have('crafting_table') !== before - 1) {
    log('避難穴: 壁の作業台と消費を確認できないため、道具作りを見送ります。')
    return
  }
  try {
    for (const kind of needed) {
      if (!live()) return
      const sticks = kind === 'sword' ? 1 : 2, parts = sticks + 1
      if (have('stick') < sticks && (!await planks(2) || !await craft('minecraft:stick', 1))) return
      const rock = have('cobblestone') >= parts
      if (!rock && !await planks(parts)) return
      const name = (rock ? 'stone_' : 'wooden_') + kind
      if (!live() || read(at)?.name !== table || !await craft('minecraft:' + name, 1, at) || !live() || !have(name)) return
      log(`避難穴: ふたを閉じたまま ${name} を作り、持ち物で確認しました。`)
    }
  } finally {
    if (live() && read(at)?.name === table) await recover(at)
  }
}

// Refill the same vertical column on the way out. A clear lid alone
// does not put the player at ground level. Each step checks placement,
// inventory and landing in the regular pillar controller.
async function refillPit (cover, hands, cancelled) {
  for (let step = 0; step < 3 && !cancelled(); step++) {
    const feet = hands.feet()
    if (!inPit(cover, feet) || Math.abs(feet.y - Math.round(feet.y)) > 0.05) return
    const y = Math.round(feet.y)
    if (y < cover.y - 2 || y > cover.y) return
    for (let h = y; h <= y + 2; h++) {
      const b = hands.block(cover.x, h, cover.z)
      if (!b?.known || b.extra?.length || !/^minecraft:(?:air|cave_air)$/.test(b.name)) return
    }
    if (!(await hands.pillar(cover, y, { any: true }))?.ok) return
  }
}

module.exports = { prepareTools, refillPit, pocket, solid }
