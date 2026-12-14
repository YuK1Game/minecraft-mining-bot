'use strict'

const VERSION_MISMATCH_EXIT = 74
const MISMATCH_REASONS = new Set(['outdated_client', 'outdated_server', 'version_mismatch', 'edition_version_mismatch', 'conn_protocol_version', 'level_newer_than_exe_version'])
const PHASES = new Set(['authenticating', 'selecting_realm', 'connecting', 'joined', 'spawned'])

function describeDisconnect (packet, { version, phase }) {
  // Bedrock may suppress the free-text message; the enum is still present.
  // Never guess a version mismatch from an empty string or copy opaque payloads.
  const reason = typeof packet?.reason === 'string' && /^[a-z0-9_]{1,64}$/.test(packet.reason)
    ? packet.reason
    : Number.isSafeInteger(packet?.reason) ? packet.reason : 'unknown'
  const mismatch = MISMATCH_REASONS.has(reason)
  return {
    code: mismatch ? 'REALM_PROTOCOL_MISMATCH' : 'REALM_SERVER_DISCONNECT',
    version,
    phase: PHASES.has(phase) ? phase : 'unknown',
    reason,
    hidden: packet?.hide_disconnect_reason === true
  }
}

module.exports = { describeDisconnect, VERSION_MISMATCH_EXIT }
