'use strict'

// Connection-owned observations. Behaviour modules may be recreated; raw
// server recipe/stack IDs and open-container state belong to this connection.
function createSessionCache ({ onInventoryInvalidated = () => {} } = {}) {
  let startGame = null
  let dimension = null
  let registry = null
  let recipes = []
  let inventory = null
  const inventorySlots = new Map()
  let container = null
  let hotbar = null
  let revision = 0
  // A confirmed death ends the inventory observations of this life. Keep the
  // connection's registry and recipes, but never replay its old stack IDs.
  function invalidateInventory () {
    inventory = null; inventorySlots.clear(); container = null; hotbar = null
    revision++
    onInventoryInvalidated()
  }
  function observe (name, packet) {
    if (name === 'death_info') { invalidateInventory(); return }
    revision++
    if (name === 'start_game') {
      startGame = packet
      dimension = null; registry = null; recipes = []; inventory = null; inventorySlots.clear(); container = null; hotbar = null
    } else if (name === 'change_dimension') { dimension = packet; container = null }
    else if (name === 'item_registry') registry = packet
    else if (name === 'crafting_data') {
      if (packet.clear_recipes) recipes = []
      if (recipes.length >= 32) throw new Error('レシピの更新数が多すぎるため行動の再読み込みを停止します。')
      recipes.push(packet)
    } else if (name === 'inventory_content' && (packet.window_id === 0 || packet.window_id === 'inventory')) {
      inventory = { ...packet, input: [...packet.input] }
      inventorySlots.clear()
    } else if (name === 'inventory_slot' && (packet.window_id === 0 || packet.window_id === 'inventory')) {
      if (Number.isInteger(packet.slot) && packet.slot >= 0 && packet.slot < 36) {
        if (inventory) inventory.input[packet.slot] = packet.item
        else inventorySlots.set(packet.slot, { ...packet })
      }
    } else if (name === 'container_open') container = packet
    else if (name === 'container_close' && container?.window_id === packet.window_id) container = null
    else if (name === 'player_hotbar') hotbar = packet
  }
  function replay (receive) {
    if (startGame) receive('start_game', startGame)
    if (dimension) receive('change_dimension', dimension)
    if (registry) receive('item_registry', registry)
    for (const recipe of recipes) receive('crafting_data', recipe)
    if (inventory) receive('inventory_content', { ...inventory, input: [...inventory.input] })
    // A partial new-life receipt must stay partial across behaviour reloads.
    // Synthesizing inventory_content here would make unreceived slots empty.
    else for (const packet of inventorySlots.values()) receive('inventory_slot', { ...packet })
    if (hotbar) receive('player_hotbar', hotbar)
    if (container) receive('container_open', container)
  }
  return { observe, replay, invalidateInventory, snapshot: () => ({ revision, startGameKnown: startGame !== null, registryKnown: registry !== null, recipePackets: recipes.length, inventoryKnown: inventory !== null, openContainer: container ? { id: container.window_id, type: container.window_type } : null }) }
}

module.exports = { createSessionCache }
