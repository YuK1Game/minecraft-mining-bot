'use strict'

// Small observations of received packets that only write host.shared, called once from runtime.js `applyPacket` (not
// while a reload replays the cached packets), so that runtime.js grows no line for each new one. NAMES are packets that
// only these read: runtime.js registers them with the host.
const { observeBrewing } = require('../modes/dragon-brew-window')
const { observeOwnFire } = require('../modes/dragon-heal-escape')
const bedAnswer = require('../modes/house/bed-answer')

const NAMES = [...bedAnswer.NAMES]

function observe (host, name, packet) {
  observeBrewing(host, name, packet)
  if (name === 'set_entity_data') observeOwnFire(host, packet)
  bedAnswer.observe(host, name, packet)
}

module.exports = { observe, NAMES }
