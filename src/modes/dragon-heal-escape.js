'use strict'

// Hazard detection and safe step-away for the expedition's health wait (dragon-heal.js).
//
// Live 2026-12-07 03:10-03:11 JST (Easy, Nether by the gate (1933, 73, 1456)):
// hit by a ghast to health 10.8, the wait stood on the same spot with
// 「安全な場所で食事を取り、体力18以上への回復を待ちます。」 while losing
// 1 health every 0.5 s from fire until death.
//
// Never move toward or adjacent to lava. Only step to received solid ground
// with two received open air cells and no adjacent lava.

const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const FIRE_BODY = /^minecraft:(?:fire|soul_fire|campfire|soul_campfire)$/
const FIRE_FLOOR = /^minecraft:(?:magma|campfire|soul_campfire)$/
const LAVA = /^minecraft:(?:flowing_)?lava$/
const HAZARD = /water|lava|fire|magma|cactus|campfire|powder_snow|cobweb|sweet_berry|wither_rose|pointed_dripstone/

const HALF_WIDTH = 0.3
const HEIGHT = 1.8
const EPS = 1e-4
const FLOOR_TOUCH = 0.05
const DROP_WINDOW_MS = 4000
const WATCH_RESET_MS = 15000
const SAY_MS = 10000

function scopeOf (state, host = null) {
  if (!state) return null
  const life = host?.getLife?.()
  const deathId = life?.deathId ?? state.lifecycle?.deathId ?? ''
  return [state.connectionId ?? '', state.dimension ?? '', deathId].join('/')
}

// Observe the server's own onfire metadata flag from set_entity_data without
// requiring a host restart (hot-reloaded with the runtime).
function observeOwnFire (host, packet, now = Date.now) {
  if (!host || !Array.isArray(packet?.metadata)) return false
  const state = host.getState?.() ?? host.state ?? null
  if (!state || state.runtimeEntityId == null) return false
  if (String(packet.runtime_entity_id) !== String(state.runtimeEntityId)) return false
  for (const entry of packet.metadata) {
    if (entry?.key !== 'flags' && entry?.key !== 0) continue
    if (typeof entry?.value?.onfire !== 'boolean') continue
    if (host.shared) {
      host.shared.ownOnFire = {
        onFire: entry.value.onfire,
        scope: scopeOf(state, host),
        at: now()
      }
    }
    return true
  }
  return false
}

function isOnFire (raw, shared, host = null) {
  const physical = raw?.predicted?.physicsState ?? raw?.physicsState
  if (raw?.onFire === true || raw?.isOnFire === true || raw?.burning === true) return true
  if (physical?.onFire === true || physical?.fireTicks > 0) return true
  const observed = shared?.ownOnFire
  if (observed?.onFire !== true) return false
  const currentScope = scopeOf(raw, host)
  if (observed.scope && currentScope && observed.scope !== currentScope) return false
  return true
}

function inFireHazard (getBlock, feet) {
  if (typeof getBlock !== 'function' || !feet || ![feet.x, feet.y, feet.z].every(Number.isFinite)) return false
  const xLo = Math.floor(feet.x - HALF_WIDTH + EPS), xHi = Math.floor(feet.x + HALF_WIDTH - EPS)
  const zLo = Math.floor(feet.z - HALF_WIDTH + EPS), zHi = Math.floor(feet.z + HALF_WIDTH - EPS)
  // A fire under feet that stand on the cell's top face counts too: with the feet read at 75.99999 the body test saw fire
  // at Y75 (BODY_HAZARD) while this test, rounding up to Y76, saw none, so the fire step was skipped and the escape
  // answered no_known_escape_origin (live 2026-12-08 22:57:28 JST, nether (1938, 75, 1464)). A fire in the cell below
  // the feet is never a floor, so it is a hazard either way.
  const yLo = Math.floor(feet.y - FLOOR_TOUCH), yHi = Math.floor(feet.y + HEIGHT - EPS)
  for (let x = xLo; x <= xHi; x++) {
    for (let z = zLo; z <= zHi; z++) {
      for (let y = yLo; y <= yHi; y++) {
        const b = getBlock(x, y, z)
        if (b?.known === true && FIRE_BODY.test(b.name ?? '')) return true
      }
      const below = getBlock(x, Math.floor(feet.y - EPS), z)
      if (below?.known === true && FIRE_FLOOR.test(below.name ?? '')) return true
    }
  }
  return false
}

function nearLava (getBlock, p) {
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      for (let dy = -1; dy <= 1; dy++) {
        const b = getBlock(p.x + dx, p.y + dy, p.z + dz)
        if (b?.known === true && LAVA.test(b.name ?? '')) return true
      }
    }
  }
  return false
}

function nearFire (getBlock, p) {
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      for (let dy = -1; dy <= 1; dy++) {
        const b = getBlock(p.x + dx, p.y + dy, p.z + dz)
        if (b?.known === true && (FIRE_BODY.test(b.name ?? '') || FIRE_FLOOR.test(b.name ?? ''))) return true
      }
    }
  }
  return false
}

function safeFloor (b) {
  return b?.known === true && b.boundingBox === 'block' && !b.extra?.length && !AIR.test(b.name ?? '') && !HAZARD.test(b.name ?? '')
}

function safeOpen (b) {
  return b?.known === true && !b.extra?.length && !HAZARD.test(b.name ?? '') && (AIR.test(b.name ?? '') || b.boundingBox === 'empty')
}

function findSafeEscapeCells (getBlock, feet, { radius = 6, inFire = false } = {}) {
  if (typeof getBlock !== 'function' || !feet || ![feet.x, feet.y, feet.z].every(Number.isFinite)) return []
  const origin = { x: Math.floor(feet.x), y: Math.floor(feet.y + 0.001), z: Math.floor(feet.z) }
  const found = []
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      for (const dy of [0, 1, -1]) {
        const p = { x: origin.x + dx, y: origin.y + dy, z: origin.z + dz }
        if (p.x === origin.x && p.y === origin.y && p.z === origin.z) continue
        const dist = Math.hypot(p.x - origin.x, p.y - origin.y, p.z - origin.z)
        if (dist > radius + 0.5) continue
        if (!safeFloor(getBlock(p.x, p.y - 1, p.z))) continue
        if (!safeOpen(getBlock(p.x, p.y, p.z)) || !safeOpen(getBlock(p.x, p.y + 1, p.z))) continue
        // Never move adjacent to lava.
        if (nearLava(getBlock, p)) continue
        const roof = safeFloor(getBlock(p.x, p.y + 2, p.z)) ? 1 : 0
        const fireAdj = nearFire(getBlock, p) ? 1 : 0
        found.push({ p, dist, roof, fireAdj })
      }
    }
  }
  if (inFire) {
    // Standing in fire: step out to the closest safe non-fire-adjacent cell first.
    found.sort((a, b) => a.fireAdj - b.fireAdj || a.dist - b.dist || b.roof - a.roof)
  } else {
    // Burning or taking repeated damage: prefer a roofed cell 2-6 m away, clear of fire and lava.
    found.sort((a, b) => a.fireAdj - b.fireAdj || b.roof - a.roof || Math.abs(a.dist - 3.5) - Math.abs(b.dist - 3.5))
  }
  return found.map(item => item.p)
}

// Track whether health keeps dropping during the health wait itself.
function trackHealDamage (shared, health, now = Date.now()) {
  if (!shared || !Number.isFinite(health)) return false
  const prev = shared.dragonHealWatch
  if (!prev || now - Number(prev.at ?? 0) > WATCH_RESET_MS) {
    shared.dragonHealWatch = { health, droppedAt: 0, drops: 0, at: now }
    return false
  }
  if (health < prev.health - 0.05) {
    prev.health = health
    prev.droppedAt = now
    prev.drops = (prev.drops ?? 0) + 1
    prev.at = now
  } else if (health > prev.health + 0.05) {
    prev.health = health
    prev.droppedAt = 0
    prev.drops = 0
    prev.at = now
  } else {
    prev.at = now
  }
  return prev.drops >= 1 && now - prev.droppedAt <= DROP_WINDOW_MS
}

async function runWithHazardEscape (shared, fn) {
  if (shared) shared.dragonHazardEscapeActive = true
  try {
    return await fn()
  } finally {
    if (shared) shared.dragonHazardEscapeActive = false
  }
}

function refusal (ctx) {
  try {
    const why = ctx?.hands?.why?.() ?? ctx?.why?.()
    if (!why) return '?'
    return (typeof why === 'string' ? why : why.code ?? why.reason ?? JSON.stringify(why)).toString().slice(0, 80)
  } catch { return '?' }
}

async function escapeHazard ({ ctx, shared, feet, inFire, onFire, losingHealth }) {
  const walk = ctx?.hands?.walk ?? ctx?.walk
  if (typeof walk !== 'function' || typeof ctx?.getBlock !== 'function' || !feet) return null
  const candidates = findSafeEscapeCells(ctx.getBlock, feet, { inFire })
  // Why no step was taken, once per SAY_MS: a ghast's fire burned the Bot from 18.4 to 0 in ten seconds and nothing
  // said whether a cell was found or the walk refused (live 2026-12-09 01:21:41-51 JST, nether (1946, 85, 1496)).
  const say = why => {
    if (!shared || Date.now() - Number(shared.dragonHazardSaidAt ?? 0) < SAY_MS) return
    shared.dragonHazardSaidAt = Date.now()
    ctx.log?.(`火や危険から離れる場所: ${why}（足 ${[feet.x, feet.y, feet.z].map(v => Math.floor(v)).join(', ')}）`)
  }
  if (!candidates.length) { say('溶岩から離れた安全なマスが 6m 以内にありません'); return null }
  // Each refused walk keeps its reason: the Bot burned from 13.8 to 0 in seven seconds at (1910, 71, 2122) with only
  // 「近い 3 マスへ歩けませんでした」 in the log, so nobody could tell whether the origin, the lava or the cells were refused
  // (live 2026-12-10 00:56:25-32 JST, nether by the fortress).
  const whys = []
  const moved = await runWithHazardEscape(shared, async () => {
    for (const p of candidates.slice(0, 3)) {
      if (ctx.signal?.aborted || ctx.aborted?.()) return false
      try {
        // Through the burns: each one ended the step out of the fire (live 2026-12-11 15:37:41-50 JST, 11 burns).
        if (await walk({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 }, { throughDamage: true })) return true
        whys.push(`${p.x},${p.y},${p.z}:${refusal(ctx)}`)
      } catch (error) {
        if (ctx.signal?.aborted) throw error
        whys.push(`${p.x},${p.y},${p.z}:${String(error?.message ?? error).slice(0, 80)}`)
      }
    }
    return false
  })
  if (!moved) { say(`近い ${Math.min(3, candidates.length)} マスへ歩けませんでした [${whys.join(' / ')}]`); return null }
  const reason = inFire
    ? '足元の火や危険から安全なマスへ離れます。'
    : onFire
      ? '燃えているため、危険な場所から離れて回復します。'
      : losingHealth
        ? '回復待ち中も体力が減っているため、安全な場所へ移動します。'
        : '危険から離れて回復します。'
  return { phase: 'recovering', reason }
}

module.exports = {
  observeOwnFire,
  isOnFire,
  inFireHazard,
  nearLava,
  nearFire,
  findSafeEscapeCells,
  trackHealDamage,
  runWithHazardEscape,
  escapeHazard
}
