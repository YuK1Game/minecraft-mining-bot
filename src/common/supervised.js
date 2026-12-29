'use strict'

// --auto alone is also used by auto:once. Only the actual enrolling
// parent can start another worker after an unexpected disconnect.
function supervised ({ args, parent, supervisor, connected } = {
  args: process.argv.slice(2), parent: process.ppid, supervisor: process.env.MINECRAFT_BOT_KEEP_ALIVE_PID,
  connected: process.connected === true && typeof process.send === 'function'
}) {
  return args.includes('--dashboard') ? connected === true :
    args.includes('--auto') && Number.isSafeInteger(parent) && parent > 0 && supervisor === String(parent)
}

module.exports = { supervised }
