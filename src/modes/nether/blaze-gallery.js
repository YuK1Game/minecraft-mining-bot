'use strict'

const { key, isAir } = require('./tunnel-cells')
const { candidates, plan, validPost, nextCut, aperture, brokenWindow } = require('./blaze-gallery-plan')
const { cell, center, distance, pending, live } = require('../dragon-nether-portal')
const { swings } = require('./hunt-sword')

const atCell = (ctx, p) => ctx.getFeet?.() && key(cell(ctx.getFeet())) === key(p) && Math.abs(ctx.getFeet().y - p.y) < 0.16
const open = (ctx, p) => isAir(ctx.getBlock(p.x, p.y, p.z))
const working = ctx => live(ctx) && !ctx.cancelled?.() && !ctx.shared?.inventoryUncertain &&
  ctx.runtime.raw().dimension === 'nether' && ctx.runtime.raw().health > 16
const tag = post => key(post.stand) + '/' + key(post.slot)
const HERE = 'ブレイズのスポナーの下に、屋根と退路を残して通路を掘っています。'
const READY = 'スポナーの下の通路で、剣が届くところに来たブレイズを迎撃します。'

function abandon (s) {
  s.skipped.push(tag(s.post))
  s.post = s.path = s.watch = null
  s.failures = 0
}

function missed (ctx, s, why) {
  if (working(ctx) && ++s.failures >= 3) {
    ctx.log?.('プレイヤーモード: スポナーの下の通路を選び直します（' + why + '）')
    abandon(s)
  }
  return pending(why)
}

async function cut (ctx, n, at, p, dug, safe) {
  const ok = () => working(ctx) && atCell(ctx, at) && safe()
  if (!ok() || !await ctx.hands.pick(p) || !ok() || (ctx.hands.canMine && !ctx.hands.canMine(p))) return false
  if (!await ctx.hands.mine(p) || !working(ctx) || !open(ctx, p)) return false
  dug.add(key(p))
  n.fortressTunnel.dug = [...dug].slice(-6000)
  return true
}

// Only a real change in sword wear or rod inventory extends the wait.
// A mob visible behind the wall, a strike request or an item entity do not.
async function watch (ctx, s, enemies, rods, now) {
  const wear = swings(ctx.runtime.inventory()?.items)
  const last = s.watch
  if (!last || wear < last.wear || rods > last.rods) s.watch = { since: now, wear, rods }
  if (now - s.watch.since >= 45000) {
    abandon(s)
    return pending('剣が届く位置に来ないため、壁を残せる別の迎撃位置を調べます。')
  }
  const state = ctx.shared.netherBlazePost ??= { skip: [], tries: {}, rods: {} }
  state.inside = { at: now }
  const close = enemies.filter(a => a.entityType === 'minecraft:blaze' && a.positionKnown === true &&
    a.alive !== false && a.position && distance(ctx.where(), a.position) <= 3)
    .sort((a, b) => distance(ctx.where(), a.position) - distance(ctx.where(), b.position))
  if (close.length && working(ctx) && ctx.runtime.expeditionStrike) {
    try { await ctx.runtime.expeditionStrike(close[0], 'melee', { signal: ctx.signal }) } catch (e) {
      if (ctx.signal?.aborted) throw e
    }
  }
  return pending(READY)
}

async function step (ctx, n, at, { enemies, rods, recordStep, drops = [], cover }) {
  const spawner = n.blazeSpawner
  if (!ctx.shared?.expeditionStarterOnly || !spawner || !n.roundTrip || !n.fortress || !n.fortressTunnel?.dug?.length ||
      !ctx.hands?.pick || !ctx.hands.mine || !ctx.hands.walk || !working(ctx) ||
      distance(at, spawner) > 26 || Math.abs(at.y - spawner.y) > 10 || !atCell(ctx, at)) return null
  const get = ctx.getBlock, block = get(spawner.x, spawner.y, spawner.z)
  if (!block?.known || block.name !== 'minecraft:mob_spawner') return null
  const dug = new Set(n.fortressTunnel.dug)
  if (!dug.has(key(at)) || !open(ctx, at)) return null
  const now = (ctx.now ?? Date.now)()
  const id = [key(spawner), ctx.memory.lastLife?.connectionId, ctx.memory.lastLife?.deathId].join('/')
  if (ctx.shared.blazeGallery?.id !== id) ctx.shared.blazeGallery = { id, skipped: [], failures: 0, tries: 0 }
  const s = ctx.shared.blazeGallery
  if (drops.length && n.blazeGallery) {
    const found = await require('./blaze-gallery-drops').gather(ctx, n, s, at, dug, drops, cover, recordStep, enemies)
    if (found) return found
  }
  if (ctx.hands.placeStep && n.blazeGallery && distance(at, spawner) <= 7 && !ctx.cancelled?.()) {
    const cap = brokenWindow(get, spawner, dug)
    if (cap && at.y < cap.y && (cap.x !== at.x || cap.z !== at.z) &&
        distance(ctx.where(), center(cap)) < 3.7 && (!cover || cover.allow(at))) {
      const tried = s.seal ??= {}, id = key(cap) + '/' + key(at)
      if (!tried[id] && !enemies.some(a => a.position && distance(a.position, center(cap)) < 1.4)) {
        tried[id] = true
        const reason = '前の小窓と階段がつながったため、通路側から天井を塞ぎます。'
        ctx.activity?.(reason)
        if (await ctx.hands.placeStep(cap) && working(ctx) && !open(ctx, cap) &&
            get(cap.x, cap.y, cap.z)?.known === true && get(cap.x, cap.y, cap.z).boundingBox === 'block') {
          n.fortressTunnel.dug = n.fortressTunnel.dug.filter(k => k !== key(cap))
          ctx.log?.('プレイヤーモード: 以前開けた小窓の天井を塞ぎ、ブロックの設置と消費を確認しました。')
          return pending(reason)
        }
        if (!working(ctx) || !atCell(ctx, at)) return pending('要塞の小窓と現在地を再確認します。')
      }
    }
  }
  if (s.skipped.length >= 3) return null
  if (s.path && s.from !== key(at)) s.path = null
  if (!s.path) {
    if (s.searchAt !== key(at)) { s.searchAt = key(at); s.tries = 0 }
    const choices = [s.post, n.blazeGallery, ...candidates(get, at, spawner, dug)]
      .filter(p => p && !s.skipped.includes(tag(p)) && validPost(get, p, spawner, dug))
    const unique = choices.filter((p, i) => choices.findIndex(q => key(q.stand) === key(p.stand)) === i)
    const post = unique[s.tries]
    if (!post || s.tries >= 5) return null
    const path = plan(get, at, spawner, dug, post)
    if (!path) {
      s.tries++
      return pending('スポナーの下へ、外に出ずに通れる経路を調べています。')
    }
    Object.assign(s, { post, path, from: key(at), tries: 0 })
    ctx.log?.('プレイヤーモード: スポナーの下の迎撃位置（' + key(post.stand) + '）へ、壁を残せる' + path.length + '歩の経路を確認しました。')
  }
  const { post } = s
  const valid = () => validPost(get, post, spawner, dug)
  if (!valid()) { abandon(s); return pending('要塞の床と壁を確認し直します。') }
  const to = s.path[0]
  if (to) {
    ctx.activity?.(HERE)
    // The top two cuts of a descending step aren't a pre-existing path
    // above its lowest cut. Still protect every floor from before the step.
    const previous = new Set(dug)
    const needed = () => nextCut(get, at, to, post, spawner, dug, previous)
    const blocks = needed()
    if (!blocks) { s.path = null; return missed(ctx, s, '通路の床と壁が変わったため、経路を確認し直します。') }
    for (const p of blocks) {
      if (!await cut(ctx, n, at, p, dug, () => needed()?.some(q => key(q) === key(p)))) {
        return missed(ctx, s, '通路の採掘結果を確認します。' + (ctx.hands.reason?.(p) ?? ''))
      }
    }
    if (!working(ctx) || !atCell(ctx, at) || needed()?.length !== 0) return pending(HERE)
    if (!await ctx.hands.walk(center(to)) || !working(ctx) || !atCell(ctx, to)) {
      return missed(ctx, s, '通路の次の足場への移動を確認します。')
    }
    recordStep(n, to)
    s.from = key(to)
    s.failures = 0
    s.path.shift()
    return pending(HERE)
  }
  if (!atCell(ctx, post.stand) || !open(ctx, post.stand) || !open(ctx, { ...post.stand, y: post.stand.y + 1 })) {
    s.path = null
    return pending(HERE)
  }
  for (const p of aperture(post, spawner)) {
    if (open(ctx, p)) continue
    if (!await cut(ctx, n, at, p, dug, valid)) return missed(ctx, s, '迎撃位置の小窓を確認します。')
    s.failures = 0
    return pending('屋根と足元の壁を残し、ブレイズを迎撃する小窓を開けています。')
  }
  if (valid() && working(ctx)) {
    n.blazeGallery = post
    return watch(ctx, s, enemies, rods, now)
  }
  return pending(HERE)
}

module.exports = { step }
