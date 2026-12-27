'use strict'

// Both the forest shelter and the gate screen use loose building
// material first and leave enough cobblestone for the journey back.
const { clicks } = require('../house/house-steps')
const { floorOk } = require('./tunnel-cells')
const material = /^minecraft:(?:netherrack|dirt|cobbled_deepslate)$/
const cobble = 'minecraft:cobblestone'
const { COBBLE_KEEP } = require('./tunnel-picks')
const read = (get, p, up = 0) => get(p.x, p.y + up, p.z)
const full = b => floorOk(b) && !/fence|wall|stairs|slab|chest|door|sand$|gravel/.test(b.name)

function available (ctx) {
  const bag = ctx.runtime.inventory?.()
  if (!bag?.known || bag.uncertain || ctx.shared.inventoryUncertain) return 0
  // The first trip digs a tunnel. A return trip need not dig any rock.
  const extra = Math.max(0, heldBlocks(bag.items, cobble) - COBBLE_KEEP)
  return bag.items.reduce((sum, i) => sum + (material.test(i?.name) && i.count > 0 ? i.count : 0), extra)
}
const heldBlocks = (items, name) => items.reduce((sum, i) => sum + (i?.name === name && i.count > 0 ? i.count : 0), 0)

async function put (ctx, post, p, active) {
  const { interactions, inventory } = ctx.operations
  const stock = () => {
    const items = ctx.runtime.inventory().items
    const rock = items.filter(i => i?.count > 0 && material.test(i.name))
    if (rock.length || heldBlocks(items, cobble) <= COBBLE_KEEP) return rock
    return items.filter(i => i?.name === cobble && i.count > 0)
  }
  let item = stock().find(i => i.slot < 9)
  if (!item && stock().length && active()) {
    await inventory.equip(stock()[0].slot)
    item = stock().find(i => i.slot < 9)
  }
  if (!item || !active()) return false
  const count = () => heldBlocks(ctx.runtime.inventory().items, item.name)
  for (const c of clicks(ctx.getBlock, { position: p })) {
    if (!full(read(ctx.getBlock, c.clicked))) continue
    const eye = ctx.getFeet()
    const front = (eye.x - c.clicked.x - 0.5) * (p.x - c.clicked.x) +
      (eye.y + 1.62 - c.clicked.y - 0.5) * (p.y - c.clicked.y) + (eye.z - c.clicked.z - 0.5) * (p.z - c.clicked.z)
    if (front <= 0.5) continue
    const options = { ...c, position: p, slot: item.slot }
    if (!interactions.previewPlaceAgainst(options)?.ready || !active()) continue
    const before = count()
    post.awaiting = { p, name: item.name, before }
    const result = await interactions.placeAgainst(options)
    if (!active() || result?.confirmedBy !== 'server_block_and_inventory' ||
        read(ctx.getBlock, p)?.name !== item.name || count() !== before - 1) return false
    delete post.awaiting
    return true
  }
  return false
}

module.exports = { full, read, available, heldBlocks, put }
