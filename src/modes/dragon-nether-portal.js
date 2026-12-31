'use strict'

const { clicks, stands, clearLine } = require('./house/house-steps')
const { walkableCells } = require('./player-drops')
const { wrap } = require('../common/work-spans')
const { inside } = require('./house/house-exit')

const obsidian = 'minecraft:obsidian'
const stone = 'minecraft:cobblestone'
const portal = block => block?.known === true && /^minecraft:(?:nether_)?portal$/.test(block.name)
const air = block => block?.known === true && /^minecraft:(?:air|cave_air|void_air)$/.test(block.name) && !block.extra?.length
const floor = block => block?.known === true && block.boundingBox === 'block' && !block.extra?.length && !/lava|fire|magma|cactus|leaves|fence|wall|slab|stairs|chest|bed$/.test(block.name)
const cell = p => ({ x: Math.floor(p.x), y: Math.floor(p.y + 0.001), z: Math.floor(p.z) })
const GATE_WAIT_MS = 30000
const center = p => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 })
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const pending = (reason, result = null) => result ? { done: false, reason, result } : { done: false, reason }
const held = (ctx, name) => (ctx.runtime.inventory()?.items ?? []).filter(i => i.name === name && i.count > 0).reduce((n, i) => n + i.count, 0)
const live = ctx => !ctx.signal?.aborted && !ctx.aborted?.()

function framePlan (origin) {
  const at = (x, y, z = 0) => ({ x: origin.x + x, y: origin.y + y, z: origin.z + z })
  const plan = []
  // These three steps provide a visible upper face even for the top of the frame.
  for (let x = -2; x <= 0; x++) for (let y = 0; y < x + 3; y++) plan.push({ item: stone, position: at(x, y, -1) })
  for (let y = 0; y < 5; y++) for (let x = 0; x < 4; x++) {
    const side = x === 0 || x === 3, cap = y === 0 || y === 4
    if (side || cap) plan.push({ item: side && cap ? stone : obsidian, position: at(x, y) })
  }
  return plan
}

const findSite = wrap('dragon-nether.portal-site', ctx => {
  const base = cell(ctx.getFeet()), cache = new Map()
  const get = (x, y, z) => {
    const key = (x - base.x + 16) * 1024 + (y - base.y + 8) * 32 + z - base.z + 16
    if (!cache.has(key)) cache.set(key, ctx.getBlock(x, y, z))
    return cache.get(key)
  }
  // Keep the entrance and its access steps outside the actual starter house.
  const house = ctx.shared.playerHouse?.origin
  // Nor on the waterguard base's plot: the gate built there was replaced by the base's own blocks (live 2026-12-08).
  const onPlot = o => !!house && [[-3, -2], [4, -2], [-3, 1], [4, 1], [0, 0]].some(([x, z]) => inside(house, { x: o.x + x + 0.5, y: o.y, z: o.z + z + 0.5 }))
  for (const dy of [0, -1, 1, -2, 2]) for (let r = 0; r <= 10; r++) for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
    if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue
    const o = { x: base.x + dx, y: base.y + dy, z: base.z + dz }
    if (house && o.x + 4 >= house.x && o.x - 3 <= house.x + 6 && o.z + 1 >= house.z && o.z - 2 <= house.z + 8) continue
    if (onPlot(o)) continue
    let clear = true
    for (let x = -3; x <= 4 && clear; x++) for (let z = -2; z <= 1 && clear; z++) {
      clear = floor(get(o.x + x, o.y - 1, o.z + z))
      for (let y = 0; y < (z === 0 || z === -1 ? 5 : 2) && clear; y++) clear = air(get(o.x + x, o.y + y, o.z + z))
    }
    if (clear) return o
  }
  return null
})

async function hotbar (ctx, name) {
  const stacks = () => (ctx.runtime.inventory()?.items ?? []).filter(i => i.name === name && i.count > 0)
  let item = stacks().find(i => i.slot >= 0 && i.slot < 9)
  if (!item && stacks().length && live(ctx)) {
    await ctx.operations.inventory.equip(stacks()[0].slot)
    item = stacks().find(i => i.slot >= 0 && i.slot < 9)
  }
  return item?.slot ?? null
}

async function place (ctx, step) {
  const { operations, getBlock } = ctx
  const slot = await hotbar(ctx, step.item)
  if (slot == null || !live(ctx)) return pending('建材のホットバー受信を待っています')
  const here = ctx.getFeet()
  for (const click of clicks(getBlock, step)) {
    const options = { ...click, position: step.position, slot }
    const can = () => operations.interactions.previewPlaceAgainst(options)?.ready === true
    const above = click.face === 1 && here.y + 1.62 <= click.clicked.y + 1
    if (above || !can()) {
      const targets = stands(getBlock, step, click, here).filter(p => click.face !== 1 || p.y + 1.62 > click.clicked.y + 1)
      let moved = false
      for (const target of targets.slice(0, 8)) {
        if (!live(ctx)) return pending('ゲート建設を中断しました')
        if (distance(here, target) > 0.3 && await ctx.hands.walk(target) && can()) { moved = true; break }
      }
      if (!moved) continue
    }
    if (!live(ctx)) return pending('ゲート建設を中断しました')
    const result = await operations.interactions.placeAgainst(options)
    return pending(result?.confirmedBy === 'server_block_and_inventory' ? 'ゲートの建材を1個設置しました' : '設置ブロックと消費を確認しています')
  }
  return pending('建材を置ける面と安全な立ち位置を探しています')
}

function nearestGate (getBlock, at, radius = 6) {
  let best = null
  for (let y = at.y - 4; y <= at.y + 4; y++) for (let x = at.x - radius; x <= at.x + radius; x++) for (let z = at.z - radius; z <= at.z + radius; z++) {
    if (!portal(getBlock(x, y, z)) || !floor(getBlock(x, y - 1, z))) continue
    const candidate = { x, y, z }
    if (!best || distance(at, candidate) < distance(at, best)) best = candidate
  }
  return best
}

async function buildGate (ctx, nether) {
  if (!nether.site) {
    const prepared = await require('./nether/gate-site').prepareGateSite(ctx, nether)
    if (prepared) return prepared
    const site = findSite(ctx)
    if (!site) {
      const at = cell(ctx.getFeet()), seen = nether.siteSearch ??= {}
      const key = p => Math.floor(p.x / 6) + ',' + Math.floor(p.z / 6)
      seen[key(at)] = (seen[key(at)] ?? 0) + 1
      const choices = [...walkableCells(ctx.where(), ctx.getBlock).values()].filter(p => distance(at, p) > 5 && distance(at, p) < 12)
      choices.sort((a, b) => (seen[key(a)] ?? 0) - (seen[key(b)] ?? 0) || distance(b, at) - distance(a, at))
      if (choices.length) await ctx.hands.walk(center(choices[0]))
      return pending('ゲートを建てられる平地を周囲で探しています')
    }
    nether.site = site
    return pending('ゲートの建築場所を記録しました')
  }
  const origin = nether.site
  if (nether.missing && held(ctx, nether.missing.name) < nether.missing.count) { const got = await ctx.supplies.acquire(nether.missing.name, nether.missing.count); return pending(got.reason, got.result) }
  if (distance(ctx.getFeet(), origin) > 12) {
    if (nether.missing?.name === obsidian) {
      const back = await require('./nether/gate-return').returnGateLoad(ctx)
      if (back) return back
      if (!live(ctx) || ctx.cancelled?.()) return pending('ゲートへの帰路を確認し直します。')
      ctx.activity?.('黒曜石を持ってゲート建築地点へ戻っています。')
    }
    if (distance(ctx.getFeet(), origin) > 64) {
      const trip = await ctx.travelTo({ destination: { x: origin.x, ...(Number.isFinite(origin.y) ? { y: origin.y } : {}), z: origin.z } }, { aborted: ctx.aborted })
      if (trip?.ended === 'spent' && ctx.getFeet().y < 32 && typeof ctx.rise === 'function' && live(ctx)) await ctx.rise({ force: true })
    } else await require('./nether/gate-return').reachFrame(ctx, origin)
    return pending('記録済みのゲート建築地点へ戻ります')
  }
  const plan = framePlan(origin)
  const missing = plan.filter(step => ctx.getBlock(step.position.x, step.position.y, step.position.z)?.name !== step.item)
  if (missing.length) {
    const step = missing[0]
    const target = ctx.getBlock(step.position.x, step.position.y, step.position.z)
    if (!air(target)) return pending('ゲートの未完成箇所の空きを確認しています')
    const need = missing.filter(s => s.item === step.item).length
    if (held(ctx, step.item) < need) {
      nether.missing = { name: step.item, count: need }
      const got = await ctx.supplies.acquire(step.item, need)
      return pending(got.reason, got.result)
    }
    delete nether.missing
    return place(ctx, step)
  }
  const foot = { x: origin.x + 1, y: origin.y, z: origin.z }
  // Remembered like the obsidian: without it every step of the search for flint began with the walk back to the frame,
  // and the gravel 25 blocks away was never dug (live 2027-01-01 03:02-03:12 JST, the finished frame at (36,110,-3)).
  if (!held(ctx, 'minecraft:flint_and_steel')) {
    nether.missing = { name: 'minecraft:flint_and_steel', count: 1 }
    const got = await ctx.supplies.acquire('flint_and_steel', 1)
    return pending(got.reason, got.result)
  }
  delete nether.missing
  const top = { x: foot.x + 0.5, y: foot.y + 1, z: foot.z + 0.5 }, here = ctx.getFeet(), eye = { ...here, y: here.y + 1.62 }
  if (distance(eye, top) > 4.2 || eye.y <= top.y || !clearLine(ctx.getBlock, eye, top, foot)) {
    await ctx.hands.walk({ x: top.x, y: foot.y, z: foot.z + 1.5 })
    return pending('黒曜石の上面へ点火できる場所へ移動します')
  }
  const slot = await hotbar(ctx, 'minecraft:flint_and_steel')
  if (slot != null && live(ctx)) await ctx.operations.interactions.useDragonItem({ item: 'minecraft:flint_and_steel', position: foot, slot })
  return pending('点火後のポータルブロックを確認しています')
}

async function useGate (ctx, gate, destination) {
  if (distance(ctx.getFeet(), gate) > 12) {
    if (destination === 'nether' && distance(ctx.getFeet(), gate) > 48 && typeof ctx.travelTo === 'function') {
      // The long trip can lack an exact position update even next to
      // the portal. Hand off to the walk through it; only a received
      // dimension change can confirm that the Bot actually crossed.
      const until = () => {
        const feet = ctx.getFeet()
        return !!feet && distance(feet, center(gate)) <= 6 && portal(ctx.getBlock(gate.x, gate.y, gate.z))
      }
      await ctx.travelTo({ destination: { x: gate.x, ...(Number.isFinite(gate.y) ? { y: gate.y } : {}), z: gate.z } }, { aborted: ctx.aborted, until })
    } else {
      await ctx.hands.approach(center(gate), 5)
    }
    return pending('記録済みのゲートへ戻ります')
  }
  const block = ctx.getBlock(gate.x, gate.y, gate.z)
  if (!portal(block)) {
    const bottom = { ...gate, y: gate.y - 1 }
    if (air(block) && ctx.getBlock(bottom.x, bottom.y, bottom.z)?.name === obsidian && held(ctx, 'minecraft:flint_and_steel')) {
      const eye = ctx.where(), surface = { x: gate.x + 0.5, y: gate.y, z: gate.z + 0.5 }
      if (eye.y > surface.y && distance(eye, surface) < 4.2 && clearLine(ctx.getBlock, eye, surface, bottom)) {
        const slot = await hotbar(ctx, 'minecraft:flint_and_steel')
        if (slot != null && live(ctx)) await ctx.operations.interactions.useDragonItem({ item: 'minecraft:flint_and_steel', position: bottom, slot })
      } else await ctx.hands.approach(surface, 2)
      return pending('消えたゲートに再点火し、ポータルの再出現を確認します')
    }
    return pending('帰り道のポータルブロックの受信を確認しています')
  }
  const at = cell(ctx.getFeet())
  const inPortal = () => { const p = cell(ctx.getFeet()); return portal(ctx.getBlock(p.x, p.y, p.z)) }
  // Dimension evidence arrives independently; never infer entry from footsteps.
  if (!inPortal() && live(ctx)) {
    const walked = await ctx.hands.walk(center(gate))
    if (!walked && !inPortal() && live(ctx)) await climbToGate(ctx, gate)
    // The other portal cells at the feet's level, when the recorded one is refused.
    if (!inPortal() && live(ctx)) {
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const p = { x: gate.x + dx, y: gate.y, z: gate.z + dz }
        if (!portal(ctx.getBlock(p.x, p.y, p.z)) || !live(ctx)) continue
        if (await ctx.hands.walk(center(p)) && inPortal()) break
      }
    }
  }
  // No change of dimension for GATE_WAIT_MS by the gate: a step out and back in (standstill-aside.js) is asked now, not
  // at the standstill watch's 120 s. The Bot stood in the overworld gate 2 min 10 s, and the change came 4 s after the
  // watch's step aside at 120 s (live 2026-12-11 14:35:45-14:37:55 JST, (15464, 72, 11654)).
  // Counted outside the portal too: the Bot said 「ゲート内でネザーへの次元変更を待っています」 for 3 min 20 s at
  // (15464.4, 72, 11653.5), two cells off the portal at x 15462, and the 30 s never began (live 2026-12-11 16:30:21-16:33:38 JST).
  const shared = ctx.shared, inside = inPortal(), feet = cell(ctx.getFeet())
  if (shared && (inside || distance(center(feet), center(gate)) <= 4)) {
    const now = (ctx.now ?? Date.now)(), key = `${destination}:${gate.x},${gate.y},${gate.z}`
    const wait = shared.gateWait?.key === key && now - shared.gateWait.seen < 10000 ? shared.gateWait : { key, since: now }
    shared.gateWait = { ...wait, seen: now }
    if (now - wait.since >= GATE_WAIT_MS) {
      delete shared.gateWait
      require('./standstill-aside').request(shared, { reason: 'gate', now: () => now })
      ctx.log?.(inside
        ? `プレイヤーモード: ゲートの中で ${Math.round((now - wait.since) / 1000)} 秒たっても次元が変わらないため、一度外へ出て入り直します`
        : `プレイヤーモード: ゲートのポータルへ ${Math.round((now - wait.since) / 1000)} 秒入れないため、一度離れて入り直します（足 ${feet.x}, ${feet.y}, ${feet.z}・ゲート ${gate.x}, ${gate.y}, ${gate.z}・${String(ctx.hands?.why?.() ?? '理由不明').slice(0, 80)}）`)
    }
  } else if (shared) delete shared.gateWait
  if (!inside) return pending(`ゲートのポータル（${gate.x}, ${gate.y}, ${gate.z}）へ入る場所へ歩いています`)
  return pending(destination === 'nether' ? 'ゲート内でネザーへの次元変更を待っています' : 'ゲート内で地上への次元変更を待っています')
}

// A plain walk cannot reach a gate set on a ledge above the Bot (2026-12-07 19:14 JST: the Bot stood 7 blocks below
// the overworld gate and waited for a dimension change outside it). Dig or pillar to the stand in front of the gate.
async function climbToGate (ctx, gate) {
  const shared = ctx.shared ?? {}
  if (shared.gateClimbUntil > Date.now()) return false
  const alongX = portal(ctx.getBlock(gate.x + 1, gate.y, gate.z)) || portal(ctx.getBlock(gate.x - 1, gate.y, gate.z))
  const here = ctx.getFeet()
  const fronts = alongX
    ? [{ x: gate.x, y: gate.y, z: gate.z + 1 }, { x: gate.x, y: gate.y, z: gate.z - 1 }]
    : [{ x: gate.x + 1, y: gate.y, z: gate.z }, { x: gate.x - 1, y: gate.y, z: gate.z }]
  fronts.sort((a, b) => distance(center(a), here) - distance(center(b), here))
  const stand = fronts[0]
  let out = null
  try {
    const walk = require('./player-build-walk').createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared?.playerHouse, log: ctx.log })
    out = await walk(stand, {
      done: p => Math.abs(p.x - stand.x) <= 1 && Math.abs(p.z - stand.z) <= 1 && Math.abs(p.y - stand.y) <= 0.5,
      aborted: () => !live(ctx),
      limits: { rise: 12, pad: 6 }
    })
  } catch {}
  if (!out?.ok) { shared.gateClimbUntil = Date.now() + 20_000; return false }
  // The walk ends within a cell of the stand, diagonals included, and from there the step into the gate was never
  // taken: the Bot waited 「ゲート内でネザーへの次元変更を待っています」 at (15464.5, 72, 11653.5), two cells off the
  // portal (15462, 72-74, 11654-11655) (live 2026-12-08 03:54-03:58 JST). It steps onto the stand, then into the gate.
  if (live(ctx)) await ctx.hands.walk(center(stand))
  if (live(ctx)) await ctx.hands.walk(center(gate))
  return true
}

// A player arriving inside a portal must leave it once before a return trip.
// `entrance`: the Bot's own walled corridor by the gate, taken first; then the cells with the fewest drops beside them
// (nether/gate-exit.js).
async function leaveGate (ctx, gate, { entrance = null, toward = null } = {}) {
  const at = cell(ctx.getFeet())
  if (!portal(ctx.getBlock(at.x, at.y, at.z)) && distance(center(at), center(gate)) >= 1) return true
  const cells = walkableCells(ctx.where(), ctx.getBlock)
  const choices = [...cells.values()].filter(p => distance(gate, p) >= 2 && distance(gate, p) <= 5 && air(ctx.getBlock(p.x, p.y, p.z)))
  for (const target of require('./nether/gate-exit').exitOrder(ctx.getBlock, choices, at, entrance, toward).slice(0, 4)) {
    if (live(ctx) && await ctx.hands.walk(center(target), toward ? { sprint: true, throughDamage: true } : undefined)) return true
  }
  return false
}

module.exports = { buildGate, useGate, leaveGate, framePlan, nearestGate, cell, center, distance, held, floor, air, pending, live, place }
