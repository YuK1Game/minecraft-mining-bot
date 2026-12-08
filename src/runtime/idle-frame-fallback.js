'use strict'

// The idle input's frame when its own physics model refuses the pose.
//
// On Bedrock the server ticks the player only on the client's input: while no frame is sent the player neither falls
// nor regenerates. The idle model threw on every first frame (a body 0.0002 into a watered wall's column), the stream
// stopped at once each time, and the Bot hung 1.2 m above the floor at health 3.9 for over 25 minutes with hunger 20
// (live 2026-12-09 00:03-00:28 JST, (15342.3, 80.2, 11520.7), 「Entering a waterlogged slab is unsupported」).
// Then a neutral frame at the position the server sent goes out instead: no movement asked, no prediction published,
// and the server's own physics and correction say where the Bot is. The next frame models again from that.
const SAY_MS = 60000

function stationaryFrame ({ state, error, shared = {}, log = () => {}, now = Date.now }) {
  const at = state?.rawServerPosition ?? state?.position
  if (!at || ![at.x, at.y, at.z].every(Number.isFinite)) throw error
  const message = String(error?.message ?? error).slice(0, 160)
  shared.idleFrameFallback = { at: now(), error: message, count: (shared.idleFrameFallback?.count ?? 0) + 1 }
  if (now() - (shared.idleFrameFallbackSaidAt ?? -Infinity) >= SAY_MS) {
    shared.idleFrameFallbackSaidAt = now()
    log(`待機中の動きを予測できないため、止まったままの入力を送ってサーバーの位置を待ちます（${message}）`)
  }
  const controls = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }
  return { position: { x: at.x, y: at.y, z: at.z }, delta: { x: 0, y: 0, z: 0 }, controls, inputFlags: [] }
}

module.exports = { stationaryFrame, SAY_MS }
