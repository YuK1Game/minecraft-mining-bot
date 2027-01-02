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
// When the mouth takes no block, the hole's first cell (the one between the Bot at the end and the mouth), whose side
// walls are rock to lay against: live 2026-12-11 18:09-18:10:49 JST no block went into the mouth (bag: netherrack 44,
// cobblestone 28), arrows kept landing and the Bot died in its hole.
const innerCells = post => Array.isArray(post.cells) && post.cells.length >= 2 ? [post.cells[0], { ...post.cells[0], y: post.cells[0].y + 1 }] : []

function isShut (ctx, post) {
  const shut = cells => cells.length > 0 && cells.every(c => {
    const b = ctx.getBlock(c.x, c.y, c.z)
    return b?.known === true && !open(b) && b.boundingBox !== 'empty' && !/lava|fire/.test(b.name)
  })
  return shut(sealCells(post)) || shut(innerCells(post))
}

// The mouth's two cells, or the first cell's, laid. → how many blocks went in; any at all marks the hole `sealed`.
// No block goes into a cell a body stands in: the server sends no answer, the bag is unknown for the seconds after it,
// and nothing else is done (live 2027-01-02 10:45:55-10:46:05 JST, endermen and zombified piglins at the mouth).
function bodyIn (ctx, cells) {
  let actors = []
  try { actors = ctx.runtime.host().entities.snapshot({ kind: 'all' }) } catch { actors = [] }
  return actors.some(a => a?.kind === 'mob' && a.alive !== false && a.position && cells.some(c =>
    Math.abs(a.position.x - c.x - 0.5) < 0.8 && Math.abs(a.position.z - c.z - 0.5) < 0.8 && a.position.y < c.y + 1 && a.position.y > c.y - 2.9))
}

async function layShut (ctx, post) {
  let laid = 0
  const lay = async cells => {
    if (bodyIn(ctx, cells)) return false
    for (const c of cells) {
      if (!open(ctx.getBlock(c.x, c.y, c.z))) continue
      let ok = false, why = ''
      try { ok = !!await ctx.hands.place(c, { any: true }) } catch (error) { ok = false; why = String(error?.message ?? error).slice(0, 60) }
      if (!ok) {
        if (post.sealFailSaid !== text(c)) { post.sealFailSaid = text(c); ctx.log?.(`プレイヤーモード: 横穴の入口（${text(c)}）にブロックを置けませんでした（${why || ctx.hands.reason?.(c) || '理由不明'}）`) }
        return false
      }
      laid++
    }
    return true
  }
  if (!await lay(sealCells(post))) await lay(innerCells(post))
  if (laid) post.sealed = true
  return laid
}

// A ghast that sees the mouth: shut before it fires (the caller saw it, pearl-post.js). Live 2027-01-02 06:48:43-06:49:21
// JST one came within 15 m of the open hole at (-427, 46, -4); its fireball broke the rock, the cover walk took the Bot
// out among fifteen zombified piglins, and it died with three pearls. → a pending text, or null when no block went in.
async function shutFromGhast (ctx, post, at) {
  if (!post?.ready || post.sealed || !same(at, post.cells.at(-1)) || typeof ctx.hands?.place !== 'function') return null
  require('./fight-yield').give(ctx.shared, 2000)
  if (!await layShut(ctx, post)) { require('./fight-yield').back(ctx.shared); return null }
  ctx.log?.(`プレイヤーモード: ガストから見えるため、横穴の奥（${text(at)}）で入口をふさぎ${isShut(ctx, post) ? 'ました' : '始めました'}`)
  return '横穴の入口をふさぎ、ガストが離れるのを待ちます'
}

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
  const covered = () => isShut(ctx, post)
  if ((foe || hit) && !covered()) {
    if (await layShut(ctx, post)) {
      if (covered() && !post.sealSaid) { post.sealSaid = true; ctx.log?.(`プレイヤーモード: 体力が少ないため、エンダーマンを待つ横穴の奥（${text(end)}）に入り、入口をふさいで回復を待ちます`) }
    }
  }
  if (meal?.ready === true) await food.eat()
  return { phase: 'recovering', reason: covered() ? '入口をふさいだ横穴の奥で体力の回復を待ちます。' : '横穴の奥で入口を警戒しながら体力の回復を待ちます。' }
}

// The mouth laid shut by `heal` is opened again before the hunt looks out: → a pending text while a block is taken,
// null when the mouth is open (or was never shut).
// While a shooter is near (`shot`, pearl-post.js) the mouth stays shut for up to WAIT_MS.
const WAIT_MS = 2 * 60000
async function unseal (ctx, post, { shot = false, now = Date.now() } = {}) {
  if (!post?.sealed) return null
  // Once the opening has begun it is finished: a hole with only its head cell open is no shelter.
  if (shot && !post.opening && now - (post.sealWait ??= now) < WAIT_MS) return '横穴の入口をふさいだまま、撃ってくる相手が離れるのを待ちます'
  delete post.sealWait
  // Head before feet, the hole's own cell before the mouth.
  for (const c of [...[...innerCells(post)].reverse(), ...[...sealCells(post)].reverse()]) {
    if (open(ctx.getBlock(c.x, c.y, c.z))) continue
    let ok = false
    try { ok = await ctx.hands.pick(c) && await ctx.hands.mine(c) } catch { ok = false }
    if (!ok) { delete post.sealed; delete post.sealSaid; delete post.opening; return null }
    post.opening = true
    return '横穴の入口をふさいだブロックを掘って開けます'
  }
  delete post.sealed
  delete post.sealSaid
  delete post.opening
  return null
}

module.exports = { heal, unseal, shutFromGhast, sealCells, innerCells, NEAR_M, FOE_M, WAIT_MS }
