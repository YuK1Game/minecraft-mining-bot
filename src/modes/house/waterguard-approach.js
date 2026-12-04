'use strict'

const { reconcileCrossingOrigin } = require('./crossing-origin')

const model = require('./waterguard-blueprint')
const starter = require('./waterguard-starter-blueprint')
const { accessLayout, roofAccess, crossWaterguard, waterguardRoom, waterguardInside } = require('./waterguard-access')
const { standable } = require('./waterguard-placement-plan')
const near = (a, b, wet = false) => !!a && Math.hypot(a.x - b.x, a.z - b.z) <= 0.45 && Math.abs(a.y - b.y) <= (wet ? 0.85 : 0.2)
const centre = at => ({ x: at.x + 0.5, y: at.y, z: at.z + 0.5 })

// The three dry shaft-collar tops are real working floors at Y+5. They
// permit building the first deck and hatch before the final landing exists.
// Once the expansion's two iron doors stand, the starter's wooden doorway is gone and its approach no longer knows a
// way out of the room: every stand outside was 「No safe route found」 and the dig-and-stack way 「NO_BUILD_ROUTE・調べたマス
// 322」 from inside the roofed room for half an hour, the porch's top row and the last roof slabs unplaced (live
// 2026-12-02 15:05-15:35 JST, stage B3, feet (15339.5, 79, 11514.5)). Then the final approach, with its doors, ladder
// and hatch, takes the Bot between the room and the outside.
function finalDoorsStand (ctx, origin) {
  if (typeof ctx.getBlock !== 'function') return false
  const final = { ...origin }; delete final.constructionStage
  const layout = accessLayout(final)
  return [layout.outer, layout.inner].every(door => model.standing(door.step, ctx.getBlock))
}

const FAILED_STAND_MS = 30000
const failedStandsBy = new WeakMap()
function createWaterguardApproach (ctx, origin) {
  if (starter.isStarter(origin)) {
    if (!finalDoorsStand(ctx, origin)) return require('./waterguard-starter-approach').createStarterApproach(ctx, origin)
    origin = { ...origin }; delete origin.constructionStage
  }
  const cancelled = ctx.cancelled ?? (() => false), feet = ctx.getFeet, getBlock = ctx.getBlock, hands = ctx.hands
  const layout = accessLayout(origin), shaftGround = { x: layout.column.x + 0.5, y: layout.bottom.y, z: layout.column.z + 0.5 }
  const collars = [[14, 5, 8], [13, 5, 9], [14, 5, 10]].map(at => centre(model.transform(at, origin)))
  const onCollar = at => collars.some(p => near(at, p))
  const onLadderShaft = at => !!at && Math.floor(at.x) === layout.column.x && Math.floor(at.z) === layout.column.z && at.y > layout.bottom.y + 0.2 && at.y <= layout.roof.y + 1.2
  const constructionRoof = at => waterguardInside(origin, at) && at.y >= origin.y + 4 && at.y < origin.y + 6
  const ladderMove = request => ctx.runtime?.mineLadderMove?.(request, { signal: ctx.signal })
  const access = { origin, getBlock, getFeet: feet, walk: (at, opts) => opts ? hands.walk(at, opts) : hands.walk(at), buildWalk: at => buildWalkTo(at), useDoor: position => ctx.operations.interactions.useDoor(position), useBlock: request => ctx.house.useBlock(request), ladderMove,
    reconcileOrigin: () => reconcileCrossingOrigin(ctx.runtime, { log: ctx.log }),
    aborted: cancelled, log: ctx.log, ...(ctx.now ? { now: ctx.now } : {}), ...(ctx.sleep ? { sleep: ctx.sleep } : {}) }
  let preparedHatch = false
  async function ladderTo (target) {
    if (cancelled() || !standable(getBlock, target)) return false
    const moved = await ladderMove({ column: layout.column, from: { ...feet() }, to: target })
    return !cancelled() && moved?.status === 'completed' && moved.serverConfirmed === true && near(feet(), target)
  }
  async function hatch (open) {
    const at = layout.hatch.position, block = getBlock(at.x, at.y, at.z)
    if (block?.known === true && /^minecraft:(?:air|cave_air|void_air)$/.test(block.name ?? '') && Array.isArray(block.extra) && !block.extra.length) return true
    if (!model.standing(layout.hatch, getBlock)) return false
    if ([open, Number(open)].includes(block.properties?.open_bit)) return true
    if (await ctx.house.useBlock({ action: 'toggle', position: at, open }) !== true) return false
    return [open, Number(open)].includes(getBlock(at.x, at.y, at.z)?.properties?.open_bit)
  }
  const ironDoorsPresent = () => [layout.outer, layout.inner].some(door => getBlock(door.step.position.x, door.step.position.y, door.step.position.z)?.name === 'minecraft:iron_door')
  const feetKey = at => at && [at.x, at.y, at.z].every(Number.isFinite) ? `${Math.round(at.x * 100)},${Math.round(at.y * 100)},${Math.round(at.z * 100)}` : null
  const ORIGIN_STUCK = /Wait for a supported landing|starting footprint has no known safe support|current footprint has no known safe support|lacks bounded known support|Waterlogged\/secondary collision layers|Settling exceeds the bounded vertical displacement/
  const TRANSIENT_TIMER = /Movement input timer stalled|Too many movement ticks were missed/
  const blockedGates = new Set()
  const gateBlocked = name => { const k = feetKey(feet()); return !!k && blockedGates.has(`${name}@${k}`) }
  const originBlocked = () => gateBlocked('origin')
  const noteGateFailure = (name, before) => { if (before && feetKey(feet()) === before) blockedGates.add(`${name}@${before}`) }
  const inMine = () => { try { return require('../mining/mine-location').insideMine(ctx, ctx.memory?.early?.mine?.branch) } catch { return false } }
  async function groundWalk (target, { allowWater = false } = {}) {
    if (cancelled() || !feet()) return false
    if (near(feet(), target, allowWater)) return true
    if (feet().y < origin.y - 5 && inMine()) return false // The mining return owns its saved shaft and surface handoff.
    if (gateBlocked('origin')) return false
    const before = feetKey(feet())
    const far = () => Math.hypot(feet().x - target.x, feet().z - target.z)
    if (far() > 48 && typeof ctx.travelTo === 'function') {
      await ctx.travelTo({ destination: { x: target.x, z: target.z } }, { aborted: cancelled, until: () => !!feet() && far() <= 24 })
      if (cancelled() || !feet() || far() > 48) return false
    }
    if (far() > 14 && (!hands.approach || !await hands.approach(target, 8))) {
      if (ORIGIN_STUCK.test(String(hands.why?.() ?? ''))) noteGateFailure('origin', before)
      return !cancelled() && !!feet() && feet().y < origin.y - 1 && !inMine() && !originBlocked() ? buildWalkTo(target) : false
    }
    if (cancelled()) return false
    // A walk the server corrects (a watered roof slab is moved as water) ends short but nearer: walked again while each
    // try gets nearer. One try per roof walk sent the Bot down and round again every 15 s from the roof's west side
    // (live 2026-12-04 00:57-01:00 JST, 「段階 roof-climb-in … WALK_SHORT:Server correction replayed…」).
    let ok = false, timerRetries = 0
    for (let tries = 0; tries < 8 && !cancelled(); tries++) {
      const was = Math.hypot(feet().x - target.x, feet().y - target.y, feet().z - target.z)
      ok = !!await (allowWater ? hands.walk(target, { allowWater: true }) : hands.walk(target)) && !cancelled() && near(feet(), target, allowWater)
      if (ok || cancelled() || !feet()) break
      const why = String(hands.why?.() ?? '')
      if (TRANSIENT_TIMER.test(why) && timerRetries < 2) { timerRetries++; continue }
      if (!/Server correction/.test(why)) break
      if (Math.hypot(feet().x - target.x, feet().y - target.y, feet().z - target.z) > was - 0.25) break
    }
    if (!ok && !cancelled() && !!feet() && feet().y < origin.y - 1 && !inMine() && !originBlocked()) ok = await buildWalkTo(target)
    if (!ok && ORIGIN_STUCK.test(String(hands.why?.() ?? ''))) noteGateFailure('origin', before)
    return ok
  }
  // The dig-and-stack walk (player-build-walk.js) to a stand on a whole block: up the outside of the walls by a pillar of
  // its own, or back down that pillar. Its plan stands only on whole blocks, so a stand on a slab (y .5) is left to the
  // other ways. From outside, every stand on the porch's roof was 「段階 roof-outside … No safe route found」 34 times
  // in six minutes: the plain walk stacks nothing (live 2026-12-02 16:30-16:36 JST, feet (15342, 79, 11519)); over the
  // received blocks the pillar east of the porch reaches the rim at (15341, 83, z) in 5 steps.
  const atCell = at => { const now = feet(); return !!now && Math.floor(now.x) === Math.floor(at.x) && Math.floor(now.z) === Math.floor(at.z) && Math.abs(now.y - at.y) <= 0.2 }
  async function buildWalkTo (target) {
    if (cancelled() || !feet() || typeof hands.block !== 'function' || !Number.isInteger(target.y)) return false
    if (atCell(target)) return true
    const walk = require('../player-build-walk').createBuildWalk({ hands, getHouse: require('./waterguard-walk-house').walkHouse(ctx, origin), log: ctx.log })
    const rise = Math.min(16, Math.max(8, Math.ceil(target.y - feet().y) + 2))
    let out = null
    try { out = await walk({ x: target.x, y: target.y, z: target.z }, { aborted: cancelled, limits: { rise } }) } catch { return false }
    return !!out?.ok && !cancelled() && atCell(target)
  }
  // Off the construction roof without the ladder (its top rung and hatch not yet placed): down the outside to the
  // ground before the outer door, by the pillar the way up stacked.
  async function downOutside () {
    stage = 'roof-down-outside'
    return buildWalkTo(layout.outer.outside)
  }
  async function leaveShaftToGround () {
    if (!onLadderShaft(feet())) return true
    try {
      if (!await hatch(true) || !await ladderTo(shaftGround) || !await hatch(false)) return false
      preparedHatch = false
      return groundWalk(layout.bottom)
    } catch { return false }
  }
  async function leaveCollar () {
    if (!onCollar(feet())) return true
    try {
      if (!await hatch(true) || !await ladderTo(shaftGround) || !await hatch(false)) return false
      preparedHatch = false
      return groundWalk(layout.bottom)
    } catch { return false }
  }
  const receivedCollars = target => collars.filter(at => standable(getBlock, at)).sort((a, b) => Math.hypot(a.x - target.x, a.z - target.z) - Math.hypot(b.x - target.x, b.z - target.z))
  async function walkCollar () {
    if (onCollar(feet())) return true
    for (const at of receivedCollars(feet())) if (await groundWalk(at)) return true
    return false
  }
  async function leaveConstructionRoof () {
    if (onLadderShaft(feet())) return leaveShaftToGround()
    if (await walkCollar() && await leaveCollar()) return true
    // Once the dry upper deck covers the collars (y+5), leave via the finished rooftop exit (y+6) and hatch.
    if (standable(getBlock, layout.roof) && await groundWalk(layout.roof)) return roofAccess({ ...access, direction: 'down' })
    return false
  }
  const SCAFFOLD = /^minecraft:(?:dirt|coarse_dirt|grass_block|cobblestone|cobbled_deepslate|netherrack|gravel|sand|andesite|diorite|granite|stone|tuff)$/
  let planned = null
  const plannedAt = at => {
    planned ??= new Map(model.plan(origin).cells.map(cell => [`${cell.position.x},${cell.position.y},${cell.position.z}`, cell.nativeItem]))
    return planned.get(`${at.x},${at.y},${at.z}`) ?? null
  }
  async function clearCollars (target) {
    if (typeof ctx.house?.mine !== 'function') return
    for (const collar of [...collars].sort((a, b) => Math.hypot(a.x - target.x, a.z - target.z) - Math.hypot(b.x - target.x, b.z - target.z))) {
      for (const dy of [0, 1]) {
        const at = { x: Math.floor(collar.x), y: collar.y + dy, z: Math.floor(collar.z) }, block = getBlock(at.x, at.y, at.z)
        if (cancelled() || block?.known !== true || !SCAFFOLD.test(block.name ?? '') || plannedAt(at) === block.name) continue
        try { await ctx.house.mine({ ...at, accessPreparation: 'site_levelling', expectedName: block.name }) } catch {}
      }
      if (standable(getBlock, collar)) {
        ctx.log?.(`プレイヤーモード: はしごの降り口をふさいでいた土などを掘りました (${Math.floor(collar.x)}, ${collar.y}, ${Math.floor(collar.z)})`)
        return
      }
    }
  }
  // The Bot's own scaffold dirt right over the hatch, in the shaft column: hanging on the top rung with its head in the open
  // hatch, the body reached into that dirt, every plan from there failed at once and the Bot stayed in the shaft (live
  // 2026-12-04 00:00-00:08 JST, feet (15339.5, 83.51, 11514.5), dirt at (15339, 85, 11514), 「段階 shaft-exit … 理由不明」
  // and NO_BUILD_ROUTE every 4 s). A block there that the blueprint does not put there is mined first.
  async function clearShaftTop () {
    if (typeof ctx.house?.mine !== 'function') return
    const hatchAt = layout.hatch.position
    for (const dy of [1, 2]) {
      const at = { x: hatchAt.x, y: hatchAt.y + dy, z: hatchAt.z }, block = getBlock(at.x, at.y, at.z)
      if (cancelled() || block?.known !== true || !SCAFFOLD.test(block.name ?? '') || plannedAt(at) === block.name) continue
      try { await ctx.house.mine({ ...at, accessPreparation: 'site_levelling', expectedName: block.name, onLadder: true }) } catch {}
      if (/^minecraft:(?:air|cave_air|void_air)$/.test(getBlock(at.x, at.y, at.z)?.name ?? '')) ctx.log?.(`プレイヤーモード: はしご穴の上をふさいでいた土などを掘りました (${at.x}, ${at.y}, ${at.z})`)
    }
  }
  async function climbConstructionRoof (target) {
    if (ironDoorsPresent() && !waterguardRoom(origin, feet()) && !await crossWaterguard({ ...access, direction: 'enter' })) return false
    // Once the dry upper deck covers the collars (y+5), climb to the finished rooftop exit (y+6) and walk down onto
    // the rim or defensive roof (live 2026-12-04 03:37 JST, count 1111/602: receivedCollars was empty).
    if (!onCollar(target) && standable(getBlock, layout.roof)) {
      return await roofAccess({ ...access, direction: 'up' }) && await groundWalk(target)
    }
    if (!await groundWalk(layout.bottom) || !await groundWalk(shaftGround) || !await hatch(true)) return false
    // The Bot's own dig-and-stack dirt can cover every collar top (feet and head), so no landing was standable and every
    // roof stand was 「段階 roof-climb-in … No safe route found」, out through the doors and back about every 11 s (live
    // 2026-12-03 22:39-22:45 JST, dirt on (15338, 83, 11514), (15339, 83, 11513) and (15339, 83, 11515)). From the foot of
    // the open shaft those cells are within reach up the ladder column: such a block, which the blueprint does not put
    // there (or not that block), is mined so a collar is a landing again.
    if (!onCollar(target) && !receivedCollars(target).length) await clearCollars(target)
    const landings = onCollar(target) ? [target] : receivedCollars(target)
    for (const at of landings) {
      if (!await ladderTo(at)) return false
      if (await groundWalk(target)) return true
      if (!await walkCollar()) return false
    }
    return false
  }
  async function prepare (step) {
    // Opening a received hatch first makes its actual empty selection space
    // visible to the following read-only placement search. No proposed state
    // is substituted for a server block in that search.
    if (step.position.y < origin.y + 5 || standable(getBlock, layout.roof) || !model.standing(layout.hatch, getBlock)) return true
    if (constructionRoof(feet())) {
      if (!onLadderShaft(feet()) && !await walkCollar()) return false
      preparedHatch = await hatch(true); return preparedHatch
    }
    if (ironDoorsPresent() && !waterguardRoom(origin, feet()) && !await crossWaterguard({ ...access, direction: 'enter' })) return false
    if (!await groundWalk(layout.bottom) || !await groundWalk(shaftGround)) return false
    preparedHatch = await hatch(true)
    return preparedHatch
  }
  async function finish () {
    if (onLadderShaft(feet())) return leaveShaftToGround()
    if (constructionRoof(feet())) return await leaveConstructionRoof() || downOutside()
    if (!preparedHatch) return true
    if (waterguardInside(origin, feet()) && feet().y >= origin.y + 6) {
      if (!await hatch(false)) return false
      preparedHatch = false
      return true
    }
    if (!await groundWalk(shaftGround) || !await hatch(false)) return false
    preparedHatch = false
    return groundWalk(layout.bottom)
  }
  async function goInner (target, options = {}) {
    stage = 'stand'
    const allowWater = options?.allowShallowWater === true
    if (cancelled() || !feet() || !standable(getBlock, target, allowWater ? { allowShallowWater: true } : undefined)) return false
    if (near(feet(), target, allowWater)) return true
    if (onCollar(target) && onCollar(feet())) return await hatch(true) && ladderTo(target)
    const targetRoof = waterguardInside(origin, target) && target.y >= origin.y + 6
    // Already hanging in the ladder shaft or its open hatch: ordinary walks and dig-and-stack plans fail from the
    // ladder cell (Settling exceeds the bounded vertical displacement / NO_BUILD_ROUTE), and leaveConstructionRoof
    // tried to walk sideways onto a collar first (live 2026-12-03 21:36 JST, feet (15339.5, 84.0, 11514.7) over
    // ladder (15339, 83, 11514) inside open hatch (15339, 84, 11514)). Dismount directly by the ladder.
    if (onLadderShaft(feet())) {
      stage = 'shaft-exit'
      await clearShaftTop()
      if (gateBlocked(stage)) return false
      const before = feetKey(feet())
      let left = false
      if (targetRoof && standable(getBlock, layout.roof)) {
        left = await hatch(true) && await ladderTo(layout.roof)
        if (left) preparedHatch = true
      } else if (constructionRoof(target)) {
        if (await hatch(true)) {
          for (const at of receivedCollars(target)) {
            if (await ladderTo(at)) { left = true; preparedHatch = true; break }
          }
        }
      }
      if (!left) left = await leaveShaftToGround()
      if (!left) { noteGateFailure(stage, before); return false }
      if (near(feet(), target)) return true
    }
    if (constructionRoof(feet())) {
      if ((constructionRoof(target) || targetRoof) && (await groundWalk(target) || await buildWalkTo(target))) return true
      stage = 'leave-roof'
      if (gateBlocked(stage)) return false
      const before = feetKey(feet())
      if (!await leaveConstructionRoof() && !await downOutside()) { noteGateFailure('leave-roof', before); return false }
    }
    const currentRoof = waterguardInside(origin, feet()) && feet().y >= origin.y + 6
    if (currentRoof && constructionRoof(target) && await groundWalk(target)) return true
    stage = 'roof-down'
    if (currentRoof && !targetRoof) {
      if (gateBlocked(stage)) return false
      const before = feetKey(feet())
      if (!await roofAccess({ ...access, direction: 'down' }) && !await downOutside()) { noteGateFailure('roof-down', before); return false }
    }
    if (constructionRoof(target)) {
      // A received external stair may still work early in the upgrade.
      // Once roofing covers it, only an actual collar/ladder trip can
      // reach the lower slab surface or the surrounding dry stone ring.
      stage = 'roof-walk'
      if (!onCollar(target) && await groundWalk(target)) return true
      // From outside the ladder is not tried first before the rooftop exit exists: that went back in through both
      // doors for every stand, and out again (live 2026-12-02 16:30-16:38 JST, ten seconds a stand). Once the rooftop
      // exit (y+6) stands, climb the ladder instead of stacking outside pillars round the base.
      stage = 'roof-climb'
      if ((waterguardInside(origin, feet()) || onCollar(target) || standable(getBlock, layout.roof)) && await climbConstructionRoof(target)) return true
      // No ladder way up yet (its top rung and the hatch come later): out through the doors and up the outside, where
      // the walk digs and stacks. From the room every stand on the porch's roof was 「段階 roof-climb … No safe route
      // found」 about once a second, 219 times in four minutes (live 2026-12-02 16:19-16:23 JST).
      stage = 'roof-outside'
      if (cancelled() || onCollar(target)) return false
      if (waterguardInside(origin, feet())) {
        if (!waterguardRoom(origin, feet()) || gateBlocked('roof-outside-exit')) return false
        const before = feetKey(feet())
        if (!await outside()) { noteGateFailure('roof-outside-exit', before); return false }
      }
      if (await groundWalk(target) || await buildWalkTo(target)) return true
      // With the ladder's hatch standing, a stand the outside cannot reach (a roof slab: the dig-and-stack walk has no
      // half-block floor) is reached in by the doors and up the ladder. From the pool every one of the roof's 165
      // waterings was 「段階 roof-outside … No safe route found」, and five were watered in twenty minutes (live 2026-12-03
      // 04:13-05:18 JST, y82 defensive_roof all ready).
      if (cancelled() || !model.standing(layout.hatch, getBlock)) return false
      stage = 'roof-climb-in'
      if (gateBlocked(stage)) return false
      const before = feetKey(feet())
      if (await climbConstructionRoof(target)) return true
      noteGateFailure(stage, before)
      return false
    }
    if (targetRoof && !currentRoof) {
      if (ironDoorsPresent() && !waterguardRoom(origin, feet())) {
        stage = 'door-enter'
        if (gateBlocked(stage)) return false
        const before = feetKey(feet())
        if (!await crossWaterguard({ ...access, direction: 'enter' })) { noteGateFailure(stage, before); return false }
      }
      stage = 'roof-up'
      if (gateBlocked(stage)) return false
      const before = feetKey(feet())
      if (!await roofAccess({ ...access, direction: 'up' })) { noteGateFailure(stage, before); return false }
    }
    if (!targetRoof && ironDoorsPresent()) {
      stage = 'door-enter'
      if (waterguardRoom(origin, target) && !waterguardRoom(origin, feet())) {
        if (gateBlocked(stage)) return false
        const before = feetKey(feet())
        if (!await crossWaterguard({ ...access, direction: 'enter' })) { noteGateFailure(stage, before); return false }
      }
      // A stand in the porch between the doors, from the room or from outside: one door, not both (live 2026-12-02
      // 15:54-15:58 JST: from the roofed room every porch stand was 「段階 walk … No safe route found」 behind the shut
      // inner door).
      stage = 'door-porch'
      const porchStand = at => waterguardInside(origin, at) && !waterguardRoom(origin, at) && at.y < origin.y + 4
      if (porchStand(target) && !porchStand(feet())) {
        if (gateBlocked(stage)) return false
        const before = feetKey(feet())
        if (!await crossWaterguard({ ...access, direction: 'porch' })) { noteGateFailure(stage, before); return false }
      }
      stage = 'door-leave'
      if (!waterguardInside(origin, target) && waterguardInside(origin, feet())) {
        if (gateBlocked(stage)) return false
        const before = feetKey(feet())
        if (!await crossWaterguard({ ...access, direction: 'leave' })) { noteGateFailure(stage, before); return false }
      }
    }
    stage = 'walk'
    return groundWalk(target, allowWater ? { allowWater: true } : undefined)
  }
  // Which part of the way to a stand failed, in the log (once a minute per stand and part): the approach said nothing,
  // and half an hour of 「No safe route found」 from the roofed room could not be told apart (live 2026-12-02 15:05-15:48 JST).
  let stage = null
  const said = new Map()
  async function go (target, options = {}) {
    // A stand that failed from these same feet in the last half minute is not planned for again: the search for each
    // stand failed at once, about three stands a second, 509 in three minutes with 1704 「NO_BUILD_ROUTE」 plans, while
    // zombies closed in (live 2026-12-03 07:12-07:15 JST, the Bot died at 07:15:53).
    const owner = ctx.shared ?? ctx
    if (!failedStandsBy.has(owner)) failedStandsBy.set(owner, new Map())
    const failedStands = failedStandsBy.get(owner)
    const from = feetKey(feet()), failedKey = `${Math.floor(target.x)},${target.y},${Math.floor(target.z)}@${from}`
    if (from && Date.now() - (failedStands.get(failedKey) ?? -Infinity) < FAILED_STAND_MS) return false
    const alreadyOriginBlocked = originBlocked()
    const ok = await goInner(target, options)
    if (!ok && !cancelled() && from && feetKey(feet()) === from && !TRANSIENT_TIMER.test(String(hands.why?.() ?? ''))) {
      failedStands.set(failedKey, Date.now())
      if (failedStands.size > 512) failedStands.delete(failedStands.keys().next().value)
    }
    if (!ok && !cancelled() && feet() && !alreadyOriginBlocked) {
      const now = Date.now(), tag = `${Math.floor(target.x)},${target.y},${Math.floor(target.z)}:${stage}`
      if (!(said.get(tag) > now - 60000)) {
        said.set(tag, now)
        const at = feet()
        ctx.log?.(`プレイヤーモード: 施工の立ち位置 (${Math.floor(target.x)}, ${target.y}, ${Math.floor(target.z)}) へ行けません（段階 ${stage}、足元 ${Math.floor(at.x)}, ${Math.floor(at.y)}, ${Math.floor(at.z)}、${String(hands.why?.() ?? '理由不明').slice(0, 80)}）`)
      }
    }
    return ok
  }
  // Out of the house through its doors, for the dig-and-stack way that opens none (waterguard-place.js).
  async function outside () {
    if (!feet() || !waterguardInside(origin, feet()) || feet().y >= origin.y + 4) return true
    if (!ironDoorsPresent()) { ctx.log?.('プレイヤーモード: 足場づくりの前に家から出られません（鉄扉がありません）'); return false }
    let out = false
    try { out = await crossWaterguard({ ...access, direction: 'leave' }) && !waterguardInside(origin, feet()) } catch {}
    ctx.log?.(out ? 'プレイヤーモード: 足場づくりの前に二重扉から外へ出ました' : 'プレイヤーモード: 足場づくりの前に家から出られません')
    return out
  }
  return { go, prepare, finish, leaveCollar, onCollar, outside, originBlocked }
}

module.exports = { createWaterguardApproach, near }
