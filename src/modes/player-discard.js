'use strict'

// Player mode: with no chest to use and no wood to make one, a full
// inventory is emptied by throwing the rubble away (user 2026-11-16 23:14 JST:
// 「チェストを作るために木が拾えないのであればいらないアイテムを捨てればいいのでは？」;
// live 23:10 JST at y=-37: 「チェストを作る板材が足りません（板材 8・原木 0・必要 板材 20）」).
// - Thrown: whole stacks of what the chest would take (stone beyond the
//   cobblestone/dirt reserve, gravel, leaf litter, rotten flesh, worn
//   pickaxes) and plain junk (saplings, spider eyes, bones, swords
//   and pickaxes weaker than a held better one). Never diamonds, ores, coal,
//   food, wood, armour, the best tools, arrows, flint, feathers, wool, string,
//   gunpowder or the largest stack of gravel.
// - A throw counts only when the server answers it (inventory/discard.js).
// - Where it was thrown is kept for ten minutes, so the drop-pickup planning
//   does not walk back for the same things (player-drops.js).
const { storable } = require('./player-storage-rubble')

// Saplings and bones are kept: they grow the house's trees (dragon-saplings.js).
const JUNK = /^minecraft:(?:dark_oak_sapling|spider_eye|poisonous_potato|rotten_flesh|wheat_seeds|pumpkin_seeds|melon_seeds|beetroot_seeds|stick_unused)$/
const TIER = { wooden: 1, golden: 1, stone: 2, iron: 3, diamond: 4, netherite: 5 }
const AGAIN_MS = 10 * 60 * 1000
const tierOf = name => TIER[/^minecraft:(\w+?)_(?:sword|pickaxe)$/.exec(name ?? '')?.[1]] ?? 0
const usesOf = item => Number.isSafeInteger(item?.maxDurability) && Number.isSafeInteger(item?.durabilityUsed) ? item.maxDurability - item.durabilityUsed : null

// What a full bag gives up when nothing else may go: one stack, the smallest, of things no step of the play asks for
// (the hide of an armadillo, leather armour under iron, a pair of arrows with no bow, a handful of coarse dirt, wool
// over the bed's three). With all 36 slots taken and none of it "junk", a stone pickaxe had no slot to be crafted
// into, and the table was set down and taken up 135 times in twelve minutes (live 2026-12-01 04:51-05:03 JST).
// Leather itself stays: it is the armour made at home when none is worn (four make boots). Leather went out two at a
// time, twice, while the Bot wore nothing (live 2026-12-10 12:59:37 and 13:00:47 JST, the kit for the nether).
const LEFTOVER = /^minecraft:(?:armadillo_scute|leather_(?:helmet|chestplate|leggings|boots)|rabbit_hide|coarse_dirt|rotten_flesh|spider_eye|string|egg|bone)$/
function leftovers (inventory) {
  if (inventory?.known !== true || inventory.uncertain) return []
  const items = (inventory.items ?? []).filter(item => item?.count > 0 && Number.isInteger(item.slot) && item.slot >= 0 && item.slot < 36)
  const bow = items.some(item => /^minecraft:(?:bow|crossbow)$/.test(item.name ?? ''))
  const wool = items.filter(item => /_wool$/.test(item.name ?? '')).sort((a, b) => b.count - a.count)
  const out = items.filter(item => LEFTOVER.test(item.name ?? '') || !bow && item.name === 'minecraft:arrow' && item.count < 16 || wool.indexOf(item) > 0)
  return out.sort((a, b) => a.count - b.count).slice(0, 1).map(item => ({ slot: item.slot, name: item.name, count: item.count }))
}

// Whole stacks to throw away: [{ slot, name, count }].
function throwable (inventory) {
  if (inventory?.known !== true || inventory.uncertain) return []
  const items = (inventory.items ?? []).filter(item => item?.count > 0 && Number.isInteger(item.slot) && item.slot >= 0 && item.slot < 36)
  const out = new Map()
  // Only whole stacks free a slot.
  for (const stack of storable(inventory)) { const item = items.find(other => other.slot === stack.slot); if (item && stack.count >= item.count) out.set(item.slot, { slot: item.slot, name: item.name, count: item.count }) }
  for (const item of items) if (JUNK.test(item.name ?? '')) out.set(item.slot, { slot: item.slot, name: item.name, count: item.count })
  // A sword or pickaxe weaker than a held working one of the same kind.
  for (const kind of ['sword', 'pickaxe']) {
    const tools = items.filter(item => new RegExp(`_${kind}$`).test(item.name ?? ''))
    const best = Math.max(0, ...tools.filter(item => (usesOf(item) ?? 99) > 2).map(item => tierOf(item.name)))
    // One working spare pickaxe stays (the best one can wear out deep underground). A pick whose wear was not received
    // is a working one: a stone pickaxe made for the rock a diamond one is kept from was thrown a minute after it was
    // made, and made again (live 2026-12-05 17:28-18:06 JST, four times on the way down to lava).
    const spare = kind === 'pickaxe' ? tools.filter(item => tierOf(item.name) < best && (usesOf(item) ?? 99) > 2).sort((a, b) => tierOf(b.name) - tierOf(a.name) || (usesOf(b) ?? 99) - (usesOf(a) ?? 99))[0] : null
    for (const item of tools) if (tierOf(item.name) < best && item !== spare) out.set(item.slot, { slot: item.slot, name: item.name, count: item.count })
    // More than two of one kind and tier: the two with the most uses stay (live 2026-12-03 04:20 JST, 13 stone pickaxes
    // filled the bag and nothing could be thrown).
    for (const tier of new Set(tools.map(item => tierOf(item.name)))) {
      // Only picks whose uses were received count here; an unreceived one is neither kept nor thrown by this rule.
      const same = tools.filter(item => tierOf(item.name) === tier && usesOf(item) != null).sort((a, b) => (usesOf(b) ?? 0) - (usesOf(a) ?? 0))
      for (const item of same.slice(2)) out.set(item.slot, { slot: item.slot, name: item.name, count: item.count })
    }
  }
  // The rock pickaxe (iron and below) with the most uses stays while it has one: a diamond pickaxe is kept from rock
  // (dig-tool), and iron-and-below tools are used to their last use. The only stone pickaxe went out with the
  // netherrack at (1898, 112, 1811), and every dig after it was refused 「適切なツルハシの装備を確認できません:
  // netherrack」 with a diamond pickaxe in the bag (live 2026-12-10 10:20:58-10:21:10 JST, nether pearl hunt).
  const rock = items.filter(item => /_pickaxe$/.test(item.name ?? '') && tierOf(item.name) <= TIER.iron && (usesOf(item) ?? 99) > 0)
  const keptRock = rock.some(item => !out.has(item.slot)) ? null : rock.sort((a, b) => (usesOf(b) ?? 99) - (usesOf(a) ?? 99) || tierOf(b.name) - tierOf(a.name))[0]
  if (keptRock) out.delete(keptRock.slot)
  // Flint and feathers make arrows, and one stack of gravel is flint to come (flint-sift.js): ten gravel and the
  // feathers went out with the rubble while the arrows asked for both (live 2026-12-05 10:49 JST).
  const gravel = items.filter(item => item.name === 'minecraft:gravel').sort((a, b) => b.count - a.count)[0]
  for (const [slot, item] of out) if (/^minecraft:(?:flint|feather)$/.test(item.name) || gravel && slot === gravel.slot) out.delete(slot)
  return [...out.values()]
}

// Where to throw from: a walkable cell 3-6 m away (farthest first). Walking
// there faces the Bot away from where it stands now, the throw carries the
// stacks on ahead, and the walk back leaves them out of pickup range (live
// 2026-11-16 23:20 JST: 18 stacks thrown at the feet were all picked up again
// within 20 seconds).
function throwSpots (cells, feet) {
  const out = []
  for (const cell of cells?.values?.() ?? []) {
    const d = Math.hypot(cell.x + 0.5 - feet.x, cell.z + 0.5 - feet.z)
    if (d >= 3 && d <= 6) out.push({ cell, d })
  }
  return out.sort((a, b) => b.d - a.d).map(entry => entry.cell)
}

// `pick`: which stacks go (throwable, or leftovers for a bag that is full of nothing throwable).
// `dig(cell)`: a dig-and-build walk to a cell, asked only when no walkable spot is in reach (discard-dig.js).
async function discardJunk ({ drop, walk = null, why = () => null, cells = () => null, getInventory, getFeet, shared, say = () => {}, now = Date.now, pick = throwable, dig = null, seal = null }) {
  const list = pick(getInventory())
  if (!list.length) return 0
  // Not again within a minute: a pickup that undid the throw must not loop (live 23:24-23:25 JST: 18 stacks every 8 s).
  if ((shared.playerDiscards ?? []).some(entry => entry.until - AGAIN_MS > now() - 60000)) return 0
  const home = getFeet()
  // Not where something was thrown before: walking there took the last throw up again, and the same three stacks went
  // out every minute or so from the side dug at (15366,62,11628) (live 2026-12-05 17:16-17:22 JST).
  const thrownAt = (shared.playerDiscards ?? []).filter(entry => entry.until > now())
  const fresh = cell => !thrownAt.some(entry => Math.hypot(cell.x + 0.5 - entry.x, cell.z + 0.5 - entry.z) <= 3 && Math.abs(cell.y - entry.y) <= 3)
  const spots = walk && home ? throwSpots(cells(), home).filter(fresh) : []
  let spot = null, dug = false
  if (walk && !spots.length && typeof dig === 'function' && home) {
    // None in reach: one is dug four cells to a side, and the throw is made from its end (discard-dig.js).
    for (const cell of require('./discard-dig').sideCells(home).filter(fresh)) if (await dig(cell)) { spot = cell; dug = true; break }
    if (spot) say(`いらない物を捨てる場所がないため、横へ掘った (${spot.x}, ${spot.y}, ${spot.z}) から捨てます`)
  }
  if (walk && !spots.length && !spot) { say('いらない物を捨てる場所がありません（3〜6m先に歩ける場所がありません。足元に捨てると拾い直すため）'); return 0 }
  // Up to three spots, farthest first (live 23:29 JST: the first walk was refused at once).
  if (!spot) for (const cell of spots.slice(0, 3)) if (await walk({ x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 })) { spot = cell; break }
  if (walk && !spot) { say(`いらない物を捨てる場所へ歩けません (${spots.slice(0, 3).map(cell => `${cell.x}, ${cell.y}, ${cell.z}`).join(' / ')})${why() ? ` ${String(why()).slice(0, 100)}` : ''}`); return 0 }
  const at = getFeet() ?? home
  let thrown = 0
  const names = []
  for (const stack of list) {
    if (!pick(getInventory()).some(item => item.slot === stack.slot && item.name === stack.name && item.count === stack.count)) continue
    try {
      const result = await drop(stack.slot, stack.count)
      if (result?.phase === 'completed') { thrown++; names.push(`${stack.name.replace('minecraft:', '')} ${stack.count}`) }
    } catch { /* the next stack */ }
  }
  // Straight back, before the pickup delay ends.
  if (spot && thrown) {
    const back = { x: Math.floor(home.x) + 0.5, y: Math.floor(home.y + 0.05), z: Math.floor(home.z) + 0.5 }
    if (!await walk(back) && typeof dig === 'function') await dig({ x: Math.floor(home.x), y: Math.floor(home.y + 0.05), z: Math.floor(home.z) })
    // A dug side is closed at its mouth, so the stacks at its end are not walked over again (discard-dig.js).
    if (dug && typeof seal === 'function') {
      const mouth = require('./discard-dig').mouthOf(home, spot)
      if (!await seal(mouth)) say(`捨てた物のある横穴の入口 (${mouth.x}, ${mouth.y}, ${mouth.z}) をふさげませんでした`)
    }
  }
  if (thrown && at) {
    const record = shared.playerDiscards = (shared.playerDiscards ?? []).filter(entry => entry.until > now())
    record.push({ x: at.x, y: at.y, z: at.z, names: list.map(stack => stack.name), until: now() + AGAIN_MS })
  }
  say(thrown ? `チェストを使えないため、いらない物を ${thrown} 枠捨てました（${names.slice(0, 8).join('、')}${names.length > 8 ? ' ほか' : ''}${spot ? `、${spot.x}, ${spot.y}, ${spot.z} から` : ''}）` : `いらない物を捨てられません（${list.length} 枠）`)
  return thrown
}

// Drops near where the same things were thrown are not walked back for.
function discarded (shared, drop, now = Date.now()) {
  const name = drop?.name ?? drop?.item?.name
  if (!drop?.position || !Array.isArray(shared?.playerDiscards)) return false
  return shared.playerDiscards.some(entry => entry.until > now && Math.hypot(drop.position.x - entry.x, drop.position.y - entry.y, drop.position.z - entry.z) <= 6 && (!name || entry.names.some(other => other === name || other === `minecraft:${name}`)))
}

module.exports = { throwable, leftovers, throwSpots, discardJunk, discarded }
