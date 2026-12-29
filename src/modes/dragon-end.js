'use strict'

const { observeSpikes } = require('./dragon-end-spikes')
const { interiorStairs } = require('./dragon-end-stairs')
const { crystal } = require('../combat/expedition-target')
const { nextGround, escapeGround, fountain, cell, center, distance, air, ground, SIDES, bridge, findShelter, healingSteps } = require('./dragon-end-terrain')

const working = reason => ({ phase: 'working', reason })
const waiting = reason => ({ phase: 'waiting', reason })
const complete = reason => ({ phase: 'complete', reason })
const alive = a => a.dimension === 'end' && a.alive === true && a.positionKnown === true && a.position
const ARENA = { x: 0.5, z: 0.5 }
const FLIGHT_BLOCKED = new Set(['RANGE', 'LOS_BLOCKED', 'BLOCKED_LINE', 'ACTOR_IN_SHOT_PATH', 'SECONDARY_MELEE_THREAT', 'OTHER_PLAYER', 'FRIENDLY_IN_PATH', 'OUT_OF_REACH'])
const shootable = r => r?.shotsRequested > 0 || r?.targetDead
const isCloud = a => /^minecraft:(?:area_effect_cloud|dragon_fireball)$/.test(a.entityType)
const same = (a, b) => a.x === b.x && a.z === b.z
const lifeOf = ctx => ctx.runtime.host().getLife?.()?.deathId ?? ctx.runtime.raw().lifecycle?.deathId ?? null
const recent = new WeakMap()
function combatReport (ctx, record, crystals, reasons, dragon, clouds) {
  if (!ctx.log) return
  const now = Date.now()
  if (now - (recent.get(ctx.shared ?? record) ?? 0) < 15000) return
  recent.set(ctx.shared ?? record, now)
  const pos = p => p && [p.x, p.y, p.z].map(n => Math.round(n * 10) / 10).join(',')
  const targets = crystals.slice(0, 10).map((c, i) => {
    const q = cell(c.position)
    const cap = [0, -1, -2].map(d => ctx.getBlock(q.x, q.y + d, q.z)?.name?.slice(10) ?? '?')
    return pos(c.position) + '/' + cap.join('/') + '/' + (reasons[i] ?? '?')
  })
  ctx.log(`エンド戦闘: 足元 ${pos(ctx.getFeet())}、ドラゴン ${pos(dragon?.position) ?? '未受信'}、雲 ${clouds.map(c => pos(c.position)).slice(0, 4).join(' ')}、クリスタル ${targets.length} 個 ${targets.join(' ')}`)
}

async function walk (ctx, target, avoid, options) {
  const next = nextGround(ctx.getBlock, ctx.getFeet(), target, avoid)
  return next ? ctx.hands.walk(next, options) : false
}

// Ground approaches to a spike should skirt the fountain even when
// the next objective is on the far side, or the crystal goes out of view.
async function skirt (ctx, target, danger = () => false) {
  const at = ctx.getFeet(), radius = distance(at, ARENA)
  const angle = p => Math.atan2(p.z - ARENA.z, p.x - ARENA.x)
  const start = angle(at), delta = angle(target) - start
  const denied = q => danger(q) || distance(q, ARENA) < Math.min(20, radius - 0.4)
  const options = { sprint: ctx.operations?.food?.snapshot?.()?.hunger > 6 }
  if (Math.cos(delta) < 0.45 || radius < 18 && distance(target, ARENA) >= 20) {
    const sign = Math.sin(delta) >= 0 ? 1 : -1
    for (const turn of [0.36, 0.55, 0.16]) {
      const theta = start + sign * turn
      const orbit = Math.max(22, Math.min(29, radius))
      const waypoint = { x: ARENA.x + orbit * Math.cos(theta), z: ARENA.z + orbit * Math.sin(theta) }
      if (await walk(ctx, waypoint, denied, options)) return true
    }
  }
  return walk(ctx, target, denied, options)
}

async function dig (ctx, position, expectedName) {
  const get = () => ctx.getBlock(position.x, position.y, position.z)
  if (get()?.name !== expectedName) return false
  if (expectedName === 'minecraft:obsidian') {
    const pick = (ctx.runtime.inventory()?.items ?? []).filter(i =>
      /^minecraft:(?:diamond|netherite)_pickaxe$/.test(i.name) && i.count > 0 && i.durabilityKnown && i.durabilityRemaining > 2
    ).sort((a,b) => b.durabilityRemaining - a.durabilityRemaining)[0]
    if (!pick) return false
    await ctx.operations.inventory.equip(pick.slot)
  } else if (!await ctx.hands.pick(position)) return false
  if (ctx.cancelled?.()) return false
  const target = { ...position, expectedName, accessPreparation: 'end_expedition', travelStep: true }
  if (!ctx.operations.mining.preview([target]).ready) return false
  await ctx.operations.mining.start([target])
  return true // the next step reads the block again
}

// How a cage is opened: from inside the spike (a stair cut in its obsidian) needs a diamond or netherite pickaxe; the
// climb outside on a pillar of the Bot's own blocks is safe with Slow Falling. With neither potion nor such a pickaxe
// (the End kit under keepInventory carries an iron pickaxe and no potion, dragon-supply-kit.js endLight) the climb
// outside goes on without the potion: before, it asked for a drink it had not, and waited for good at the first cage,
// with the dragon never fought (`crystals.length` keeps the step on the crystals). The way down is the pillar's own,
// one block at a time.
const DIAMOND_PICK = /^minecraft:(?:diamond|netherite)_pickaxe$/
function cageWay (ctx) {
  const slow = (ctx.supplies?.remainingEffect?.('slow_falling') ?? 0) > 20000 || (ctx.supplies?.countPotion?.('slow_falling') ?? 0) > 0
  if (slow) return 'outside'
  const pick = (ctx.runtime.inventory()?.items ?? []).some(i => DIAMOND_PICK.test(i.name ?? '') && i.count > 0 && !(i.durabilityKnown && i.durabilityRemaining <= 2))
  return pick ? 'interior' : 'outside'
}

function cage (ctx, actor) {
  const p = cell(actor.position)
  // The cage occupies the edge of a 5x5 square centered on the cap.
  for (const [dx, dz] of SIDES) {
    const near = { x: p.x + dx * 2, z: p.z + dz * 2, y: p.y }
    if ([0, 1].some(dy => ctx.getBlock(near.x, near.y + dy, near.z)?.name === 'minecraft:iron_bars')) return true
  }
  return false
}

// A previous sortie can have removed the lower bar before the player was
// knocked off. A one-cell opening backed by the actual cap is enough for
// a checked arrow trajectory. Do not climb onto an old pillar again.
function cageWindow (get, actor) {
  if (!actor?.position) return null
  const p = cell(actor.position)
  const is = (b, what) => b?.known === true && b.name === 'minecraft:' + what
  if (!is(get(p.x, p.y - 1, p.z), 'bedrock')) return null
  for (const [dx, dz] of SIDES) {
    const x = p.x + dx * 2, z = p.z + dz * 2
    if (air(get(x, p.y, z)) && is(get(x + dz, p.y, z + dx), 'iron_bars') &&
        is(get(x - dz, p.y, z - dx), 'iron_bars')) return { x: p.x, z: p.z, dx, dz }
  }
  return null
}

// A steep line into a wide obsidian cap stays hidden behind its edge.
// Back up on the island until the arrow comes in above the lip, keeping
// the shooter away from the dragon's central landing site.
function firingSite (at, pos, turns) {
  const angle = Math.atan2(-pos.z, -pos.x)
  const dz = at.z - pos.z, dx = at.x - pos.x
  const nearSide = Math.sin(Math.atan2(dz, dx) - angle) >= 0 ? 1 : -1
  const offset = [0.48, 0.66, 0.31, -0.54, -0.35, -0.65][turns % 6] * nearSide
  const height = Math.max(0, pos.y - at.y)
  const range = Math.min(68, Math.sqrt(Math.max(400, 81 ** 2 - height ** 2)), Math.max(52, height + 25))
  return { x: pos.x + Math.cos(angle + offset) * range, z: pos.z + Math.sin(angle + offset) * range }
}

async function openCage (ctx, record, actor, danger) {
  const p = cell(actor.position), at = cell(ctx.getFeet())
  const column = record.climb
  if (!column) {
    const candidates = SIDES.map(([dx, dz]) => ({ x: p.x + dx * 4, z: p.z + dz * 4, dx, dz }))
    candidates.sort((a, b) => distance(a, at) - distance(b, at))
    const side = candidates.find(s => ![0, 1].every(dy => air(ctx.getBlock(p.x + 2*s.dx, p.y + dy, p.z + 2*s.dz))))
    if (!side) return null
    record.climb = { ...side, baseY: null, id: String(actor.uniqueId), life: lifeOf(ctx), top: p, descending: false, interior: cageWay(ctx) === 'interior' }
    return working('鉄格子を開ける面と帰りの足場を記録します。')
  }
  if (column.interior) return interiorStairs(ctx, record, column, dig, column.entry ? walk : (c, t) => skirt(c, t, danger))
  if (!same(at, column)) {
    if (await skirt(ctx, center({ ...column, y: at.y }), danger)) return working('鉄格子の外側まで地上から接近します。')
    return waiting('塔の横に安全に立てる足場を探しています。')
  }
  if (column.baseY == null) {
    if (column.descending) { delete record.climb; return working('登頂前に消えたクリスタルを再調査します。') }
    column.baseY = at.y
  }
  if (!column.descending && (ctx.supplies.remainingEffect('slow_falling') ?? 0) < 20000 && (ctx.supplies.countPotion?.('slow_falling') ?? 0) > 0) {
    await ctx.supplies.drink('slow_falling')
    return waiting('低速落下の効果を確認してから高所で作業します。')
  }
  if (!column.descending && at.y < p.y) {
    const result = await ctx.hands.pillar(at, at.y, { any: true })
    return result?.ok ? working('受信した柱を一段ずつ登ります。') : waiting('柱の設置と足場を確認しています。')
  }
  if (!column.descending) {
    for (const dy of [0, 1]) {
      const bar = { x: p.x + column.dx * 2, z: p.z + column.dz * 2, y: p.y + dy }
      if (ctx.getBlock(bar.x, bar.y, bar.z)?.name === 'minecraft:iron_bars') {
        const started = await dig(ctx, bar, 'minecraft:iron_bars')
        return started ? working('鉄格子を開け、ブロック更新を待ちます。') : waiting('鉄格子の射線とツルハシを確認しています。')
      }
    }
    column.descending = true
    record.openFace = { x: p.x, z: p.z, dx: column.dx, dz: column.dz }
  }
  if (at.y > column.baseY) {
    await ctx.hands.descend({ ...at, y: at.y - 1 })
    return working('クリスタルから離れて撃つため、自分の柱を一段ずつ下ります。')
  }
  delete record.climb
  return working('地上で開けた格子側に射撃位置を取ります。')
}

// Bedrock can transfer a living player from the active exit to their
// outpost spawn with change_dimension.respawn set. A bare flag is never
// enough. Require the exact next handoff from this live connection, a
// continuous host life, and the server destination next to the saved bed.
function livingBedReturn (ctx, record, attempt, transit) {
  const s = ctx.memory?.stronghold, observed = ctx.shared?.dragonDimensionTransition
  const life = ctx.runtime.host?.()?.getLife?.(), saved = ctx.memory?.lastLife, raw = ctx.runtime.raw()
  const sameLife = v => v?.dead === false && v.deathId === attempt.life && v.connectionId === attempt.connectionId
  const point = p => !!p && [p.x, p.y, p.z].every(Number.isFinite)
  if (transit.respawn !== true || record.closed !== true || record.victory?.participated !== true || record.preexisting ||
      record.victory.by !== 'active_exit_after_observed_fight' ||
      !record.dragon || record.victory.dragon !== record.dragon || record.engagedDragon !== record.dragon ||
      !s?.prepared || !Number.isFinite(s.spawnAt) || s.spawnAt <= 0 || !point(s.bed) || !point(transit.position) ||
      !Number.isFinite(transit.at) || s.spawnAt >= transit.at || ctx.memory.recovery ||
      ctx.memory.lastDeath?.at >= transit.at || raw.connectionId !== attempt.connectionId ||
      !sameLife(life) || !sameLife(saved) || raw.phase !== 'spawned' || raw.isDead || !(raw.health > 0) ||
      !Number.isSafeInteger(attempt.sequence) || transit.sequence !== attempt.sequence + 1 ||
      !point(observed?.position) || !['sequence', 'at', 'connectionId', 'from', 'to', 'deathId', 'respawn'].every(k => observed[k] === transit[k]) ||
      !['x', 'y', 'z'].every(k => observed.position[k] === transit.position[k])) return false
  const bed = ctx.getBlock?.(s.bed.x, s.bed.y, s.bed.z)
  return bed?.known === true && bed.name === 'minecraft:bed' &&
    distance(transit.position, s.bed) <= 3 && Math.abs(transit.position.y - s.bed.y) <= 1
}

async function runDragonEndStep (ctx, record, { signal } = {}) {
  const { runtime, getBlock } = ctx, state = runtime.raw(), life = lifeOf(ctx)
  if (signal?.aborted || state.dead || !(state.health > 0) || state.spawnPending) return waiting('生存状態と次元の受信を待っています。')
  if (state.dimension === 'overworld') {
    const attempt = record.returnAttempt
    const transit = ctx.memory?.lastTransition
    if ((record.victory || record.preexisting) && attempt && Number.isSafeInteger(attempt.life) &&
        transit?.connectionId === attempt.connectionId && transit.sequence > attempt.sequence && transit.deathId === attempt.life &&
        transit.from === 'end' && transit.to === 'overworld' &&
        (transit.respawn === false || livingBedReturn(ctx, record, attempt, transit))) {
      if (transit.respawn === true) {
        record.returnEvidence = { by: 'live_exit_to_confirmed_bed', at: transit.at, sequence: transit.sequence, deathId: transit.deathId }
        ctx.log?.('帰還先のベッドと生存記録を照合し、同じライフでのエンドからの転送を確認しました。')
      }
      record.returned = true
      return complete(record.preexisting ? '既に開通していたエンドから現世へ帰還しました。今回の討伐記録はありません。' : 'ドラゴン討伐後、出口を通って現世に帰還しました。')
    }
    return waiting('現世の出撃所で再入場の準備をします。')
  }
  if (state.dimension !== 'end' || !ctx.getFeet()) return waiting('エンドの地形と現在位置の受信を待っています。')
  const at = ctx.getFeet(), here = cell(at), actors = runtime.host().entities.snapshot({ kind: 'all' })
  const active = actors.filter(alive)
  const towers = active.filter(a => crystal(a.entityType)).map(a => a.position)
  require('./dragon-end-survey').observeArena(ctx, at, towers)
  const dragons = actors.filter(a => a.dimension === 'end' && a.entityType === 'minecraft:ender_dragon')
  const dragon = active.find(a => a.entityType === 'minecraft:ender_dragon')
  const bowl = fountain(getBlock, at)
  if (dragon) {
    record.dragon = String(dragon.uniqueId)
    const bar = runtime.dragonHealth?.(dragon)
    if (bar && bar.observedAt !== record.bar?.observedAt) {
      const changed = bar.progress !== record.bar?.progress
      record.bar = { ...bar, dragon: record.dragon }
      if (changed) ctx.log?.(`エンダードラゴンの体力バーを受信しました（残り${(100 * bar.progress).toFixed(1)}%）。`)
    }
    if (Number.isFinite(dragon.hurtAt) && dragon.hurtAt !== record.lastHurtAt) {
      record.lastHurtAt = dragon.hurtAt
      record.hurtEvents = (record.hurtEvents ?? 0) + 1
      ctx.log?.(`エンダードラゴンの被弾通知を受信しました（${record.hurtEvents}回目）。`)
    }
  }
  if (bowl && !bowl.open) record.closed = true
  if (dragons.some(d => String(d.uniqueId) === record.dragon && d.alive === false && ['death_animation', 3].includes(d.lastEvent?.event))) record.deathSeen = true
  if (bowl?.open && !dragon) {
    if (!record.victory && !record.preexisting) {
      if (record.dragon && (record.closed || record.deathSeen)) record.victory = { by: 'active_exit_after_observed_fight', dragon: record.dragon, participated: record.engagedDragon === record.dragon, finalBlow: 'unknown' }
      else record.preexisting = true
      return working(record.victory ? 'ドラゴン戦のあと中央の出口が開いたことを確認しました。' : '既に開いている出口を確認しました。討伐の帰属は未確認です。')
    }
    if (!same(here, bowl.rim) && !same(here, bowl.portal)) {
      const stand = center(bowl.rim)
      if (distance(at, stand) > 12 || !await ctx.hands.walk(stand)) {
        const approach = center({ x: bowl.rim.x * 4 / 3, z: bowl.rim.z * 4 / 3, y: bowl.rim.y - 1 })
        if (!ctx.cancelled?.()) await walk(ctx, approach)
      }
      return working('確認済みの出口の岩盤の縁へ戻ります。')
    }
    if (life == null || !state.connectionId) return waiting('帰還前の接続と生存状態を確認します。')
    if (record.returnAttempt?.life !== life || record.returnAttempt?.connectionId !== state.connectionId) {
      record.returnAttempt = { life, connectionId: state.connectionId, sequence: ctx.memory?.lastTransition?.sequence ?? 0 }
      return working('現世への帰還を記録してから出口に入ります。')
    }
    await runtime.enterEndPortal(bowl.portal, { signal })
    return working('出口に歩いて入り、現世への転送を待ちます。')
  }
  const clouds = active.filter(isCloud)
  const perched = bowl && dragon && distance(dragon.position, ARENA) <= 5 && Math.abs(dragon.position.y - bowl.portal.y) <= 7
  const cloudsNear = p => clouds.filter(a => distance(a.position, p) < 7 && Math.abs(p.y - a.position.y) < 5)
  const danger = p => cloudsNear(p).length > 0
  if (at.x > 53 && Math.abs(at.z) <= 5 && clouds.some(a =>
      Math.abs(a.position.y - at.y) <= 10 && distance(a.position, at) <= 12)) {
    // At the mouth of the arrival tunnel retreating down the same
    // narrow steps can leave the player inside the cloud. Run through
    // on the confirmed staircase and fan out once the island opens.
    const exit = nextGround(getBlock, at, ARENA)
    if (exit && exit.x < at.x - 1 && await ctx.hands.walk(exit, {
      throughDamage: true, sprint: ctx.operations?.food?.snapshot?.()?.hunger > 6
    })) return working('ブレスがかかった到着通路を抜け、本島の開けた足場へ退避します。')
  }
  if (danger(at)) {
    // Overlapping clouds can narrow the escape to a side-step. Compare
    // reachable destinations against all hazards instead of requiring
    // every first step to increase the distance to the nearest one.
    const close = clouds.filter(a => Math.abs(at.y - a.position.y) < 8)
    const margin = p => Math.min(...close.map(a => distance(p, a.position)))
    const floor = Math.max(0, margin(at) - 1.25)
    const edge = Math.max(51, distance(at, ARENA) + 1)
    const avoid = p => margin(center(p)) < floor || distance(p, ARENA) > edge
    const opts = { throughDamage: true, sprint: ctx.operations?.food?.snapshot?.()?.hunger > 6 }
    const flank = perched && state.health > 12 && !record.healing && record.engagedDragon === record.dragon
    const points = escapeGround(getBlock, at, avoid, q => flank
      ? Math.min(margin(q), 9) - 0.12 * distance(q, ARENA)
      : margin(q) - 0.2 * Math.max(0, 15 - distance(q, ARENA)))
    for (const target of points) {
      const now = ctx.getFeet()
      if (ctx.cancelled?.() || !now || !danger(now)) break
      if (await ctx.hands.walk(target, opts)) break
    }
    return working('ブレスの雲を避け、足場の続く方向へ移動します。')
  }
  const crystals = active.filter(a => crystal(a.entityType)).sort((a, b) => distance(a.position, at) - distance(b.position, at))
  const ledger = observeSpikes(ctx, record, crystals)
  const pickup = await require('./dragon-end-reclaim').retrieve(ctx, record, active, danger, dragon)
  if (pickup) return pickup
  const recovering = state.health <= 12 || record.healing && state.health < 18
  const pack = recovering && runtime.inventory?.()
  const hunger = recovering ? ctx.operations.food.snapshot?.()?.hunger : undefined
  const meal = recovering && ctx.operations.food.preview()
  const cannotHeal = Number.isFinite(hunger) && hunger < 18 && meal?.code === 'FOOD_NOT_IN_INVENTORY' &&
    pack?.known === true && !pack.uncertain && !ctx.shared?.inventoryUncertain
  const stranded = cannotHeal && dragon && ledger.complete && record.closed && !record.victory &&
    pack.items?.some(i => /^minecraft:\w+_sword$/.test(i.name) && i.count > 0 && i.known !== false) &&
    (!pack.items.some(i => i.name === 'minecraft:fishing_rod' && i.count > 0) ||
      !record.fishingWater && !pack.items.some(i => i.name === 'minecraft:water_bucket' && i.count > 0))
  if (recovering && !stranded) {
    record.healing = true
    if (meal.ready) {
      await ctx.operations.food.eat()
      return working('島内で食事を取り、体力の回復を確認します。')
    }
    const shelter = findShelter(getBlock, at, danger)
    if (shelter && distance(at, shelter) > 1 && await walk(ctx, shelter, danger)) return working('体力が減ったため、エンドストーンの天井がある退避場所へ移動します。')
    // Leave the fountain while recovering. An empty food slot cannot
    // regenerate health, but observation of a distant, empty cap can
    // continue without starting combat or climbing a pillar.
    if (!shelter && distance(at, ARENA) < (cannotHeal && record.fishingWater ? 20 : 25)) {
      const theta = Math.atan2(at.z - ARENA.z, at.x - ARENA.x)
      for (const side of [0, 0.65, -0.65]) {
        const safe = { x: Math.cos(theta + side) * 30, z: Math.sin(theta + side) * 30 }
        if (await walk(ctx, safe, q => danger(q) || distance(q, ARENA) < distance(at, ARENA) - 1)) return working('回復のため中央の着地点から離れます。')
      }
    }
    if (!shelter && !record.climb && dragon && !perched && Number.isFinite(hunger) && hunger >= 18) {
      for (const point of healingSteps(getBlock, at, ARENA, dragon.position, danger)) {
        if (signal?.aborted || ctx.cancelled?.() || runtime.combatOwns?.()) break
        if (await ctx.hands.walk(point, { sprint: false })) return working('飛行中のドラゴンの正面を避け、島内を歩きながら回復します。')
      }
    }
    if (cannotHeal && state.health <= 12 && !shelter && distance(at, ARENA) <= 51) {
      const gap = ledger.pending.find(({ spike }) => spike && air(getBlock(spike.cap.x, spike.cap.y + 1, spike.cap.z)) &&
        !crystals.some(c => distance(c.position, spike.cap) < 2) && distance(at, spike.cap) > 20)
      if (gap) {
        const theta = Math.atan2(at.z, at.x), towards = Math.atan2(gap.aim.z, gap.aim.x)
        const angle = theta + Math.sign(Math.sin(towards - theta)) * 0.32
        const safe = { x: Math.cos(angle) * 30, z: Math.sin(angle) * 30 }
        if (await walk(ctx, safe, q => danger(q) || distance(q, ARENA) < 19)) return working(`食料切れのため交戦を避け、島の外周から柱を照合します（${ledger.cleared}/10）。`)
      }
    }
    if (cannotHeal && state.health <= 12) {
      const food = await require('./dragon-end-food').islandMeal(ctx, record, dig, danger)
      if (food) return food
    }
    if (!cannotHeal || state.health <= 12) return waiting(cannotHeal ? '食料がないため攻撃を控え、退避先を確認します。' : '島内で攻撃を中断し、体力18まで回復します。')
  }
  delete record.healing
  const mining = ctx.operations?.mining?.snapshot?.()
  const cut = mining?.activeTarget
  if (mining?.phase === 'mining' && cut?.accessPreparation === 'end_expedition') {
    const material = cut.expectedName === 'minecraft:obsidian' ? '黒曜石' :
      cut.expectedName === 'minecraft:iron_bars' ? '鉄格子' : 'エンドストーン'
    return working(`${material}を採掘しています（Y${cut.y}、クリスタル確認済み ${ledger.cleared}/10）。`)
  }
  const replacement = await require('./dragon-end-sword').spareSword(ctx)
  if (replacement) return replacement
  if (ctx.cancelled?.()) return waiting('エンドの作業を中断しました。')
  if (distance(at, ARENA) > 53) {
    if (await walk(ctx, ARENA)) return working('受信済みの地面を通り、島の内側へ進みます。')
    if (here.x >= 45 && Math.abs(here.z) <= 4) {
      // A spawn platform may be buried in the island. Leave the next
      // full block as the tread and clear the jump before moving up.
      const x = here.x - 1, y = here.y, z = here.z
      const tread = getBlock(x, y, z)
      if (tread?.known === true && tread.name === 'minecraft:end_stone' && !tread.extra?.length &&
          ground(getBlock(here.x, y - 1, z))) {
        const headroom = [{ x: here.x, y: y + 2, z }, { x, y: y + 1, z }, { x, y: y + 2, z }]
        const checks = headroom.map(q => getBlock(q.x, q.y, q.z))
        if (!checks.every(b => air(b) || b?.known === true && b.name === 'minecraft:end_stone' &&
            !b.extra?.length && !b.protected && !b.protectionSource)) return waiting('本島へ上がる段の地形を確認しています。')
        const cut = headroom.find((q, i) => !air(checks[i]))
        if (cut && !danger(center({ x, y: y + 1, z })) && await dig(ctx, cut, 'minecraft:end_stone')) {
          return working(`本島の地表へ上がる階段を掘っています（足元 Y${y}）。`)
        }
        return waiting('本島へ上がる階段の足場と頭上を確認しています。')
      }
      for (const dy of [1, 0]) {
        const ahead = { x: here.x - 1, y: here.y + dy, z: here.z }
        if (await dig(ctx, ahead, 'minecraft:end_stone')) return working('到着足場から本島へ通路を掘ります。')
      }
      if (await bridge(ctx, here)) return working('本島への橋を一マス伸ばしました。足場を確認して進みます。')
    }
    return waiting('本島へ続く足場・設置材料・周囲の地形を確認しています。')
  }
  if (record.climb && record.climb.life !== life) delete record.climb
  const current = record.climb && crystals.find(a => String(a.uniqueId) === record.climb.id)
  if (current && record.climb.baseY == null && !record.climb.path?.length && cageWindow(getBlock, current)) {
    record.openFace = cageWindow(getBlock, current)
    delete record.climb
  }
  if (record.climb && !current) record.climb.descending = true
  if (record.climb) return await openCage(ctx, record, current ?? { position: record.climb.top }, danger)
  const refused = []
  for (const target of crystals) {
    try {
      const result = await runtime.expeditionStrike(target, 'bow', { signal })
      if (shootable(result)) return working('クリスタルを射撃し、次の受信で残りを確認します。')
      refused.push(result?.code)
    } catch (error) {
      const q = error.obstructed
      refused.push(q ? error.code + '@' + [q.x, q.y, q.z, getBlock(q.x, q.y, q.z)?.name?.slice(10) ?? '?'].join() : error.code)
      if (!FLIGHT_BLOCKED.has(error.code)) throw error
    }
  }
  combatReport(ctx, record, crystals, refused, dragon, clouds)
  if (crystals.length) {
    const window = crystals.map(a => cageWindow(getBlock, a)).find(Boolean)
    if (window) record.openFace = window
    const open = record.openFace, chosen = crystals.find(a => open && same(cell(a.position), open)) ?? crystals[0]
    if (window && same(cell(chosen.position), window)) {
      const p = chosen.position, { dx, dz } = window, n = record.windowAim ?? 0
      const along = [62, 66, 56, 70, 50][Math.floor(n / 2) % 5], side = Math.round(along * 0.12) * (n % 2 ? -1 : 1)
      const aim = { x: p.x + along * dx + side * dz, z: p.z + along * dz - side * dx }
      if (distance(aim, ARENA) > 53 || distance(at, aim) < 0.8 || !await skirt(ctx, aim, danger)) record.windowAim = (n + 1) % 10
      return working('鉄格子の開口部と手前の柱が重ならない射撃位置へ回り込みます。')
    }
    if (!(open && same(cell(chosen.position), open)) && cage(ctx, chosen)) {
      const result = await openCage(ctx, record, chosen, danger)
      if (result) return result
    }
    const turns = record.vantage ?? 0
    // Keep the same side of the fountain across successive eight-block
    // legs. Recomputing the side on crossing a radius reverses the walk.
    if (record.shotRoute?.id !== String(chosen.uniqueId) || record.shotRoute.turns !== turns ||
        record.shotRoute.life !== life) {
      record.shotRoute = { id: String(chosen.uniqueId), turns, life, target: firingSite(at, chosen.position, turns) }
    }
    const target = record.shotRoute.target
    const radius = Math.min(11, distance(at, ARENA) - 0.8)
    const avoid = q => danger(q) || distance(q, ARENA) < radius
    if (distance(target, ARENA) > 52 || distance(target, at) < 2 || !await walk(ctx, target, avoid)) record.vantage = (turns + 1) % 24
    return working('塔の高さと開けた面に合わせ、見通しのある射撃位置を探します。')
  }
  if (!ledger.complete) {
    const pending = ledger.pending[0]
    // Approach the inner face, not the inaccessible center of the obsidian.
    const angle = Math.atan2(pending.aim.z, pending.aim.x)
    const stand = { x: pending.aim.x - Math.cos(angle)*9, z: pending.aim.z - Math.sin(angle)*9 }
    if (distance(stand, at) > 2) await skirt(ctx, stand, danger)
    return waiting(`エンドクリスタル確認済み ${ledger.cleared}/10。未確認の柱の頂上と周囲を受信します。`)
  }
  if (!dragon) {
    // The exit can open under the player between two steps. Wait on
    // bedrock so the changed fountain is observed before walking in.
    if (bowl && record.engagedDragon && record.engagedDragon === record.dragon) {
      if (!same(here, bowl.rim)) await walk(ctx, center(bowl.rim), danger)
    } else await walk(ctx, ARENA, danger)
    return waiting('島の中央でドラゴン・クリスタル・出口の受信を確認しています。')
  }
  const weapon = perched ? 'melee' : 'bow'
  try {
    const result = stranded && !perched ? null : await runtime.expeditionStrike(dragon, weapon, { signal, stranded: !!stranded })
    if (result?.hitsRequested || result?.shotsRequested) record.engagedDragon = String(dragon.uniqueId)
    if (result?.targetDead && result.serverConfirmed) record.deathSeen = true
    if (result?.hitsRequested || result?.shotsRequested || record.deathSeen) return working(perched ? '中央に降りたドラゴンを剣で攻撃しています。' : '飛行中のドラゴンを弓で攻撃しています。')
  } catch (error) {
    if (!FLIGHT_BLOCKED.has(error.code) && !['NO_AMMO', 'NO_BOW'].includes(error.code)) throw error
  }
  // Circle into sword reach instead of charging through the same line
  // of breath each time. Stay on supported blocks and change sides on refusal.
  const radius = distance(at, ARENA)
  if (perched && radius > 8) {
    const angle = Math.atan2(at.z - ARENA.z, at.x - ARENA.x)
    const nextRadius = Math.max(4, radius - 5)
    for (const dir of [record.flank ?? 1, -(record.flank ?? 1)]) {
      const turn = angle + dir * Math.min(0.8, 6 / nextRadius)
      const aim = { x: ARENA.x + nextRadius * Math.cos(turn), z: ARENA.z + nextRadius * Math.sin(turn) }
      const step = nextGround(getBlock, at, aim, q => danger(center(q)))
      if (!step || distance(step, at) < 1 || distance(step, ARENA) > radius + 0.2) continue
      if (await ctx.hands.walk(step, { sprint: ctx.operations?.food?.snapshot?.()?.hunger > 8 })) {
        record.flank = dir
        return working('ブレスの正面を避け、横からドラゴンへ近づきます。')
      }
      if (ctx.cancelled?.()) return waiting('ドラゴンへの接近を中断しました。')
    }
  }
  // Every pass ends with another landing. Staying near the fountain
  // between shots avoids crossing the belt of breath clouds again.
  const theta = (record.survey ?? 0) * Math.PI / 4
  const toward = perched ? dragon.position : { x: Math.cos(theta) * 5, z: Math.sin(theta) * 5 }
  const dash = perched && distance(at, toward) > 6 && ctx.operations?.food?.snapshot?.()?.hunger > 8
  if (!await walk(ctx, toward, danger, dash ? { sprint: true } : undefined)) record.survey = ((record.survey ?? 0) + 1) % 8
  return working(perched ? 'ブレスを避け、剣が届く足場へ近づきます。' : stranded ? '食料と釣りの道具が不足しているため、ドラゴンの着地に備えて剣で戦える位置へ移動します。' : '島の内側でドラゴンの射線を取り直します。')
}

module.exports = { runDragonEndStep, openCage, cageWay, cageWindow, firingSite }
