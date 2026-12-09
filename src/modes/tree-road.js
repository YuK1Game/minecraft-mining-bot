'use strict'

// The dig-and-stack road to the foot of a trunk that no walk leads to.
//
// The gathering walks to a trunk's foot and cuts from there (dragon-supply-gather.js `collect`, dragon-tree.js). With
// no walk to the foot, each log of the trunk was asked from where the Bot stood and answered 「射程内の採掘面への視線が
// 遮られているか、未取得です」, one after the other, and the tree was passed over. Live 2026-12-09 20:43-20:45 JST by
// the overworld gate (15462, 72, 11654): the Bot stood at Y72 over an oak whose trunk ran from Y63 to Y70 one block
// away (seven logs refused in twenty seconds, one taken from above), then two more trees the same way, with the
// tunnel's pickaxes waiting on a stick. The road for trees was laid only to within eight blocks of a tree farther than
// twelve (supply-roam.js `buildTo`), and from its end the walk to the foot failed again ((15477, 63, 11650) at 20:45:29).
// User 2026-11-18: 「移動場所ルートが見つからないときは、『ブロックを積み上げて移動できるか』『掘って移動できるか』も
// 計算してください」.
// Here: one road a trunk, to a cell beside its foot at the foot's height (player-build-walk.js: it digs ground and
// stacks, never leaves or logs). A trunk the road did not reach is not asked again for REST_MS.
const { createBuildWalk } = require('./player-build-walk')

const REST_MS = 10 * 60000

// A cell to stand in to cut the lowest log: beside the trunk, not in it, at about its foot's height.
function beside (cell, foot) {
  const dx = Math.abs(cell.x - foot.x), dz = Math.abs(cell.z - foot.z)
  return dx + dz >= 1 && dx + dz <= 2 && Math.abs(cell.y - foot.y) <= 1
}

// true: the Bot stands beside the trunk's foot now. `outside(cell)`: cells the road may end in.
async function trunkRoad (ctx, foot, { now = ctx.now ?? Date.now, outside = () => true, build = null } = {}) {
  if (!foot || typeof ctx.hands?.block !== 'function' || ctx.cancelled?.()) return false
  const shared = ctx.shared ?? {}, tried = shared.treeRoadTried ??= {}
  const t = now(), id = `${foot.x},${foot.y},${foot.z}`
  for (const key of Object.keys(tried)) if (!(t - tried[key] < REST_MS)) delete tried[key]
  if (tried[id] != null) return false
  tried[id] = t
  ctx.log?.(`プレイヤーモード: 原木 (${foot.x}, ${foot.y}, ${foot.z}) の根元へ歩く道がないため、掘る・積む道で幹の横へ向かいます`)
  const walk = build ?? createBuildWalk({ hands: ctx.hands, getHouse: () => shared.playerHouse, log: ctx.log })
  let went = null
  try { went = await walk({ x: foot.x, y: foot.y, z: foot.z }, { done: cell => beside(cell, foot) && outside(cell) !== false, aborted: ctx.cancelled }) } catch { went = null }
  if (went?.ok !== true && !ctx.cancelled?.()) ctx.log?.(`プレイヤーモード: 原木 (${foot.x}, ${foot.y}, ${foot.z}) の幹の横へ掘る・積む道でも着けませんでした（${String(went?.reason ?? went?.code ?? '道なし').slice(0, 60)}）。${Math.round(REST_MS / 60000)} 分はこの木をほかの木のあとにします`)
  return went?.ok === true
}

module.exports = { trunkRoad, beside, REST_MS }
