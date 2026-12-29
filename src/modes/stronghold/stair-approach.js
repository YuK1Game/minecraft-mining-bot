'use strict'

// The selected entrance can be across a ravine, or on the other side
// of a ridge. Follow the normal walking, cutting and bridging rules.
const { createBuildWalk } = require('../player-build-walk')
const { distance } = require('../dragon-stronghold-navigation')
const { createCombatExposure } = require('../../combat/combat-exposure')
const { refusal } = require('./water-crossing')
const { receipt } = require('./stand-receipt')

async function approach (ctx, head, scope) {
  // A destination under a ledge can remain near a stray all day. Check
  // exposure from each actual stance and let combat preempt every step.
  const sight = createCombatExposure({ world: { getBlock: ctx.getBlock }, solidCover: true })
  const covered = (at, e) => /^minecraft:(?:stray|skeleton)$/.test(e.entityType) &&
    distance(at, e.position) > 5 && sight.bodySight({ ...at, y: at.y + 1.62 }, e) === false
  const stop = () => refusal(ctx, scope, covered)
  const reason = stop()
  if (reason) return '要塞の階段へ向かう前に周囲を確認します。' + reason
  const proof = await receipt(ctx, scope, { radius: 0.2, operationId: 'stronghold_stair_approach' })
  if (!proof?.valid() || stop()) return '階段への経路を調べるため現在位置を照合しています。'
  const low = Math.min(Math.floor(proof.feet.y), head.y) - 1
  const walk = createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared.playerHouse, log: ctx.log })
  const out = await walk(head, {
    done: q => q.x === head.x && q.y === head.y && q.z === head.z,
    aborted: () => !!stop(),
    limits: {
      pad: 5, rise: 5, maxNodes: 12000, greed: 2, allowShaft: false, allowBridge: true,
      canStep: (_from, to) => to.y >= low
    }
  })
  return out?.ok ? '要塞の階段の入口で足元を照合します。'
    : '受信した足場を使って要塞の階段への道を作ります。'
}

module.exports = { approach }
