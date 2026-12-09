'use strict'

// The way to the seed-predicted nether fortress goes under the ground: down from the gate to TUNNEL_Y, along a tunnel
// to below the fortress, then up into it (user 2026-12-07 21:47 JST: 「直接、ネザー要塞に行くのではなく、地面を深く掘って
// ネザー要塞の真下に繋いで上に登る形にしてください」「直下掘り、真上掘りのときに溶岩に当たらないような座標で調整してください」).
// Five trips over the basalt delta by the gate died to magma cubes and ghasts (2026-12-07 18:12-19:42 JST).
//
// One step a call: the next feet cell is one block toward the goal (down a stair, level, or up a stair). Every cell
// to open and its six neighbours must be received and free of lava, fire and magma, and nothing that falls may stand
// over an opened cell; a step that fails this is moved sideways (the shaft and the tunnel shift round the lava), and
// a column refused once is not tried again. The tunnel stays dug, so the next trip walks it.
const TUNNEL_Y = 40 // feet; the lava sea's surface is Y31
const RISE_FROM = 40 // horizontal distance to the goal where the climb starts
const STUCK_LIMIT = 3
const DIG_TRIES = 4
const WALLED_M = 16
const PLAN_V = 3
const CEILING_Y = 110 // the nether's bedrock roof is at Y127
// Steps the tunnel may take back along its own dug cells when lava closes every way on (see `backUp`).
const BACKTRACK_LIMIT = 32
// Lava round the tunnel's level on every side: the level is raised by LEVEL_STEP, up to LEVEL_RAISES times, and the
// tunnel goes on above the lava (live 2026-12-08 21:40-21:44 JST, 32 steps back at Y48-49 by (1935, 49, 1489), every
// way on beside lava, 「地下通路をここまでにします」 49 times).
const LEVEL_STEP = 10
const LEVEL_RAISES = 3

const key = p => `${p.x},${p.y},${p.z}`
const LAVA = /lava|fire|magma/
const FALLS = /^minecraft:(?:gravel|sand|red_sand|.*concrete_powder|anvil|pointed_dripstone)$/
const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const isAir = b => b?.known === true && AIR.test(b.name ?? '') && !b.extra?.length
const SIDES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]

function cellIssue (getBlock, p) {
  const b = getBlock(p.x, p.y, p.z)
  if (b?.known !== true) return 'unknown'
  if (LAVA.test(b.name ?? '') || b.extra?.some(layer => /lava|water/.test(layer?.name ?? ''))) return 'lava'
  for (const [dx, dy, dz] of SIDES) {
    const n = getBlock(p.x + dx, p.y + dy, p.z + dz)
    if (n?.known !== true) return 'unknown'
    if (LAVA.test(n.name ?? '') || n.extra?.some(layer => /lava/.test(layer?.name ?? ''))) return 'lava'
  }
  const above = getBlock(p.x, p.y + 1, p.z)
  if (FALLS.test(above?.name ?? '')) return 'falling'
  return null
}

const floorOk = b => b?.known === true && b.boundingBox === 'block' && !LAVA.test(b.name ?? '') && !b.extra?.length

// The cells a move from `at` to `next` opens, and the floor it stands on.
function stepCells (at, next) {
  if (next.y < at.y) return { open: [next, { ...next, y: next.y + 1 }, { ...next, y: next.y + 2 }], floor: { ...next, y: next.y - 1 } }
  if (next.y > at.y) return { open: [{ ...at, y: at.y + 2 }, next, { ...next, y: next.y + 1 }], floor: { ...next, y: next.y - 1 } }
  return { open: [next, { ...next, y: next.y + 1 }], floor: { ...next, y: next.y - 1 } }
}

function checkStep (getBlock, at, next) {
  const { open, floor } = stepCells(at, next)
  if (!floorOk(getBlock(floor.x, floor.y, floor.z))) return { ok: false, why: 'floor' }
  for (const p of open) {
    const why = cellIssue(getBlock, p)
    if (why) return { ok: false, why }
  }
  return { ok: true, open }
}

// Next feet cells to try, best first: toward the goal on the longer axis, then the shorter, then sideways.
function candidates (at, goal, dy) {
  const ex = goal.x - at.x, ez = goal.z - at.z
  const major = Math.abs(ex) >= Math.abs(ez) ? [Math.sign(ex) || 1, 0] : [0, Math.sign(ez) || 1]
  const minor = major[0] ? [0, Math.sign(ez) || 1] : [Math.sign(ex) || 1, 0]
  const dirs = [major, minor, [-minor[0], -minor[1]]]
  const out = []
  for (const y of [dy, ...(dy ? [0] : [])]) for (const [dx, dz] of dirs) out.push({ x: at.x + dx, y: at.y + y, z: at.z + dz })
  // Last, one level step away from the goal: round a lava pocket as wide as the tunnel's side steps, the way on lies
  // behind the first cells of the sidestep (live 2026-12-08 21:22 JST, lava ahead and on both sides at (1935, 49, 1489)).
  out.push({ x: at.x - major[0], y: at.y, z: at.z - major[1], away: true })
  return out
}

// Out of the rock: the Bot stands in an open space it did not dig (the fortress corridor, or a cave or the open
// ground beside it), with room for its head.
function emerged (getBlock, at, dug) {
  return !dug.has(key(at)) && isAir(getBlock(at.x, at.y, at.z)) && isAir(getBlock(at.x, at.y + 1, at.z))
}

// One step toward `goal` ({x, z}). Returns a pending result, or null when the tunnel has done its part (the Bot is
// up in the fortress or out of the rock by it) or cannot go on; `nether.fortressTunnel` keeps the plan.
async function tunnelStep (ctx, nether, at, goal, { pending, walk, recordStep }) {
  const getBlock = ctx.getBlock
  let plan = nether.fortressTunnel
  // The cells dug on an earlier trip stay known as dug, so walking the old tunnel is never taken for open ground.
  // A plan of an older rule (PLAN_V) starts again with its dug cells: its refusals and its end were that rule's.
  if (!plan || plan.goal.x !== goal.x || plan.goal.z !== goal.z || plan.v !== PLAN_V) plan = nether.fortressTunnel = { v: PLAN_V, goal: { x: goal.x, z: goal.z }, refused: [], dug: plan?.dug ?? [], stuck: 0 }
  // A tunnel ended walled in is begun again once the Bot is WALLED_M away from where it ended (the walk above went
  // round the lava): the rest of the way still goes under the ground.
  if (plan.done && plan.walled && Math.hypot(at.x - plan.walled.x, at.z - plan.walled.z) >= WALLED_M) { delete plan.done; delete plan.walled; plan.stuck = 0 }
  // Still inside its own tunnel with steps back left: the tunnel backs up instead of handing the Bot to the walk above,
  // which finds no ground to walk from the bottom of a dug stair (live 2026-12-08 21:22-21:31 JST, (1935, 49, 1489),
  // 「崖と溶岩を避けて別の通路を探します」 nine minutes after 「地下通路の先が溶岩などで囲まれている」).
  if (plan.done && plan.walled && ((plan.backtracks ?? 0) < BACKTRACK_LIMIT || (plan.raises ?? 0) < LEVEL_RAISES) && new Set(plan.dug).has(key(at))) { delete plan.done; delete plan.walled; plan.stuck = 0 }
  // A new trip (the Bot back from the gate after a death, WALLED_M or more from where the tunnel last stood) starts at
  // the plain level with its raises and steps back unused: after the 21:59 death the next trip began at the gate with
  // two of three raises spent and climbed to Y93 within three seconds (live 2026-12-08 22:43:29-22:43:32 JST).
  if (plan.lastAt && Math.hypot(at.x - plan.lastAt.x, at.z - plan.lastAt.z) >= WALLED_M) { delete plan.level; delete plan.raises; delete plan.raisedAt; delete plan.backtracks; plan.stuck = 0 }
  plan.lastAt = { x: at.x, y: at.y, z: at.z }
  if (plan.done) return null
  // Gold ore that touches the tunnel is taken on the way, for the next pair of boots (tunnel-gold.js).
  const gold = await require('./tunnel-gold').mineGoldBeside(ctx, plan, at, { cellIssue, pending })
  if (gold) return gold
  const dug = new Set(plan.dug), refused = new Set(plan.refused)
  const flat = Math.hypot(goal.x - at.x, goal.z - at.z)
  // Up into the fortress's open corridor (or out of the rock beside it), or as high as the nether lets a climb go.
  const level = plan.level ?? TUNNEL_Y
  if (flat <= RISE_FROM && at.y >= level + 2 && emerged(getBlock, at, dug) || at.y >= CEILING_Y) {
    plan.done = true
    ctx.log?.(`プレイヤーモード: 地下通路から要塞の近くへ出ました（${at.x}, ${at.y}, ${at.z}）`)
    return null
  }
  const dy = flat > RISE_FROM ? (at.y > level ? -1 : at.y < level ? 1 : 0) : 1
  let chosen = null, unknown = false
  const whys = []
  for (const next of candidates(at, goal, dy)) {
    // A cell already opened is walked back into only when it brings the Bot nearer: round a lava pocket the sidestep
    // keeps to one side instead of swinging between two cells.
    if (refused.has(key(next)) || dug.has(key(next)) && Math.hypot(goal.x - next.x, goal.z - next.z) > flat - 0.5) { whys.push([next, refused.has(key(next)) ? 'refused' : 'dug']); continue }
    const check = checkStep(getBlock, at, { x: next.x, y: next.y, z: next.z })
    // A step away from the goal leaves a dead end: the cell left is not walked back into.
    if (check.ok) { if (next.away) refused.add(key(at)); chosen = { next: { x: next.x, y: next.y, z: next.z }, open: check.open }; break }
    whys.push([next, check.why])
    if (check.why === 'unknown') { unknown = true; continue }
    refused.add(key(next))
  }
  plan.refused = [...refused].slice(-400)
  if (!chosen) {
    if (unknown) return pending('地下通路の先の地形を受信しています')
    // Which way was closed by what, once a cell: 「溶岩を避けて地下通路の向きを変えます」 alone did not say whether the
    // way on lacked a floor, met lava or was a cell given up before (live 2026-12-09 17:33 JST, by the gate).
    if (plan.saidClosed !== key(at)) {
      plan.saidClosed = key(at)
      ctx.log?.(`プレイヤーモード: 地下通路の次の一歩がありません（${at.x}, ${at.y}, ${at.z}・${whys.map(([p, why]) => `${p.x - at.x},${p.y - at.y},${p.z - at.z} ${CLOSED[why] ?? why}`).join('、')}）`)
    }
    plan.stuck++
    if (plan.stuck >= STUCK_LIMIT) {
      const back = await backUp(ctx, nether, plan, at, dug, refused, { walk, recordStep })
      if (back) return pending(back)
      // A raise from the cell the last raise was made at is not made: that level was not reached by one step, and the
      // next would only spend the rest (live 2026-12-09 03:03 JST, at the gate (1932, 73, 1454) the portal's obsidian
      // and lava closed every way, Y83 → Y93 → Y103 within four seconds, then 「決め直し 217 回」 for 15 minutes).
      // The tunnel ends here instead and the walk above takes the Bot to another place to start from.
      const sameCell = plan.raisedAt && Math.abs(plan.raisedAt.x - at.x) + Math.abs(plan.raisedAt.z - at.z) <= 1 && Math.abs(plan.raisedAt.y - at.y) <= 1
      if ((plan.raises ?? 0) < LEVEL_RAISES && at.y + LEVEL_STEP < CEILING_Y - 10 && !sameCell) {
        plan.raises = (plan.raises ?? 0) + 1
        plan.raisedAt = { x: at.x, y: at.y, z: at.z }
        plan.level = Math.max(level, at.y) + LEVEL_STEP
        plan.stuck = 0
        plan.backtracks = 0
        ctx.log?.(`プレイヤーモード: 地下通路のまわりが溶岩に囲まれているため、通路の高さを Y${plan.level} に上げて進みます（${at.x}, ${at.y}, ${at.z}・${plan.raises}/${LEVEL_RAISES}）`)
        return pending(`溶岩の上へ、地下通路の高さを Y${plan.level} に上げます`)
      }
      plan.done = true
      plan.walled = { x: at.x, y: at.y, z: at.z }
      ctx.log?.(`プレイヤーモード: 地下通路の先が溶岩などで囲まれているため、地下通路をここまでにします（${at.x}, ${at.y}, ${at.z}）`)
      return null
    }
    return pending('溶岩を避けて地下通路の向きを変えます')
  }
  plan.stuck = 0
  // From the top down: a cell is taken from a face in sight, and the lowest cell of a stair down shows none until the
  // ones over it are gone. Taken bottom first, every stair down was refused 「掘れないブロックを避けて地下通路の向きを
  // 変えます」 (47 times, the Bot kept at Y73-78 and the tunnel ended twice as walled in, live 2026-12-08 04:00-04:08 JST).
  for (const p of [...chosen.open].sort((a, b) => b.y - a.y)) {
    if (isAir(getBlock(p.x, p.y, p.z))) continue
    // The pickaxe is taken in hand before the check, as every other dig does (player-climb.js, player-pit.js): checked
    // with the bow still held after a ghast, each cell answered 「適切なツルハシの装備を確認できません」 and the tunnel
    // turned at the gate until a fire and a fall killed the Bot (live 2026-12-08 07:07:40-07:07:57 JST, (1935, 73, 1456)).
    if (ctx.hands.canMine && !ctx.hands.canMine(p) && !(await ctx.hands.pick(p) && ctx.hands.canMine(p))) {
      const why = String(ctx.hands.reason?.(p) ?? '').slice(0, 60)
      // A hand not yet holding the pickaxe is the Bot's state, not the cell's: the fights by the gate took the hand
      // between checks (38 magma cubes in four minutes), and every cell of the way down was refused for it (live
      // 2026-12-08 07:51:57-07:52:15 JST, blackstone at (1939..1941, 73, 1454..1456), iron pickaxe 181/250 carried).
      // The cell is kept and the step tried again.
      // A full bag is the Bot's state too: the cell is kept and the expedition's pack room throws rubble first
      // (dragon-runtime.js). Refused, every way on was taken for a dead end, 99 times in six minutes (live 2026-12-08
      // 22:47-22:49 JST, (1934, 91, 1477), 36/36 slots with 113 basalt).
      if (BAG_FULL.test(why)) return pending(`持ち物が満杯のため、空きを作ってから地下通路を掘ります（${p.x}, ${p.y}, ${p.z}）`)
      if (TOOL_STATE.test(why)) {
        // With no working pickaxe carried at all, holding one again never comes: the Bot goes back for one
        // (live 2026-12-08 12:56-13:06 JST, the iron pickaxe broken, ten minutes on this line by the gate).
        const items = ctx.runtime?.inventory?.()?.items
        if (Array.isArray(items) && !require('../dragon-supply-kit').hasWorkingPick(items, 'stone')) {
          nether.returning = 'supplies'
          ctx.log?.('プレイヤーモード: 使えるツルハシを持っていないため、地上へ戻って用意します')
          return pending('使えるツルハシを持っていないため、地上へ戻って用意します')
        }
        return pending(`ツルハシを持ち直してから地下通路を掘ります（${p.x}, ${p.y}, ${p.z}）`)
      }
      refused.add(key(chosen.next)); plan.refused = [...refused].slice(-400)
      return pending(`掘れないブロックを避けて地下通路の向きを変えます（${p.x}, ${p.y}, ${p.z} ${String(getBlock(p.x, p.y, p.z)?.name ?? '?').replace(/^minecraft:/, '')}${why ? '・' + why : ''}）`)
    }
    if (!await ctx.hands.pick(p) || !await ctx.hands.mine(p)) {
      // A dig that fails again and again on the same cell is said with its reason, and after DIG_TRIES the step is
      // turned like a refused one: 「地下通路のブロックを掘っています」 stood for seven minutes by the gate with no
      // reason in the log (live 2026-12-08 09:40-09:47 JST, (1934, 73, 1456)).
      const why = String(ctx.hands.why?.() ?? ctx.hands.reason?.(p) ?? '').slice(0, 80)
      if (BAG_FULL.test(why)) return pending(`持ち物が満杯のため、空きを作ってから地下通路を掘ります（${p.x}, ${p.y}, ${p.z}）`)
      const tries = plan.digFail?.cell === key(p) ? plan.digFail.tries + 1 : 1
      plan.digFail = { cell: key(p), tries }
      if (tries >= DIG_TRIES) {
        delete plan.digFail
        refused.add(key(chosen.next)); plan.refused = [...refused].slice(-400)
        ctx.log?.(`プレイヤーモード: 地下通路の (${p.x}, ${p.y}, ${p.z}) ${String(getBlock(p.x, p.y, p.z)?.name ?? '?').replace(/^minecraft:/, '')} を ${tries} 回掘れなかったため、向きを変えます（${why || '理由不明'}）`)
        return pending('掘れなかったブロックを避けて地下通路の向きを変えます')
      }
      return pending(`地下通路のブロックを掘っています（${p.x}, ${p.y}, ${p.z}${why ? '・' + why : ''}）`)
    }
    delete plan.digFail
    dug.add(key(p))
  }
  plan.dug = [...dug].slice(-6000)
  if (await walk(chosen.next)) recordStep(nether, chosen.next)
  const what = dy < 0 ? '地下へ下る階段' : dy > 0 && flat <= RISE_FROM ? '要塞へ上る階段' : '要塞の下へ向かう地下通路'
  return pending(`溶岩を確かめながら${what}を掘ります（要塞まで約 ${Math.round(flat)}m・Y${at.y}）`)
}

const CLOSED = { floor: '床なし', lava: '溶岩のそば', falling: '上に落ちる物', unknown: '未受信', refused: '前に断った所', dug: '掘った通路（遠ざかる）' }
const TOOL_STATE = /ツルハシ|道具|装備|TOOL_|手に持/
const BAG_FULL = /持ち物が満杯/

// Lava on every way on from here: one step back along the tunnel's own dug cells (back up the stair first), this cell
// refused, and the ways on are looked for again from there. The tunnel goes round a lava pocket a step at a time
// instead of ending at the first one met. Returns the line to say, or null when no step back is left.
async function backUp (ctx, nether, plan, at, dug, refused, { walk, recordStep }) {
  if ((plan.backtracks ?? 0) >= BACKTRACK_LIMIT || !dug.has(key(at))) return null
  const options = []
  for (const dy of [1, 0, -1]) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const p = { x: at.x + dx, y: at.y + dy, z: at.z + dz }
    if (refused.has(key(p)) || !dug.has(key(p)) || !dug.has(key({ ...p, y: p.y + 1 }))) continue
    if (!isAir(ctx.getBlock(p.x, p.y, p.z)) || !isAir(ctx.getBlock(p.x, p.y + 1, p.z)) || !floorOk(ctx.getBlock(p.x, p.y - 1, p.z))) continue
    options.push(p)
  }
  const prev = options[0]
  if (!prev) return null
  refused.add(key(at))
  plan.refused = [...refused].slice(-400)
  plan.backtracks = (plan.backtracks ?? 0) + 1
  plan.stuck = 0
  if (await walk(prev)) recordStep(nether, prev)
  ctx.log?.(`プレイヤーモード: 地下通路の先が溶岩などで囲まれているため、掘った通路を 1 マス戻って別の向きを探します（${at.x}, ${at.y}, ${at.z} → ${prev.x}, ${prev.y}, ${prev.z}・${plan.backtracks}/${BACKTRACK_LIMIT}）`)
  return '溶岩を避けて、掘った地下通路を 1 マス戻ります'
}

// Whether `at` (a feet cell) is a cell of the Bot's own tunnel with rock over its head.
function inTunnel (nether, at, getBlock) {
  const dug = nether?.fortressTunnel?.dug
  if (!Array.isArray(dug) || !dug.includes(key(at))) return false
  const roof = getBlock(at.x, at.y + 2, at.z)
  return roof?.known === true && roof.boundingBox === 'block' && !LAVA.test(String(roof.name ?? ''))
}

module.exports = { inTunnel, tunnelStep, checkStep, cellIssue, candidates, stepCells, backUp, PLAN_V, TUNNEL_Y, RISE_FROM, BACKTRACK_LIMIT, LEVEL_STEP, LEVEL_RAISES }
