'use strict'

// The worn armour with its durability. The armour operation (actions/armor.js) reports only the names of the worn
// pieces; the durability comes from the inventory inspection's received NBT (inventory-inspection.js). Without it
// the nether's armour check (dragon-nether-armor.js) saw every piece as fresh and the Bot set off for the nether with
// a chestplate at 13 of 240 (live 2026-12-07 20:20 JST).
function wornWithWear (armor, inspected) {
  if (!armor || !Array.isArray(armor.worn) || !Array.isArray(inspected?.slots)) return armor
  const worn = armor.worn.map(piece => {
    const seen = inspected.slots.find(slot => slot?.piece === piece?.piece)
    const bare = name => String(name ?? '').replace(/^minecraft:/, '')
    if (!piece?.name || bare(seen?.name) !== bare(piece.name) || seen.durabilityKnown !== true) return piece
    return { ...piece, durabilityKnown: true, durabilityRemaining: seen.durabilityRemaining, maxDurability: seen.maxDurability }
  })
  return { ...armor, worn }
}

function readWornArmor (rt) {
  const armor = rt.armor?.snapshot() ?? null
  try { return wornWithWear(armor, rt.inventoryInspection?.snapshot?.()?.armor) } catch { return armor }
}

module.exports = { wornWithWear, readWornArmor }
