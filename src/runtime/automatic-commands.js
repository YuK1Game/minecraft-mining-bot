'use strict'

// Automatic player work must also be playable with cheats off. Do not send
// a probe first, or change the world's clock even if this account is an op.
function automaticCommands (host) {
  return host.shared.botMode !== 'player' && host.shared.autoWanted !== true &&
    host.meta?.startGame?.enable_commands !== false
}

module.exports = { automaticCommands }
