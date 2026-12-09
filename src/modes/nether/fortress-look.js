'use strict'

// Where the tunnel ends by the fortress's predicted place, the bricks are looked for over the whole height.
//
// The walk's own look (dragon-nether-route.js `findBricks`) reads eight blocks up and down from the feet: enough on
// the fortress's floor, not from a tunnel that ends under the roof with a cavern below, or in rock beside it. Without
// this look the guess was dropped as "reached, no bricks" from wherever the tunnel stopped. The nearest mass of
// bricks found becomes `nether.fortress` (the walk and the tunnel aim at it from then on), and the line says where it
// lies from the feet, or that the place holds none, with how much of it was not received.
const RADIUS = 40
const MIN_Y = 34
const MAX_Y = 112
const isBrick = b => b?.known === true && /^minecraft:nether_bricks?$/.test(b.name ?? '')

function lookForBricks (getBlock, at, { radius = RADIUS, every = 2 } = {}) {
  let best = null, unknown = 0, read = 0
  for (let x = at.x - radius; x <= at.x + radius; x += every) for (let z = at.z - radius; z <= at.z + radius; z += every) for (let y = MIN_Y; y <= MAX_Y; y++) {
    const b = getBlock(x, y, z)
    read++
    if (b?.known !== true) { unknown++; continue }
    if (!isBrick(b) || !isBrick(getBlock(x + 1, y, z)) || !isBrick(getBlock(x, y, z + 1))) continue
    const d = Math.hypot(x - at.x, y - at.y, z - at.z)
    if (!best || d < best.d) best = { x, y, z, d }
  }
  return { brick: best ? { x: best.x, y: best.y, z: best.z } : null, unknown, read }
}

// Called once when the tunnel toward the predicted place ends within sight of it. Returns the brick cell or null.
// `onWay`: the same look taken every few steps of the tunnel (fortress-tunnel.js `lookOnWay`), every fourth column
// (a fortress's pieces are five and more wide) and with no line when the place holds none.
function lookAtTunnelEnd (ctx, nether, at, { onWay = false } = {}) {
  if (!nether || nether.fortress) return nether?.fortress ?? null
  const { brick, unknown, read } = lookForBricks(ctx.getBlock, at, onWay ? { every: 4 } : {})
  const notReceived = unknown ? `・受信していないマス ${Math.round(unknown / read * 100)}%` : ''
  if (!brick) {
    if (!onWay) ctx.log?.(`プレイヤーモード: 地下通路の終わり（${at.x}, ${at.y}, ${at.z}）のまわり ${RADIUS}m に要塞のレンガは見当たりません（Y${MIN_Y}〜${MAX_Y}${notReceived}）`)
    return null
  }
  nether.fortress = brick
  const side = (n, plus, minus) => n ? `${n > 0 ? plus : minus} ${Math.abs(n)}` : null
  const where = [side(brick.x - at.x, '東', '西'), side(brick.z - at.z, '南', '北'), side(brick.y - at.y, '上', '下')].filter(Boolean).join('・')
  ctx.log?.(`プレイヤーモード: 要塞のレンガを見つけました（${brick.x}, ${brick.y}, ${brick.z}・地下通路の${onWay ? '途中' : '終わり'} ${at.x}, ${at.y}, ${at.z} から ${where || '同じ所'}${notReceived}）`)
  return brick
}

module.exports = { lookForBricks, lookAtTunnelEnd, RADIUS }
