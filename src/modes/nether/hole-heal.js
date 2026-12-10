'use strict'

// Hurt by the pearl hunt's hole: the wait is taken at the hole's end with its mouth shut, not on a walk to the tunnel.
//
// Live 2026-12-10 00:12:28-00:12:51 JST (no armour, no gold worn) piglins shot and struck the Bot at its hole's
// mouth (1936, 67, 1842), 19.9 to 9.9 in six seconds; the heal then sent it to its own tunnel 11 m off
// (tunnel-refuge.js), the walk crossed the forest floor among the piglins and it died at (1950, 63, 1844) twelve
// seconds later. The hole two cells deep beside it was the nearer shelter: one way in, rock all round.
// So, with something to eat, a Bot within NEAR_M of a ready hole (pearl-post.js `n.pearlPost`) walks to its end, and
// with an enemy within FOE_M or a blow taken in the last HIT_MS lays two blocks in the mouth (its feet and head
// cells, which stand outside the hole: the hole's own cells stay open, pearl-post.js `stands`), eats and waits.
// The hunt opens the mouth again before it looks out (`unseal`, pearl-post.js).
const NEAR_M = 4
const FOE_M = 16
const HIT_MS = 10000
const REGEN = 18

const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const cellOf = p => ({ x: Math.floor(p.x), y: Math.floor(p.y + 0.05), z: Math.floor(p.z) })
const same = (a, b) => a && b && a.x === b.x && a.y === b.y && a.z === b.z
const text = p => `${p.x}, ${p.y}, ${p.z}`
const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const open = b => b?.known === true && AIR.test(b.name ?? '')

const sealCells = post => [post.mouth, { ...post.mouth, y: post.mouth.y + 1 }]

// → a recovering result while the hole is the place of the wait, null otherwise.
async function heal (ctx, nether, feet, { now = Date.now(), hostiles = [], hit = false, hunger = null } = {}) {
  const post = nether?.pearlPost
  if (!post?.ready || !feet || !ctx.hands || typeof ctx.getBlock !== 'function') return null
  const food = ctx.operations?.food, meal = food?.preview?.()
  if (!(meal?.ready === true || Number.isFinite(hunger) && hunger >= REGEN)) return null
  const at = cellOf(feet), end = post.cells.at(-1)
  if (far(at, end) > NEAR_M) return null
  if (nether.returning === 'supplies') nether.returning = null
  if (!same(at, end)) {
    require('./fight-yield').give(ctx.shared, 4000, now)
    let walked = false
    try { walked = Boolean(await ctx.hands.walk({ x: end.x + 0.5, y: end.y, z: end.z + 0.5 }, { sprint: true })) } catch { walked = false }
    if (!walked) { require('./fight-yield').back(ctx.shared); return null }
    return { phase: 'recovering', reason: '体力が少ないため、エンダーマンを待つ横穴の奥へ入ります。' }
  }
  const foe = (Array.isArray(hostiles) ? hostiles : []).some(a => a?.position && a.alive !== false && far(a.position, feet) <= FOE_M)
  if ((foe || hit) && sealCells(post).some(c => open(ctx.getBlock(c.x, c.y, c.z)))) {
    let laid = 0
    for (const c of sealCells(post)) {
      if (!open(ctx.getBlock(c.x, c.y, c.z))) continue
      let ok = false
      try { ok = !!await ctx.hands.place(c, { any: true }) } catch { ok = false }
      if (!ok) break
      laid++
    }
    if (laid) {
      post.sealed = true
      if (!post.sealSaid) { post.sealSaid = true; ctx.log?.(`プレイヤーモード: 体力が少ないため、エンダーマンを待つ横穴の奥（${text(end)}）に入り、入口をふさいで回復を待ちます`) }
    }
  }
  if (meal?.ready === true) await food.eat()
  return { phase: 'recovering', reason: '横穴の奥で入口をふさぎ、食事を取って体力の回復を待ちます。' }
}

// The mouth laid shut by `heal` is opened again before the hunt looks out: → a pending text while a block is taken,
// null when the mouth is open (or was never shut).
// While a shooter is near (`shot`, pearl-post.js) the mouth stays shut for up to WAIT_MS.
const WAIT_MS = 2 * 60000
async function unseal (ctx, post, { shot = false, now = Date.now() } = {}) {
  if (!post?.sealed) return null
  if (shot && now - (post.sealWait ??= now) < WAIT_MS) return '横穴の入口をふさいだまま、撃ってくる相手が離れるのを待ちます'
  delete post.sealWait
  for (const c of [...sealCells(post)].reverse()) {
    if (open(ctx.getBlock(c.x, c.y, c.z))) continue
    let ok = false
    try { ok = await ctx.hands.pick(c) && await ctx.hands.mine(c) } catch { ok = false }
    if (!ok) { delete post.sealed; delete post.sealSaid; return null }
    return '横穴の入口をふさいだブロックを掘って開けます'
  }
  delete post.sealed
  delete post.sealSaid
  return null
}

module.exports = { heal, unseal, sealCells, NEAR_M, FOE_M, WAIT_MS }
