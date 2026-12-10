'use strict'

// Away from the hunting place for a minute, so the zombified piglins that stand round it are gone when the Bot comes
// back, and the room they held is the endermen's.
//
// The nether's monsters are capped (16 in the area round a player), and a monster within 32 m of the player is never
// despawned by distance; beyond 32 m it may be, and at the edge of the simulated area it is at once (the vanilla
// behaviour pack: zombie_pigman, piglin and enderman all carry `minecraft:despawn` with `despawn_from_distance` and
// the default `despawn_from_simulation_edge`; learn.microsoft.com minecraft:despawn, read 2026-12-10 14:00 JST).
// In the warped forest only endermen are made, but the pigmen of the nether wastes beside it walk in and stay: every
// tally of the hunt, 10:00-12:53 JST, counted zombie_pigman 11-16 and piglin 1-4 within 48 m and endermen 0-2, so
// the cap was full of pigmen, and an enderman teleports away and is gone while a pigman stays. Back from a far trip
// (13:21:04) the place had its 11 pigmen again: chunks out of reach are kept, not emptied.
//
// So, with no enderman in sight and PIGMEN_MIN of them round the place, the Bot walks back along its own tunnel
// (tunnel-return.js `tunnelBack`, the way to the gate it takes for supplies) until it stands FLUSH_M from the place on
// the flat, waits WAIT_MS there, and comes back by the tunnel's step to the forest (fortress-tunnel.js), as on a trip.
// What it did is counted: pigmen round the place before and on return, and endermen seen on return. After JUDGE
// tries that left as many pigmen as KEEP of those before, the rule is off for the hunt (`hunt.flushOff`): a rule
// built on read rules, not seen ones, judges itself.
const { tunnelStep } = require('./fortress-tunnel')
const { tunnelBack } = require('./tunnel-return')

const FLUSH_M = 56 // on the flat from the place: past the 32 m that keeps a monster, short of a new trip (ARRIVED_M 64)
const WAIT_MS = 60000
const EVERY_MS = 10 * 60000 // from the arrival, or the last return
const QUIET_MS = 2 * 60000 // no blow given or taken
const OUT_MS = 6 * 60000
const BACK_MS = 6 * 60000
const PIGMEN_MIN = 6
const ROUND_M = 32
const SIGHT_M = 64
const HOME_M = 12
const BACK_AT_M = 3
const JUDGE = 3
const KEEP = 0.6
const LOW_HEALTH = 12

const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const PIGMEN = /^minecraft:(?:zombie_pigman|piglin|piglin_brute)$/

function counts (ctx, home, feet) {
  let actors = []
  try { actors = ctx.runtime.host().entities.snapshot({ kind: 'all' }) } catch { actors = [] }
  const alive = actors.filter(a => a.alive && a.position && a.dimension === 'nether')
  return {
    pigmen: alive.filter(a => PIGMEN.test(a.entityType ?? '') && far(a.position, home) <= ROUND_M).length,
    endermen: alive.filter(a => a.entityType === 'minecraft:enderman' && feet && far(a.position, feet) <= SIGHT_M).length
  }
}

function judge (ctx, hunt) {
  const done = hunt.flushes ?? []
  if (done.length < JUDGE || hunt.flushOff) return
  const last = done.slice(-JUDGE)
  const before = last.reduce((s, f) => s + f.before, 0), after = last.reduce((s, f) => s + f.after, 0)
  if (after <= before * KEEP) return
  hunt.flushOff = true
  ctx.log?.(`プレイヤーモード: 森から離れてブタゾンビを消す試しは、${JUDGE} 回で ${before} 体が ${after} 体にしか減らなかったため、この狩りではやめます`)
}

// → a pending result while the Bot is away from the place or on its way back, null when the hunt goes on.
// `hunt`: nether.pearlHunt (`arrived.cell` is the place, `flush` this rule's record).
// `site`: the hunt's place ({x, z}), the goal of the way back.
async function step (ctx, n, at, hunt, site, { pending, now = Date.now(), walk, recordStep = () => {}, alive = () => true } = {}) {
  const home = hunt.arrived?.cell
  if (!home || !site || !n?.gate) return null
  let f = hunt.flush
  if (f && f.entered !== hunt.arrived.entered) f = hunt.flush = null
  const feet = ctx.getFeet() ?? at
  const health = ctx.runtime.raw?.()?.health
  if (!f || f.phase === 'idle') {
    if (hunt.flushOff) return null
    const since = Math.max(f?.at ?? 0, hunt.arrived.entered ?? hunt.arrived.at ?? 0)
    if (now - since < EVERY_MS) return null
    if (now - Math.max(hunt.struckAt ?? 0, hunt.contactAt ?? 0) < QUIET_MS) return null
    if (Number.isFinite(health) && health <= LOW_HEALTH) return null
    if (flat(at, home) > HOME_M) return null
    const seen = counts(ctx, home, feet)
    if (seen.endermen > 0 || seen.pigmen < PIGMEN_MIN) return null
    f = hunt.flush = { entered: hunt.arrived.entered, phase: 'out', at: now, since: now, before: seen.pigmen }
    delete n.tunnelBack
    ctx.log?.(`プレイヤーモード: 狩り場のまわり ${ROUND_M}m にブタゾンビなどが ${seen.pigmen} 体いて、エンダーマンが見えないため、地下通路を ${FLUSH_M}m 戻って ${Math.round(WAIT_MS / 1000)} 秒待ち、消えてから戻ります（足 ${at.x}, ${at.y}, ${at.z}）`)
  }
  const back = (why) => {
    f.phase = 'back'; f.since = now; f.why = why
    delete n.tunnelBack
    return pending(`狩り場（${site.x}, ${site.z}）へ地下通路で戻ります`)
  }
  if (f.phase === 'out') {
    if (Number.isFinite(health) && health <= LOW_HEALTH) return back('体力')
    if (flat(at, home) >= FLUSH_M) { f.phase = 'wait'; f.since = now; return pending(`狩り場から ${Math.round(flat(at, home))}m 離れて待ちます`) }
    if (now - f.since > OUT_MS) return back('時間切れ')
    const step = await tunnelBack(ctx, n, at, { pending, walk, alive, now })
    if (step) return step
    return back('地下通路で離れられません')
  }
  if (f.phase === 'wait') {
    if (now - f.since < WAIT_MS && !(Number.isFinite(health) && health <= LOW_HEALTH)) return pending(`狩り場から離れて、ブタゾンビが消えるのを待ちます（あと ${Math.ceil((WAIT_MS - (now - f.since)) / 1000)} 秒）`)
    return back('待ち終わり')
  }
  // On the way back: the tunnel's step to the place, as a trip comes, then a walk to the place's own cell; done there
  // or when neither goes on. Flat distance alone took a cell of the tunnel 12 m over the forest for the place
  // (live 2026-12-11 01:4x JST: 「狩り場へ戻りました」 inside the tunnel, and the next hole was dug in its wall).
  if (far(at, home) > BACK_AT_M && now - f.since <= BACK_MS) {
    const step = await tunnelStep(ctx, n, at, site, { pending, walk, recordStep, to: '歪んだ森' })
    if (step) return step
    if (!f.walked && walk) { f.walked = true; if (await walk(home)) return pending(`狩り場（${home.x}, ${home.y}, ${home.z}）へ戻ります`) }
  }
  const seen = counts(ctx, home, feet)
  hunt.flushes = [...(hunt.flushes ?? []), { before: f.before, after: seen.pigmen, endermen: seen.endermen, at: now }].slice(-10)
  ctx.log?.(`プレイヤーモード: 狩り場へ戻りました（足 ${at.x}, ${at.y}, ${at.z}・離れる前のブタゾンビなど ${f.before} 体 → いま ${seen.pigmen} 体、見えるエンダーマン ${seen.endermen} 体${f.why === '待ち終わり' ? '' : `・${f.why}`}）`)
  hunt.flush = { entered: f.entered, phase: 'idle', at: now }
  judge(ctx, hunt)
  return null
}

module.exports = { step, counts, FLUSH_M, WAIT_MS, EVERY_MS, PIGMEN_MIN, JUDGE }
