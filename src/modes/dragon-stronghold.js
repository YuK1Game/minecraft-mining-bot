'use strict'

const { blocked } = require('./return/return-result')
const { underCover } = require('./player-surface')
const { walkableCells } = require('./player-drops')
const { stands, clearLine } = require('./house/house-steps')
const { createHousePorts } = require('./house/house-ports')
const { bedStands, standByBed } = require('./house/house-spawn')
const { EYES_WANTED, EYES_TO_THROW } = require('./stronghold/eye-plan')
const { keepInventoryRule } = require('./keep-inventory')
const { lureEnderman } = require('./stronghold/enderman-lure')
const { chase } = require('./stronghold/enderman-chase')
const { refit } = require('./stronghold/refit')
const { survey } = require('./stronghold/portal-survey')
const { surfaceRoute } = require('./stronghold/surface-route')
const { active, air, cell, center, digStep, dir, distance, flat, floor, frames, intersection, localSurvey, miningTarget, navigate, read, standsAround } = require('./dragon-stronghold-navigation')

const EYE = 'minecraft:ender_eye', PEARL = 'minecraft:ender_pearl', ROD = 'minecraft:blaze_rod', POWDER = 'minecraft:blaze_powder'
const working = (reason, result = null) => result ? { phase: 'working', reason, result } : { phase: 'working', reason }
const waiting = reason => ({ phase: 'waiting', reason })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const eyeActor = a => a?.entityType === 'minecraft:eye_of_ender_signal' && a.position && a.dimension === 'overworld'
const comparable = (p, q) => p && q && p.x === q.x && p.y === q.y && p.z === q.z

function createDragonStronghold (ctx) {
  const { runtime, operations, getBlock, getFeet, hands, cancelled, supplies } = ctx
  const inventory = () => ctx.shared.inventoryUncertain ? null : runtime.inventory()
  const items = () => inventory()?.items ?? []
  const bedItem = () => items().find(row => /^minecraft:(?:bed|[a-z_]+_bed)$/.test(row.name) && row.count > 0)?.name
  const count = name => items().reduce((sum, row) => sum + ((row.name === name || name === 'minecraft:bed' && row.name === bedItem()) && row.count > 0 ? row.count : 0), 0)
  const actors = () => runtime.host().entities.snapshot({ kind: 'all' })
  const ports = createHousePorts({ operations, getBlock, getInventory: inventory, disposed: cancelled })
  async function slotFor (name) {
    const find = () => items().find(i => i.name === name && i.count > 0 && i.slot <= 8)
    if (!find()) {
      const row = items().find(i => i.name === name && i.count > 0)
      if (!row || cancelled()) return null
      await operations.inventory.equip(row.slot)
    }
    return find()?.slot ?? null
  }

  async function trip (p, until = null) {
    if (!cancelled() && !operations.quarry.travelStatus().busy) return ctx.travelTo({ destination: { x: Math.round(p.x), z: Math.round(p.z) } }, { aborted: cancelled, ...(until ? { until } : {}) })
  }

  // A thrice-refused trip will not start from this 16m cell (dragon-trip.js).
  // Do not report progress or call it again on every tick. Ask the normal,
  // safety-gated standstill handler once; a refusal keeps the trip spent.
  async function surfaceTrip (goal, reason) {
    ctx.activity?.(reason)
    const route = surfaceRoute(ctx, goal)
    if (await route?.swim()) return working('要塞方向の水面で前進を確認しました。次の岸を探します。')
    const p = route?.target ?? goal
    const at = getFeet()
    ctx.shared.strongholdLastSurfaceTrip = [at?.x, at?.z, p?.x, p?.z].every(Number.isFinite)
      ? [at.x, at.z, Math.round(p.x), Math.round(p.z)].map(n => Math.floor(n / 16)).join(',')
      : null
    let shown = reason
    const check = () => {
      const status = operations.quarry.travelStatus()
      const waiting = ['night', 'rest', 'morning', 'clock_wait'].includes(status?.phase)
      const message = waiting && status.message ? status.message : reason
      if (shown !== message) { ctx.activity?.(message); shown = message }
      return !waiting && route?.until?.() === true
    }
    const out = await require('./stronghold/swim-shore').withHeading(ctx, p, () => trip(p, ctx.activity ? check : route?.until))
    if (await route?.note(out)) return working('水辺を越えて前進した位置を確認しました。要塞への経路を調べ直します。')
    if (cancelled()) return waiting('要塞への移動を中断しました。')
    if (out?.ended !== 'spent') {
      delete ctx.shared.strongholdSpentTrip
      return working(route?.via ? '行き止まりを迂回して要塞へ向かいます。' : reason)
    }
    const feet = getFeet()
    const key = feet && [feet.x, feet.z, Math.round(p.x), Math.round(p.z)].map(n => Math.floor(n / 16)).join(',')
    const fresh = key && key !== ctx.shared.strongholdSpentTrip
    if (fresh) {
      ctx.shared.strongholdSpentTrip = key
      if (!ctx.shared.standstillAside) require('./standstill-aside').request(ctx.shared, { now: ctx.now, reason: '要塞への出発地点を変更', leaveChunk: true })
    }
    return {
      ...waiting('同じ場所から要塞への移動が3回止まったため、別の安全な出発地点を探します。'),
      result: blocked('STRONGHOLD_TRIP_SPENT', { kind: fresh ? 'now' : 'position_changed' })
    }
  }

  function trail (s) {
    const route = s.route ??= [], at = cell(getFeet())
    if (!route.length || distance(route.at(-1), at) >= 3) {
      const back = route.findIndex(p => distance(p, at) < 1.6)
      if (back >= 0) route.splice(back + 1)
      else if (route.length < 4096) route.push(at)
    }
  }

  // The projectile must first appear beside this thrower. Previously tracked
  // eyes, any item drops, and a second player's ambiguous throw are excluded.
  async function throwEye (s) {
    const pos = ctx.where(), before = new Set(actors().filter(eyeActor).map(a => a.runtimeId)), slot = await slotFor(EYE)
    if (!pos || slot == null || cancelled()) return waiting('エンダーアイと現在位置の受信を待っています。')
    if (actors().some(a => a.kind === 'player' && a.position && distance(a.position, pos) < 5)) return waiting('近くのプレイヤーから離れてアイの飛ぶ方向を測ります。')
    await operations.interactions.useDragonItem({ item: EYE, slot })
    let id = null, start = null, end = null
    for (let t = 0; t < 65 && !cancelled(); t++) {
      const seen = actors().filter(a => eyeActor(a) && !before.has(a.runtimeId))
      if (!id) {
        const nearby = seen.filter(a => distance(a.position, pos) < 4)
        if (nearby.length > 1) break
        if (nearby.length === 1) { id = nearby[0].runtimeId; start = { ...nearby[0].position } }
      }
      const current = id && seen.find(a => a.runtimeId === id)
      if (id && !current) break
      if (current) end = { ...current.position }
      await sleep(55)
    }
    if (cancelled()) return waiting('アイの観測を中断しました。')
    if (!end || !start) return waiting('投げたアイの飛行を受信できませんでした。残数を照合します。')
    const len = flat(start, end)
    if (end.y < start.y - 0.5) {
      s.surface = { x: Math.round(end.x), y: Math.floor(getFeet().y), z: Math.round(end.z) }
      s.destination = null
    } else if (len >= 3) {
      const ray = { x: start.x, z: start.z, dx: (end.x - start.x) / len, dz: (end.z - start.z) / len }
      const previous = s.rays ?? []
      const target = [...previous].reverse().map(r => intersection(r, ray)).find(Boolean)
      s.rays = [...previous.slice(-5), ray]
      s.triangulated = Boolean(target)
      // Keep the intersection itself. Truncating it to a waypoint forced
      // another throw every 320 m even when both bearings were good.
      s.destination = target ?? { x: Math.round(ray.x + ray.dx * 96 - ray.dz * 96), z: Math.round(ray.z + ray.dz * 96 + ray.dx * 96) }
    } else return waiting('アイの移動量が小さいため方向を再測定します。')
    const drop = actors().find(a => a.name === EYE && a.kind === 'item' && a.position && flat(a.position, end) <= 4)
    if (drop && !cancelled()) await hands.approach(drop.position, 0.8)
    return working(s.surface ? 'アイが地下へ向かう地点を確認しました。' : s.triangulated
      ? 'アイの飛行方向が交わる地点を推定しました。' : '飛行軌跡を記録しました。地上を進んで再測定します。')
  }

  async function pearls (s, signal) {
    const feet = getFeet()
    const drop = actors().find(a => a.kind === 'item' && a.name === PEARL && a.position && distance(a.position, feet) < 15)
    if (drop) {
      await hands.approach(drop.position, 0.9)
      return working('観測したエンダーパールを回収します。')
    }
    // The draw and the strike from under a roof: stronghold/enderman-lure.js.
    const { mob, result: lured } = await lureEnderman(ctx, { dimension: 'overworld', signal, working })
    if (lured) return lured
    // Scout accessible cave levels as well as the surface; a Realm may have
    // permanent daylight. Prefer horizontal travel in existing dark cavities.
    const anchor = s.hunt ??= { ...cell(feet), visits: {} }
    // Walked, else dug, and left alone when it comes no nearer: stronghold/enderman-chase.js.
    if (mob && await chase(ctx, anchor, mob)) return working('受信したエンダーマンのいる通路へ向かいます。')
    const below = { x: anchor.x + 8, y: anchor.y - 14, z: anchor.z + 8 }
    if (feet.y > below.y + 1) {
      if (!await navigate(ctx, anchor, below)) await digStep(ctx, anchor, below, true)
    } else if (!await navigate(ctx, anchor, below, { explore: true })) {
      await digStep(ctx, anchor, { ...below, x: below.x + 24 }, false)
    }
    return working('高さ2の退路を残して洞窟を探索し、エンダーパールを集めます。')
  }

  async function makeEyes (record, target, signal) {
    const needed = target - count(EYE)
    if (needed <= 0) return null
    if (!count(POWDER)) {
      if (!count(ROD)) {
        const s = record.stronghold, gate = record.nether?.homeGate
        if (gate && flat(getFeet(), gate) > 24) {
          if (operations.quarry.travelStatus().busy) return working('ブレイズ素材の補給のため地上のゲートへ戻ります。')
          if (ctx.climbUp && underCover(getBlock, ctx.where())) await ctx.climbUp(cancelled)
          else await trip(gate)
          return working('ブレイズ素材の補給のため地上のゲートへ戻ります。')
        }
        if (s.surface) s.resumeSurface = true
        record.stage = 'nether'
        return working('アイに必要なブレイズ素材をネザーで追加調達します。')
      }
      await ports.craft(POWDER, Math.min(count(ROD), Math.ceil(needed / 2)))
      return working('ブレイズロッドからパウダーを作り、受信数を確認します。')
    }
    if (!count(PEARL)) {
      const feet = getFeet()
      const nearPearl = actors().find(a => a.kind === 'item' && a.name === PEARL && a.position && distance(a.position, feet) < 15)
      if (nearPearl) {
        await hands.approach(nearPearl.position, 0.9)
        return working('観測したエンダーパールを回収します。')
      }
      const s = record.stronghold, gate = record.nether?.homeGate
      if (gate && record.nether.barterExhausted !== true && typeof supplies?.acquire === 'function') {
        if (flat(feet, gate) > 24) {
          if (operations.quarry.travelStatus().busy) return working('ピグリン交易のため地上のゲートへ戻ります。')
          if (ctx.climbUp && underCover(getBlock, ctx.where())) await ctx.climbUp(cancelled)
          else await trip(gate)
          return working('ピグリン交易のため地上のゲートへ戻ります。')
        }
        if (s.surface) s.resumeSurface = true
        record.nether.barterGoal = target
        record.stage = 'nether'
        return working('エンダーパールをネザーのピグリン交易で集めます（金インゴットを準備して出発します）。')
      }
      // Then the endermen of a warped forest the nether trips came by (nether/warped-forest.js).
      const scouting = gate && require('./nether/warped-scout').available(ctx, record.nether)
      if (gate && (scouting || require('./nether/warped-forest').huntOpen(record.nether))) {
        if (flat(feet, gate) > 24) {
          if (operations.quarry.travelStatus().busy) return working('歪んだ森へ向かうため地上のゲートへ戻ります。')
          if (ctx.climbUp && underCover(getBlock, ctx.where())) await ctx.climbUp(cancelled)
          else await trip(gate)
          return working('歪んだ森へ向かうため地上のゲートへ戻ります。')
        }
        if (s.surface) s.resumeSurface = true
        record.nether.pearlGoal = target
        if (scouting) require('./nether/warped-scout').prepare(ctx, record.nether)
        record.stage = 'nether'
        if (scouting) return working('ネザーで歪んだ森を探すための道具を準備します。')
        return working('エンダーパールをネザーの歪んだ森のエンダーマンから集めます。')
      }
      return pearls(record.stronghold, signal)
    }
    await ports.craft(EYE, Math.min(needed, count(POWDER), count(PEARL)))
    return working('パールとブレイズパウダーからエンダーアイを作ります。')
  }

  function visibleFrame (portal, feet) {
    const eye = { ...feet, y: feet.y + 1.62 }
    return frames(portal).some(f => {
      const top = { x: f.x + 0.5, y: f.y + 13 / 16 + 0.01, z: f.z + 0.5 }
      return read(getBlock, f)?.name === 'minecraft:end_portal_frame' && eye.y > top.y && distance(eye, top) < 4.5 && clearLine(getBlock, eye, top, f)
    })
  }
  async function approachPortal (s) {
    const at = getFeet(), p = s.portal
    if (s.stair?.entered && at.y > p.y + 2 && await require('./stronghold/portal-stairs').descendAgain(ctx, s)) return false
    if (s.stair?.entered && distance(center(p), at) <= 8 && Math.abs(at.y - p.y) <= 2.1 &&
        frames(p).every(f => read(getBlock, f)?.name === 'minecraft:end_portal_frame' && read(getBlock, f)?.known === true)) return true
    if (distance(center(p), at) <= 8 && (s.bed && bedAlive(s.bed) || visibleFrame(p, at))) return true
    if (s.bed && bedAlive(s.bed) && distance(center(s.bed), at) <= 4 && distance(center(p), at) <= 18) return true
    if (distance(center(p), at) <= 18) {
      const cells = [...walkableCells({ ...at, y: at.y + 1.62 }, getBlock).values()]
      const candidates = cells.filter(q => flat(center(q), center(p)) >= 3 && distance(center(q), center(p)) < 8 && visibleFrame(p, center(q)))
      for (const q of candidates.sort((a, b) => distance(center(a), at) - distance(center(b), at)).slice(0, 3)) {
        if (cancelled()) return false
        if (await hands.walk(center(q))) return true
      }
    }
    const approach = s.surface ?? s.portal
    if (flat(at, approach) > 64) { await trip(approach, () => !!getFeet() && flat(getFeet(), approach) <= 24); return false }
    if (s.route?.length) {
      const cells = walkableCells({ ...at, y: at.y + 1.62 }, getBlock)
      const target = s.route.findLast(pt => [...cells.values()].some(q => comparable(q, pt)) && distance(center(pt), at) > 1.5 && distance(center(pt), at) < 13 && distance(center(pt), p) < distance(at, p))
      if (target && await hands.walk(center(target))) return false
    }
    const goal = dir.map(([dx, dz]) => ({ x: p.x + 4 * dx, y: p.y, z: p.z + 4 * dz })).sort((a, b) => distance(a, at) - distance(b, at))[0]
    if (!await navigate(ctx, s, goal) && !s.stair?.roof) await digStep(ctx, s, goal, false)
    return false
  }

  async function findRoom (s) {
    const at = cell(getFeet())
    if (flat(at, s.surface) > 36 && !s.inside) return surfaceTrip(s.surface, 'アイが沈んだ地点へ戻ります。')
    trail(s)
    const found = localSurvey(getBlock, at)
    if (found.portal) { s.portal = found.portal; return working('12個の枠を受信し、ポータルの中心を記録しました。') }
    if (found.brick) {
      if (distance(at, found.brick) <= 2.6) s.inside = true
      if (!s.inside) {
        if (!await navigate(ctx, s, center(found.brick))) await digStep(ctx, s, found.brick, false)
        return working('受信した石レンガ構造へ近づきます。')
      }
      if (await navigate(ctx, s, at, { explore: true })) return working('要塞の通路と分岐を探索しています。')
      await digStep(ctx, s, found.brick, false)
    } else if (s.inside && await navigate(ctx, s, at, { explore: true })) return working('未探索の要塞通路へ進みます。')
    else await digStep(ctx, s, { ...s.surface, y: -61 }, true)
    return working('退路となる階段を残しながら要塞を探します。')
  }

  function bedAlive (p) {
    if (!p) return false
    const b = read(getBlock, p)
    return b?.known === true && b.name === 'minecraft:bed'
  }
  function spawnMatches (p) {
    const set = ctx.shared.lastSpawnSet
    return [0, 'player'].includes(set?.type) && [0, 'overworld'].includes(set.dimension) && set.position && distance(set.position, p) <= 3
  }
  async function prepareBed (s) {
    if (!s.bed || !bedAlive(s.bed)) {
      if (s.bed && read(getBlock, s.bed)?.known !== true) return waiting('前哨ベッドの地形を確認しています。')
      if (!count('minecraft:bed')) { const got = await supplies.acquire('bed', 1); return working(got.reason, got.result) }
      const at = getFeet(), nearby = [...walkableCells({ ...at, y: at.y + 1.62 }, getBlock).values()]
      const choices = nearby.filter(p => flat(center(s.portal), center(p)) >= 5 && flat(center(s.portal), center(p)) <= 12 && Math.abs(s.portal.y - p.y) <= 3 && floor(getBlock(p.x, p.y - 1, p.z)) && air(read(getBlock, p)))
      choices.sort((a, b) => distance(center(a), at) - distance(center(b), at))
      // Starting a move can take seconds. Bound each pass and resume with
      // other candidate cells instead of repeating a whole floor in one tick.
      const offset = (s.bedCursor ?? 0) % Math.max(1, choices.length)
      s.bedCursor = offset + 3
      for (const foot of choices.slice(offset, offset + 3)) for (const [dx, dz] of dir) {
        if (cancelled()) return waiting('ベッド設置を中断しました。')
        const head = { x: foot.x + dx, y: foot.y, z: foot.z + dz }
        const stand = { x: foot.x - dx + 0.5, y: foot.y, z: foot.z - dz + 0.5 }
        if (!nearby.some(p => comparable(p, cell(stand))) || !air(read(getBlock, head)) || !floor(getBlock(head.x, head.y - 1, head.z))) continue
        if (!await hands.walk(stand) || cancelled()) continue
        const plan = { position: foot, head, clicked: { ...foot, y: foot.y - 1 }, face: 1, alignFacing: true }
        if (!ports.preview(bedItem(), plan)) continue
        const ok = await ports.place(bedItem(), plan)
        if (bedAlive(foot)) { s.bed = foot; s.spawnAt = null }
        return working(ok ? '要塞に前哨ベッドを置きました。' : '前哨ベッドの設置結果を確認します。')
      }
      return waiting('ポータルと溶岩から離れた、ベッドを置ける通路を探しています。')
    }
    if (s.spawnAt && (![0, 'player'].includes(ctx.shared.lastSpawnSet?.type) || spawnMatches(s.bed))) return null
    // From beside the bed (house/house-spawn.js `standByBed`): the server answers a use from a click's reach 「ベッドが遠い」.
    await standByBed({ getBlock, foot: s.bed, getFeet, walk: stand => hands.walk(stand), previewUse: at => operations.interactions.previewUseBed(at), aborted: cancelled, limit: 8 })
    if (cancelled()) return waiting('リスポーン設定を中断しました。')
    const before = Date.now()
    await operations.interactions.useBed(s.bed)
    for (let n = 0; n < 24 && !cancelled() && !(ctx.shared.lastSpawnSet?.at >= before && spawnMatches(s.bed)); n++) await sleep(150)
    if (!cancelled()) await operations.interactions.wakeBed(s.bed)
    if (ctx.shared.lastSpawnSet?.at >= before && spawnMatches(s.bed)) s.spawnAt = ctx.shared.lastSpawnSet.at
    return working('要塞のベッドを使用し、サーバーの復帰地点通知を照合しました。')
  }

  async function activate (s) {
    if (active(getBlock, s.portal)) return null
    const seenFrom = (f, eye) => {
      const top = { x: f.x + 0.5, y: f.y + 13 / 16, z: f.z + 0.5 }
      return eye && eye.y > top.y && distance(eye, top) < 4.4 && clearLine(getBlock, eye, { ...top, y: top.y + 0.02 }, f)
    }
    const current = ctx.where()
    const empty = frames(s.portal).filter(f => {
      const b = read(getBlock, f)
      return b?.known && b.name === 'minecraft:end_portal_frame' && [0, false].includes(b.properties?.end_portal_eye_bit)
    }).sort((a, b) => Number(seenFrom(b, current)) - Number(seenFrom(a, current)))
    const tried = new Set()
    for (const f of empty) {
      const block = read(getBlock, f)
      if (block?.known !== true || block.name !== 'minecraft:end_portal_frame' || ![0, false].includes(block.properties?.end_portal_eye_bit)) continue
      const slot = await slotFor(EYE)
      if (slot == null || cancelled()) return waiting('空の枠に入れるアイの到着を待っています。')
      const visible = () => seenFrom(f, ctx.where())
      if (!visible()) {
        const click = { clicked: f, face: 1 }
        const usable = p => flat(p, center(s.portal)) >= 2.6 && seenFrom(f, { ...p, y: p.y + 1.62 }) &&
          floor(getBlock(Math.floor(p.x), p.y - 1, Math.floor(p.z)))
        for (const stand of stands(getBlock, { position: f }, click, getFeet()).filter(usable)) {
          if (cancelled()) return waiting('ポータル枠への移動を中断しました。')
          const id = [stand.x, stand.y, stand.z].join()
          if (tried.has(id) || tried.size >= 4) continue
          tried.add(id)
          if (await hands.walk(stand) && visible()) break
        }
      }
      if (!visible() || cancelled()) continue
      await operations.interactions.useDragonItem({ item: EYE, slot, position: f })
      for (let n = 0; n < 12 && !cancelled() && [0, false].includes(read(getBlock, f)?.properties?.end_portal_eye_bit); n++) await sleep(150)
      return working([1, true].includes(read(getBlock, f)?.properties?.end_portal_eye_bit)
        ? `アイが入ったポータル枠を確認しました（${frames(s.portal).filter(q => [1, true].includes(read(getBlock, q)?.properties?.end_portal_eye_bit)).length}/12）。`
        : 'ポータル枠にアイを使った結果を再確認します。')
    }
    const platform = await require('./stronghold/frame-steps').frameSteps(ctx, s, ports, empty, seenFrom)
    if (platform) return working(platform)
    return waiting('ポータル枠と起動した9マスの受信を待っています。')
  }

  async function step (record, { signal } = {}) {
    const s = record.stronghold ??= {}
    const inv = inventory()
    if (runtime.raw().dimension !== 'overworld' || cancelled() || inv?.known !== true || inv.uncertain || !getFeet()) return waiting('現世の位置・持ち物の受信を待っています。')
    if (!s.departed) {
      // What waited at home (valuables-bank.js) is taken back to make the eyes; made, they wait at home again while
      // the kit is got (live 2026-12-11 18:35 JST: all fourteen eyes carried on the walks for raw iron, the Bot hit
      // 20 → 10.7 by two creepers, a skeleton and a witch), and come out once more just before the Bot sets off.
      const bank = require('./valuables-bank')
      const nowMs = (ctx.now ?? Date.now)()
      // Just before setting off the eyes are required: the fetch is not given up (valuables-bank.js `required`).
      const fetchAll = async (required = false) => { const back = await bank.fetch(ctx, s, { acquire: (name, n) => supplies.acquire(name, n), now: nowMs, required }); return back && working(back.reason, back.result) }
      if (count(EYE) + bank.stashed(ctx, EYE) < EYES_WANTED) {
        const back = await fetchAll()
        if (back) return back
        const made = await makeEyes(record, EYES_WANTED, signal)
        if (made) return made
      } else if (!s.kitReady) {
        const home = ctx.shared?.playerBase ?? null
        const kept = await bank.stash(ctx, s, home, { pending: reason => working(reason), now: nowMs })
        if (kept) return kept
      }
      // The spare kit and its chest at the outpost are for a death that loses the kit: while the server keeps the
      // inventory (keep-inventory.js) neither is made, and the bed alone brings the Bot back to the portal.
      const keep = keepInventoryRule(ctx)
      const branch = record.early?.mine?.branch
      // A new storage room may use the two carried chests. An existing
      // withdrawal must keep its turn after it descends into the mine.
      const { refitDiamonds, outpostIron } = require('./mining/mine-commissioning')
      const replaceLater = !keep && count('minecraft:chest') < 2 &&
        !/^(?:minecraft:)?chest$/.test(ctx.shared?.mineFetch?.name ?? '') &&
        (refitDiamonds(ctx, branch?.request) || outpostIron(ctx, branch?.request)) &&
        require('./mining/mine-location').insideMine(ctx, branch)
      const restock = async (name, need) => {
        const got = await supplies.acquire(name, need)
        return working(got.reason, got.result)
      }
      if (!count('minecraft:bed')) return restock('minecraft:bed', 1)
      if (!keep && !replaceLater && count('minecraft:chest') < 2) return restock('minecraft:chest', 2)
      const combat = await supplies.prepare('end')
      if (!combat.done) return working(combat.reason, combat.result)
      if (!keep) {
        if (count('minecraft:chest') < 2) return restock('minecraft:chest', 2)
        const spare = await supplies.prepare('reserve-end-compact')
        if (!spare.done) return working(spare.reason, spare.result)
      }
      s.kitReady = true
      const back = await fetchAll(bank.stashed(ctx, EYE) > 0)
      if (back) return back
      if (count(EYE) < EYES_WANTED) { delete s.kitReady; return working('アイが手元にそろっていないため、もう一度確かめます。') }
      s.departed = true
      return working(keep ? `アイ${EYES_WANTED}個・ベッド・戦闘装備をそろえました。` : `アイ${EYES_WANTED}個・ベッド・ラージチェストの材料・戦闘装備と前哨予備のクラフト資材をそろえました。`)
    }
    if (operations.quarry.travelStatus().busy) return working('記録した目的地まで地上を移動しています。')
    const replacement = await refit(ctx, record, inv)
    if (replacement) return replacement
    if (s.resumeSurface && s.surface) {
      if (flat(getFeet(), s.surface) > 24) return surfaceTrip(s.surface, '補給を終え、記録した要塞入口へ戻っています。')
      s.resumeSurface = false
    }
    const pick = await require('./stronghold/descent-pick').descentPick(ctx, s, inv)
    if (pick) return working(pick)
    if (cancelled()) return waiting('要塞の探索を中断しました。')
    const meal = await require('./stronghold/provisions').provisions(ctx, s, inv)
    if (meal) return working(meal.reason, meal.result)
    if (cancelled()) return waiting('要塞の探索を中断しました。')
    const seedPlan = require('./stronghold/stronghold-seed')
    const here = getFeet()
    const seedFix = here && !s.triangulated && seedPlan.travelGoal(s, s.seedGuess) && flat(here, s.seedGuess) <= seedPlan.REACHED_M
    if (!s.portal && (s.surface || s.triangulated && s.destination || seedFix)) {
      const observed = seedFix ? await survey(ctx, s.seedGuess, seedPlan.REACHED_M) : await survey(ctx, s.surface ?? s.destination)
      if (cancelled()) return waiting('要塞周辺の観測を中断しました。')
      if (observed?.portal) {
        s.portal = observed.portal
        const { x, y, z } = s.portal
        return working(`地下の12個のポータル枠を受信しました。中心は (${x}, ${y}, ${z}) です。`)
      }
      if (observed?.pending) return working(seedFix ? 'シード値から推定した候補の地下でポータル枠を探しています。' : 'アイの示す地点の地下で、ポータル枠の配置を確認しています。')
    }
    if (!s.portal && !s.surface) {
      if (count(EYE) < EYES_TO_THROW) {
        const made = await makeEyes(record, EYES_TO_THROW + 2, signal)
        if (made) return made
      }
      if (ctx.climbUp && underCover(getBlock, ctx.where())) {
        const reason = '要塞の探索を続けるため、地上へ出ます。'
        ctx.activity?.(reason)
        await ctx.climbUp(cancelled)
        return working(reason)
      }
      // A thrown eye that agrees with the seed's stronghold sends the walk there, not on to the next 96 m eye leg.
      let seed = null
      try { seed = runtime.host?.()?.meta?.startGame?.seed ?? null } catch { seed = null }
      if (s.rays?.length && !s.triangulated) {
        const agreed = require('./stronghold/stronghold-seed').seedLeg(s, getFeet(), seed, { eyes: count(EYE), now: (ctx.now ?? Date.now)() })
        if (agreed) { s.destination = null; return surfaceTrip(agreed, `投げたアイの向きがシード値の要塞と合うため、要塞（${agreed.x}, ${agreed.z}）の近くまで地上を移動します。`) }
      }
      if (s.triangulated && s.destination && flat(getFeet(), s.destination) <= 24 && flat(getFeet(), s.destination) > 5) {
        if (await hands.approach(s.destination, 4)) return working('推定地点の近くでアイの高さを再測定します。')
      }
      if (s.destination && flat(getFeet(), s.destination) > 20) return surfaceTrip(s.destination, 'アイの示した方向へ移動します。')
      // Before the first eye, the walk goes to the stronghold the seed predicts (stronghold/stronghold-seed.js).
      const guess = seedPlan.seedLeg(s, getFeet(), seed, { eyes: count(EYE), now: (ctx.now ?? Date.now)() })
      if (guess) return surfaceTrip(guess, `シード値から推定した要塞候補（${guess.x}, ${guess.z}）へ移動しています。`)
      if (seedPlan.holdEye(s, count(EYE))) return waiting(`アイが ${count(EYE)} 個のため投げずに残し、少し休んでからシード値の要塞へ向かい直します。`)
      return throwEye(s)
    }
    if (!s.portal) return findRoom(s)
    if (s.stair?.entered && getFeet().y > s.portal.y + 2) {
      const down = await require('./stronghold/portal-stairs').descendAgain(ctx, s)
      if (down) return working(down)
    }
    const stair = await require('./stronghold/portal-stairs').excavate(ctx, s)
    if (stair) return working(stair)
    if (!await approachPortal(s)) return working('記録した道を使ってポータルの部屋へ近づきます。')
    const spawner = dir.flatMap(([dx, dz]) => [3, 4, 5, 6, 7].flatMap(d => [0, 1, -1].map(dy => ({ x: s.portal.x + dx * d, y: s.portal.y + dy, z: s.portal.z + dz * d })))).find(p => read(getBlock, p)?.name === 'minecraft:mob_spawner')
    if (spawner) {
      if (!await hands.pick(spawner) || cancelled()) return waiting('スポナーを撤去するツルハシを確認しています。')
      const target = { ...miningTarget(spawner, read(getBlock, spawner)), travelStep: true }
      if (!hands.canMine(target)) {
        const near = standsAround(ctx, center(spawner), 1, 3).find(p => distance(center(p), getFeet()) > 0.45)
        if (near) await hands.walk(center(near))
      } else if (await hands.mine(target) && air(read(getBlock, spawner))) return working('スポナーの跡が空気になったことを確認しました。')
      return working('ポータル部屋のシルバーフィッシュスポナーを撤去します。')
    }
    const bed = await prepareBed(s)
    if (bed) return bed
    const spareKit = !keepInventoryRule(ctx)
    if (spareKit && (!s.outpostChest || read(getBlock, s.outpostChest)?.known === true && read(getBlock, s.outpostChest).name !== 'minecraft:chest')) {
      const choices = bedStands(getBlock, s.bed)
      if (distance(getFeet(), center(s.bed)) > 3.5 && choices[0]) { await hands.walk(choices[0]); return working('ベッド脇の備蓄場所へ移動します。') }
      const p = await ctx.storage.chest({ aborted: cancelled, avoid: [s.bed, ...frames(s.portal)] })
      if (p) { s.outpostChest = p; s.reserve = false }
      return working('前哨ラージチェストを設置し、54枠の受信を確認します。')
    }
    if (spareKit && !s.reserve) {
      const result = await supplies.reserve(s.outpostChest, { mode: 'stock', kit: 'end', aborted: cancelled, signal })
      if (result.done) s.reserve = true
      if (!result.done && result.missing && !cancelled()) { const got = await supplies.acquire(result.missing.name, result.missing.count); return working(got.reason, got.result) }
      return working(result.reason)
    }
    if (!active(getBlock, s.portal)) {
      const needed = frames(s.portal).filter(f => [false, 0].includes(read(getBlock, f)?.properties?.end_portal_eye_bit)).length
      if (count(EYE) < needed) return (await makeEyes(record, needed, signal)) ?? waiting('枠の状態を確認しています。')
      return activate(s)
    }
    const battle = await supplies.prepare('end')
    if (!battle.done) return working(battle.reason)
    return { ready: true, phase: 'working', reason: '前哨ベッド・予備装備・起動済みポータルを確認しました。' }
  }

  async function enter (record, { signal } = {}) {
    const s = record.stronghold
    if (!s?.prepared || !s.portal || runtime.raw().dimension !== 'overworld' || cancelled() || !getFeet()) return waiting('エンド入場の準備・次元を確認しています。')
    if (!await approachPortal(s)) return working('要塞のポータルへ戻ります。')
    if (!active(getBlock, s.portal)) return waiting('起動済みポータルの9マスを再確認しています。')
    const replacement = await require('./dragon-end-sword').spareSword(ctx)
    if (replacement) return replacement
    if (cancelled()) return waiting('エンドへの再出撃を中断しました。')
    const at = getFeet()
    // The server can respawn us just behind the bed, outside the
    // eight-block radius. A received, raised outer landing is still in
    // normal walking range there and avoids targeting the middle in lava.
    if (flat(at, center(s.portal)) > (s.spawnAt && bedAlive(s.bed) ? 12 : 8)) {
      await navigate(ctx, s, center(s.portal))
      return working('前哨からポータルの縁へ近づきます。')
    }
    const edges = dir.map(([dx, dz]) => ({
      outer: { x: s.portal.x + 3 * dx, y: s.portal.y, z: s.portal.z + 3 * dz },
      rim: { x: s.portal.x + 2 * dx, y: s.portal.y, z: s.portal.z + 2 * dz },
      hole: { x: s.portal.x + dx, y: s.portal.y, z: s.portal.z + dz }
    })).sort((a, b) => {
      const cost = edge => distance(center(edge.outer), at) - (read(getBlock, { ...edge.outer, y: edge.outer.y - 1 })?.name === 'minecraft:cobblestone' ? 10 : 0)
      return cost(a) - cost(b)
    })
    for (const { outer, rim, hole } of edges) {
      if (cancelled()) break
      const feet = getFeet(), onRim = flat(feet, center(rim)) <= 0.5
      if (!onRim) {
        const y = [outer.y + 1, outer.y].find(y => floor(getBlock(outer.x, y - 1, outer.z)) && air(getBlock(outer.x, y, outer.z)) && air(getBlock(outer.x, y + 1, outer.z)))
        if (y === undefined) continue
        const stand = center({ ...outer, y })
        if (distance(feet, stand) > 0.45 && !await hands.walk(stand)) continue
      }
      if (!cancelled() && active(getBlock, s.portal)) await runtime.enterEndPortal(hole, { signal })
      return working('要塞のポータルに進み、エンドへの次元変更を待っています。')
    }
    const platform = await require('./stronghold/frame-steps').frameSteps(ctx, s, ports, [], null, true)
    if (platform) return working(platform)
    return waiting('起動した面に隣接する安全な足場へ移動します。')
  }

  return { step, enter }
}

module.exports = { createDragonStronghold }
