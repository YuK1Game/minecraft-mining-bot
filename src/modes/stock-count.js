'use strict'

// One count of what the Bot has: carried, and in the chests it remembers (player-chest-index.js).
//
// Before this, about twenty steps read `shared.playerChestMemory` each with its own loop, and they disagreed:
// - a large chest is remembered under both its halves with the same slots, and some loops counted it twice (gold for
//   boots read 37 nuggets where 29 were, live 2026-12-11 00:13 JST; the wood reserve and the bed's wool did the same);
// - some compared the whole item name, some the kind (`food`, `planks`, `log`: dragon-supply-kit.js `matches`);
// - the memory holds only the chests of the dimension the Bot is in, so in the nether the home's chests counted 0
//   (pearls 8/14 where 14 were, six of them at home, live 2026-12-11 18:08 JST).
// Here the chests are walked once (a large chest once), an item is matched by `matches`, and the home's chests of the
// overworld are read from the chest index file when the Bot is elsewhere.
const path = require('node:path')
const fs = require('node:fs')
const { matches } = require('./dragon-supply-kit')

const HOME_M = 48, HOME_DY = 8
// A chest of the home: the ones the supplies take from over the house's own way (HOME_M of its origin, on its floors).
const homeChest = (origin, pos) => !!origin && !!pos && Math.hypot(pos.x - origin.x - 3, pos.z - origin.z - 3) <= HOME_M && Math.abs(pos.y - origin.y) <= HOME_DY
const bare = name => String(name ?? '').replace(/^minecraft:/, '')
const FILE_MS = 30000

function dimensionOf (ctx) {
  try { return ctx?.runtime?.raw?.()?.dimension ?? null } catch { return null }
}

// The remembered chests: [{ pos, slots, home }], a large chest once (its two halves are side by side on one level and
// were read with the same slots). With no house known, `home` takes every chest (as the counts did before).
function chests (shared, { home = false } = {}) {
  const origin = shared?.playerHouse?.origin ?? null
  const out = []
  for (const [key, slots] of shared?.playerChestMemory?.seen ?? []) {
    if (!Array.isArray(slots)) continue
    const [x, y, z] = String(key).split(',').map(Number)
    const pos = { x, y, z }, isHome = [x, y, z].every(Number.isFinite) && homeChest(origin, pos)
    if (home && origin && !isHome) continue
    const sign = JSON.stringify(slots.map(slot => slot ? [slot.name, slot.count] : null))
    if (out.some(c => c.pos.y === y && Math.abs(c.pos.x - x) + Math.abs(c.pos.z - z) === 1 && c.sign === sign)) continue
    out.push({ pos, slots, home: isHome, sign })
  }
  return out.map(({ pos, slots, home }) => ({ pos, slots, home }))
}

// How many of `name` (a kind as `matches` reads it) the rows hold.
const countRows = (name, rows) => (rows ?? []).reduce((sum, row) => sum + (matches(bare(name), row) ? row.count : 0), 0)

// The overworld home chests from the chest index file: [{ pos, items: { name: count } }], or null. Read at most once a
// FILE_MS (`shared.stockFile`).
function filedHome (ctx, { now = Date.now, read = file => fs.readFileSync(file, 'utf8') } = {}) {
  const shared = ctx?.shared, origin = shared?.playerHouse?.origin
  let realm = null
  try { realm = ctx?.runtime?.raw?.()?.realm?.id ?? null } catch { realm = null }
  if (!shared || !origin || realm == null) return null
  const cached = shared.stockFile
  if (cached && cached.realm === String(realm) && now() - cached.at < FILE_MS) return cached.chests
  let list = null
  try {
    const file = require('./player-chest-index').indexFile(path.join(__dirname, '..', '..'), String(realm))
    const data = JSON.parse(read(file).replace(/^﻿/, ''))
    list = []
    for (const chest of Object.values(data?.chests ?? {})) {
      if (chest?.dimension !== 'overworld' || !chest.position || !homeChest(origin, chest.position)) continue
      list.push({ pos: chest.position, items: chest.items ?? {} })
    }
  } catch { list = null }
  shared.stockFile = { realm: String(realm), at: now(), chests: list }
  return list
}

// What the remembered chests hold of `name`. `home`: the home's chests only. `ctx` (optional): with it, a count of the
// home asked from outside the overworld reads the overworld's chest index file.
function stored (shared, name, { home = false, ctx = null, now = Date.now, read } = {}) {
  const dim = ctx ? dimensionOf(ctx) : 'overworld'
  if (home && dim && dim !== 'overworld') {
    const filed = filedHome(ctx, { now, read })
    if (!filed) return 0
    // The file keeps a total per item name; a kind sums the names it covers.
    return filed.reduce((sum, chest) => sum + Object.entries(chest.items).reduce((n, [item, count]) => n + (matches(bare(name), { name: item, count: Number(count) || 0 }) ? Number(count) : 0), 0), 0)
  }
  try { shared?.playerChestMemory?.ensure?.() } catch { /* read on the next look */ }
  return chests(shared, { home }).reduce((sum, chest) => sum + countRows(name, chest.slots), 0)
}

// What the bag holds of `name`, or 0 while the bag is not received.
function carried (ctx, name) {
  const inventory = ctx?.runtime?.inventory?.()
  if (inventory?.known !== true) return 0
  return countRows(name, inventory.items)
}

// Carried and stored together.
const total = (ctx, name, options = {}) => carried(ctx, name) + stored(ctx?.shared, name, { ...options, ctx })

module.exports = { chests, stored, carried, total, countRows, homeChest, filedHome, HOME_M }
