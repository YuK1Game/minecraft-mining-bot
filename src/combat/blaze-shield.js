'use strict'

// Uses only the normal, already owned aim stream. Its stop() resets the
// stationary hold and the next walking frame releases sneak. There is no
// shield success receipt here; damage and item wear are still authoritative.
function brace (input, { state, target }, postArmor) {
  if (target?.entityType !== 'minecraft:blaze' || state?.dimension !== 'nether' ||
      target.dimension !== state.dimension || !postArmor || !input.setStationarySneak) return
  let gear
  try { gear = postArmor(state) } catch { gear = null }
  input.setStationarySneak(gear?.known === true && gear.offhand?.name === 'minecraft:shield')
}

module.exports = { brace }
