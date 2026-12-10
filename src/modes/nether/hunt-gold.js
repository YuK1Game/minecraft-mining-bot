'use strict'

// Gold for the boots, from the nether gold ore the pearl hunt passes.
//
// A piglin attacks a player who wears no gold, and leaves one alone who wears a piece of it. Golden boots are four
// ingots, 36 nuggets; the home's chests held about 23 nuggets and no ingot (chest index, 2026-12-10), so since the
// boots broke the Bot has gone to the warped forest bare of gold (boots-waiver.js lets it go). Piglins then fought it
// on the forest floor (five killed 12:35-12:52 JST) and killed it in its own tunnel: four blows of 5.5 in 3.6 s at
// (1960, 114, 1586), 15:05:42 JST. The tunnel takes only ore in its own wall (tunnel-gold.js), and its cells were
// dug long ago, so no nugget came in on the hunt's trips.
//
// So while no golden boots are worn or carried and the gold at hand and in the chests is short of a pair
// (boots-waiver.js `goldAtHand`), nether gold ore within ORE_M of the feet is taken: touching the body it is mined
// from where the Bot stands, farther it is gone to by the route that digs and stacks (place-approach.js), which takes
// it when it opens the way. Not with a piglin within PIGLIN_M (taking gold in a piglin's sight angers it), nor at
// LOW_HEALTH. Each ore gets ORE_MS and is then left; the nuggets that fall are walked to for PICK_MS. The next
// supply trip makes the boots from the nuggets (dragon-supplies.js, gold-nuggets.js), as the waiver ends once the gold
// is there.
const { approach } = require('./place-approach')
const { cellIssue } = require('./tunnel-cells')
const { goldAtHand } = require('./boots-waiver')

const ORE = 'minecraft:nether_gold_ore'
const NUGGET = 'minecraft:gold_nugget'
const BOOTS = 'minecraft:golden_boots'
const ORE_M = 6
const TOUCH_M = 2.2 // the ore's centre from the feet cell's centre: beside the feet or the head, or over the head
const PIGLIN_M = 20
const LOW_HEALTH = 14
const ORE_MS = 90000
const PICK_MS = 8000
const STAY_MS = 8 * 60000 // gold work in one stay at most
const INGOTS = 4
const SKIPS = 200
const TRIP_GAP_MS = 10 * 60000

const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const key = p => `${p.x},${p.y},${p.z}`
const mid = p => ({ x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 })
const cellOf = p => ({ x: Math.floor(p.x), y: Math.floor(p.y + 0.05), z: Math.floor(p.z) })

// Armour not received yet (just through the gate: live 2026-12-11 00:57:52 JST the line 「金のブーツがなく…」 came with the
// boots on) counts as held: nothing is done for it.
function bootsHeld (ctx) {
  const armour = ctx.runtime?.armor?.()
  if (armour && armour.known !== true) return true
  const worn = armour?.worn ?? []
  const items = ctx.runtime?.inventory?.()?.items ?? []
  return worn.some(p => p?.name === BOOTS) || items.some(i => i?.name === BOOTS && i.count > 0)
}

function nuggets (ctx) {
  return (ctx.runtime?.inventory?.()?.items ?? []).reduce((s, i) => s + (i?.name === NUGGET ? i.count : 0), 0)
}

function actors (ctx) {
  try { return ctx.runtime.host().entities.snapshot({ kind: 'all' }).filter(a => a.alive && a.position && a.dimension === 'nether') } catch { return [] }
}

// The nearest ore within ORE_M of the cell `at` that is neither skipped nor beside lava.
function nearestOre (getBlock, at, skip) {
  let best = null
  for (let dx = -ORE_M; dx <= ORE_M; dx++) for (let dy = -ORE_M; dy <= ORE_M; dy++) for (let dz = -ORE_M; dz <= ORE_M; dz++) {
    const p = { x: at.x + dx, y: at.y + dy, z: at.z + dz }
    const d = Math.hypot(dx, dy - 0.5, dz)
    if (d > ORE_M || best && d >= best.d) continue
    if (getBlock(p.x, p.y, p.z)?.name !== ORE || skip.has(key(p))) continue
    if (cellIssue(getBlock, p)) continue
    best = { ...p, d }
  }
  return best
}

const carriedGold = ctx => {
  const items = ctx.runtime?.inventory?.()?.items ?? []
  const of = name => items.reduce((s, i) => s + (i?.name === 'minecraft:' + name ? i.count : 0), 0)
  return of('gold_ingot') + Math.floor(of('gold_nugget') / 9)
}
const CRAFT_TRIES = 6
const CRAFT_REST_MS = 10 * 60000

// With a pair's gold in the bag the boots are made and put on where the Bot stands, not on the next supply trip: live
// 2026-12-11 00:44 JST the bag held 3 ingots and 9 nuggets and a crafting table, and piglins shot at the hole.
// → a pending result while boots are made or put on, null otherwise.
async function boots (ctx, g, { pending, now, keepOut }) {
  const armour = ctx.runtime?.armor?.()
  if (armour && armour.known !== true) return null
  const worn = (armour?.worn ?? []).some(p => p?.name === BOOTS)
  if (worn) { delete g.craft; return null }
  if (now < (g.craftRest ?? 0)) return null
  const items = ctx.runtime?.inventory?.()?.items ?? []
  const rest = why => {
    g.craftRest = now + CRAFT_REST_MS; delete g.craft
    ctx.log?.(`プレイヤーモード: 金のブーツをここでは${why}ため、${CRAFT_REST_MS / 60000} 分はここでは作りません`)
    return null
  }
  const craft = g.craft ??= { tries: 0 }
  if (items.some(i => i?.name === BOOTS && i.count > 0)) {
    if (typeof ctx.operations?.armor?.equipBest !== 'function') return null
    if (++craft.tries > CRAFT_TRIES) return rest('着けられなかった')
    ctx.shared.dragonGoldBoots = true
    try { await ctx.operations.armor.equipBest() } catch {}
    return pending('金のブーツを着けます（ピグリンに襲われなくなります）')
  }
  if (carriedGold(ctx) < INGOTS || typeof ctx.supplies?.acquire !== 'function') return null
  if (!craft.said) { craft.said = true; ctx.log?.(`プレイヤーモード: 持っている金で金のブーツを作れるため、ここで作って着けます（金のインゴット ${carriedGold(ctx)} 個分）`) }
  if (++craft.tries > CRAFT_TRIES) return rest('作れなかった')
  if (keepOut) ctx.stationKeepOut = keepOut
  let got = null
  try { got = await ctx.supplies.acquire('golden_boots', 1) } catch { got = null } finally { if (keepOut) delete ctx.stationKeepOut }
  const after = ctx.runtime?.inventory?.()?.items ?? []
  if (after.some(i => i?.name === BOOTS && i.count > 0)) {
    craft.tries = 0
    try { await ctx.operations?.playerWorkstations?.recoverNearby?.({ tablesOnly: true }) } catch {}
    ctx.log?.('プレイヤーモード: 金のブーツを作りました')
  }
  return pending(`金のブーツを作っています（${String(got?.reason ?? '').slice(0, 60)}）`)
}

// → a pending result while gold is being taken, null when the hunt goes on.
// `hunt`: nether.pearlHunt (`gold` is this rule's record).
async function step (ctx, at, hunt, { pending, now = Date.now(), alive = () => true, build = null, keepOut = null } = {}) {
  if (!at) return null
  const made = await boots(ctx, hunt.gold ??= { skip: [], spent: 0 }, { pending, now, keepOut })
  if (made) return made
  if (bootsHeld(ctx)) return null
  if (goldAtHand(ctx) >= INGOTS) return null
  const g = hunt.gold ??= { skip: [], spent: 0 }
  // A new stay (or a new trip: nothing asked for TRIP_GAP_MS) begins its own minutes.
  if (g.stay !== hunt.arrived?.entered || now - (g.last ?? now) > TRIP_GAP_MS) { g.stay = hunt.arrived?.entered; g.spent = 0 }
  g.spent += Math.min(5000, Math.max(0, now - (g.last ?? now)))
  g.last = now
  // The nuggets of the ore just taken.
  if (g.pick && now - g.pick.at < PICK_MS) {
    const feet = ctx.getFeet()
    const drop = actors(ctx).filter(a => a.kind === 'item' && a.name === NUGGET && feet && far(a.position, feet) <= 5)
      .sort((a, b) => far(a.position, feet) - far(b.position, feet))[0]
    if (drop && far(drop.position, feet) > 0.8) {
      await ctx.hands.walk({ x: Math.floor(drop.position.x) + 0.5, y: Math.floor(drop.position.y + 0.05), z: Math.floor(drop.position.z) + 0.5 })
      return pending('掘った金鉱石の金塊を拾います')
    }
  }
  if (g.pick && now - g.pick.at >= PICK_MS) {
    const got = nuggets(ctx) - g.pick.had
    ctx.log?.(`プレイヤーモード: 金鉱石から金塊を ${got} 個拾いました（${g.pick.ore}・手持ち ${nuggets(ctx)} 個・収納と合わせて金のインゴット ${goldAtHand(ctx)}/${INGOTS} 個分）`)
    delete g.pick
  }
  if (g.spent > STAY_MS) return null
  const health = ctx.runtime.raw?.()?.health
  if (Number.isFinite(health) && health <= LOW_HEALTH) return null
  const feet = ctx.getFeet() ?? at
  if (actors(ctx).some(a => /^minecraft:piglin(?:_brute)?$/.test(a.entityType ?? '') && far(a.position, feet) <= PIGLIN_M)) return null
  const skip = new Set(g.skip)
  const ore = nearestOre(ctx.getBlock, at, skip)
  if (!ore) { delete g.ore; return null }
  const k = key(ore)
  if (g.ore?.key !== k) {
    g.ore = { key: k, since: now }
    ctx.log?.(`プレイヤーモード: 金のブーツがなくピグリンに襲われるため、近くの金鉱石を掘って金を集めます（${k}・${Math.round(ore.d)}m・金塊 手持ち ${nuggets(ctx)} 個）`)
  }
  const leave = () => { g.skip = [...g.skip, k].slice(-SKIPS); delete g.ore; return null }
  if (now - g.ore.since > ORE_MS) return leave()
  const had = nuggets(ctx)
  if (far(mid(ore), { x: at.x + 0.5, y: at.y + 0.5, z: at.z + 0.5 }) <= TOUCH_M) {
    if (!await ctx.hands.pick(ore) || !await ctx.hands.mine(ore)) return leave()
    g.skip = [...g.skip, k].slice(-SKIPS); delete g.ore
    g.pick = { at: now, had, ore: k }
    return pending(`金鉱石を掘りました（${k}）`)
  }
  const hop = await approach(ctx, at, ore, { name: '金鉱石', alive, now, build, upTo: 1.5 })
  if (hop === null) return leave()
  // The route that digs may have taken the ore itself on the way.
  if (ctx.getBlock(ore.x, ore.y, ore.z)?.name !== ORE) { g.skip = [...g.skip, k].slice(-SKIPS); delete g.ore; g.pick = { at: now, had, ore: k } }
  return pending(`金鉱石（${k}）へ掘る・積む道で近づきます`)
}

module.exports = { step, nearestOre, ORE_M, ORE_MS, PICK_MS, STAY_MS, PIGLIN_M }
