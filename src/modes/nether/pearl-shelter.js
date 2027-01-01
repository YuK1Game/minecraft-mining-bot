'use strict'

// A two-high recess on a forest floor where there is no cliff to dig into.
// Build from the inside, with the approach through the mouth left open.
const { keepInventoryRule } = require('../keep-inventory')
const { walkableCells } = require('../player-drops')
const { cell, center, distance, live } = require('../dragon-nether-portal')
const { isAir, cellIssue, key } = require('./tunnel-cells')
const { clearLine } = require('../house/house-steps')
const { full, read, available, heldBlocks, put } = require('./shelter-blocks')

const required = ctx => ctx.shared?.expeditionStarterOnly === true && !keepInventoryRule(ctx)
const clear = (get, p) => full(read(get, p, -1)) && isAir(read(get, p)) && isAir(read(get, p, 1))
const step = (p, dx, dz) => ({ x: p.x + dx, y: p.y, z: p.z + dz })
const higher = (p, h) => ({ ...p, y: p.y + h })

function walls ({ mouth, cells: [front, end] }) {
  const dx = front.x - mouth.x, dz = front.z - mouth.z
  const sides = [step(end, dx, dz)]
  for (const p of [end, front]) sides.push(step(p, dz, dx), step(p, -dz, -dx))
  return [...sides, ...sides.map(p => higher(p, 1)), higher(end, 2), higher(front, 2)]
}

// The floor outside the walls where an enderman stands as near to the end cell as in the mouth, or nearer. It comes to
// the nearest place it can stand, and through a wall no sword reaches it: live 2027-01-01 21:22:38-21:30:25 JST the
// angry ones stood at the two corners behind the end cell (1.4 off, the mouth is 2), in the sword's reach and hidden
// 155 times in half an hour, with one kill. The corners are filled two high; behind the back and the side walls one
// block is enough (on top of it is farther than the mouth).
function corners ({ mouth, cells: [front, end] }) {
  const dx = front.x - mouth.x, dz = front.z - mouth.z
  const back = step(end, dx, dz)
  const near = [step(back, dz, dx), step(back, -dz, -dx)]
  return [step(back, dx, dz), step(end, 2 * dz, 2 * dx), step(end, -2 * dz, -2 * dx), ...near, ...near.map(p => higher(p, 1))]
}

function enclosed (get, post) {
  return post.cells.length === 2 && post.cells.every(c => clear(get, c)) && walls(post).every(p => full(read(get, p)))
}

// Project the ray through the one-block opening after the side walls and
// ceiling are in place. A clear line before construction is not enough.
// Start the terrain check at the mouth, so it also works on an uncut wall.
function view (get, mouth, front, mobs) {
  const dx = mouth.x - front.x, dz = mouth.z - front.z
  const eye = { ...center(front), y: front.y + 1.62 }
  let deep = 0, seen = 0
  for (const m of mobs) {
    const p = m.position
    if (!p || m.positionKnown === false || Math.abs(p.y - front.y) >= 3 || distance(p, eye) >= 32) continue
    const along = (p.x - eye.x) * dx + (p.z - eye.z) * dz
    const across = (p.x - eye.x) * dz - (p.z - eye.z) * dx
    if (along <= 2 || Math.abs(across) >= along) continue
    const head = { ...p, y: p.y + 2.55 }
    const through = back => {
      const fraction = (0.501 + back) / (along + back), side = across * fraction
      const y = eye.y + (head.y - eye.y) * fraction
      if (Math.abs(side) >= 0.49 || y >= front.y + 1.99 || y <= front.y) return false
      return clearLine(get, { x: eye.x + dx * 0.501 + side * dz, y, z: eye.z + dz * 0.501 - side * dx }, head, cell(head))
    }
    if (through(1)) { deep++; seen++ } else if (through(0)) seen++
    if (deep >= 2) break
  }
  // Prefer a continuous approach to a mouth on the lip of a drop.
  const runway = [1, 2].every(d => {
    const p = step(mouth, d * dx, d * dz)
    return clear(get, p) && isAir(read(get, p, 2)) && !cellIssue(get, p)
  })
  return { seen, cost: (seen ? 0 : 5) + (deep ? 0 : 3) + (seen >= 2 ? 0 : 1) + (runway ? 0 : 3) }
}

function plan (ctx, n, mobs, skip, openRays) {
  const feet = ctx.getFeet(), get = ctx.getBlock, blocks = available(ctx)
  if (!blocks || !ctx.operations?.interactions?.placeAgainst || !mobs.length) return null
  const dug = new Set(n.fortressTunnel?.dug ?? [])
  const area = [...walkableCells({ ...feet, y: feet.y + 1.62 }, get).values()]
    .filter(p => distance(center(p), feet) <= 9 && Math.abs(p.y - feet.y) <= 2)
    .sort((a, b) => distance(center(a), feet) - distance(center(b), feet))
  let best = null, cost = Infinity
  for (const end of area) {
    const d = distance(center(end), feet)
    if (d > cost) break
    if (!clear(get, end)) continue
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const front = step(end, dx, dz), mouth = step(front, dx, dz)
      const id = [key(mouth), -dx, -dz].join()
      if (skip.includes(id) || !clear(get, front) || !clear(get, mouth) || !isAir(read(get, mouth, 2)) ||
          cellIssue(get, mouth) || ![front, end].every(p => !cellIssue(get, p) && !cellIssue(get, higher(p, 1)))) continue
      const sight = view(get, mouth, front, mobs)
      if (!sight.seen || d + sight.cost >= cost || openRays(get, mouth) < 2) continue
      const post = { mouth, cells: [front, end], key: id, build: true, ready: false }
      const parts = walls(post)
      // The first roof block needs an adjacent face. Where both roof
      // cells are empty, extend a side wall by one from a one-step perch.
      if (parts.slice(-2).every(p => isAir(read(get, p)))) {
        const tops = parts.slice(0, 5).map(p => higher(p, 2))
        const anchor = tops.find(p => full(read(get, p))) ?? tops[1]
        if (!full(read(get, anchor)) && (!isAir(read(get, parts[0], 1)) || !isAir(read(get, parts[0], 2)))) continue
        post.anchor = anchor
        parts.push(anchor)
      }
      const todo = parts.filter(p => !full(read(get, p)))
      if (todo.length > blocks || todo.some(p => !isAir(read(get, p)) || read(get, p).protected || read(get, p).protectionSource || dug.has(key(p)) || cellIssue(get, p) ||
        (p.y === mouth.y && !full(read(get, p, -1))) || mobs.some(m => distance(m.position, center(p)) < 1))) continue
      const score = d + todo.length / 12 + sight.cost
      if (score < cost) {
        best = post; cost = score
        // Left out where nothing can stand, where no block may go, or when the blocks are for the walls alone.
        post.pads = corners(post).filter((p, i) => {
          const foot = i < 5 ? p : higher(p, -1)
          return clear(get, foot) && !read(get, p).protected && !read(get, p).protectionSource && !dug.has(key(p)) &&
            !cellIssue(get, p) && !mobs.some(m => distance(m.position, center(p)) < 1)
        })
        if (todo.length + post.pads.length > blocks) post.pads = []
      }
    }
  }
  return best
}

function nextPart (get, post) {
  const parts = walls(post), [back, left, right, sideA, sideB] = parts
  const [front, end] = post.cells
  const order = []
  if (post.anchor && !full(read(get, post.anchor))) {
    order.push([back, end], [left, end], [higher(left, 1), end], [post.anchor, higher(back, 1)])
  }
  for (const p of [back, left, right, sideA, sideB]) {
    const stand = p === sideA || p === sideB ? front : end
    order.push([p, stand], [higher(p, 1), stand])
  }
  // Before the walls hide them.
  order.unshift(...(post.pads ?? []).map(p => [p, end]))
  const roofs = [higher(end, 2), higher(front, 2)]
  if (post.anchor && distance(post.anchor, front) < distance(post.anchor, end)) roofs.reverse()
  // Stand under the target. The neighbour's vertical face is visible here.
  for (const p of roofs) order.push([p, higher(p, -2)])
  return order.find(([p]) => !full(read(get, p)))
}

async function build (ctx, n, post, at, { walk, failed, pending }) {
  const get = ctx.getBlock
  // A block packet can precede the matching inventory packet. Do not
  // credit it as a pre-existing wall or send another placement over it.
  if (post.awaiting) {
    const { p, name, before } = post.awaiting, bag = ctx.runtime.inventory?.()
    if (!bag?.known || bag.uncertain || ctx.shared.inventoryUncertain) return pending('設置したブロックと建材の残りを確認しています')
    const count = heldBlocks(bag.items, name)
    if (read(get, p)?.name !== name || count !== before - 1) return failed('壁と天井の設置結果を確認します')
    delete post.awaiting
    post.tries = 0
  }
  if (!post.cells.every(c => clear(get, c)) || !clear(get, post.mouth)) return failed('足場か入口が変わりました')
  const next = nextPart(get, post)
  if (!next) return enclosed(get, post) ? null : failed('囲いを確認できません')
  const [p, stand] = next
  const pad = post.pads?.some(q => key(q) === key(p))
  // A corner that takes no block is left as it is: the shelter stands without it.
  const leave = () => { post.pads = post.pads.filter(q => key(q) !== key(p)); return pending('囲いの外の角を 1 か所残して、壁を作ります') }
  if (!clear(get, stand)) return failed('壁を作る足場を確認します')
  if (key(at) !== key(stand)) return await walk(stand) ? pending('森の床で、待ち伏せ用の屋根を作る場所へ移ります') : failed('足場まで歩けません')
  if (pad && (!isAir(read(get, p)) || cellIssue(get, p))) return leave()
  if (!available(ctx) || !isAir(read(get, p)) || read(get, p).protected || read(get, p).protectionSource ||
      cellIssue(get, p) || n.fortressTunnel?.dug?.includes(key(p))) return failed('壁を置く場所と資材を確認します')
  const active = () => live(ctx) && !ctx.cancelled?.() && ctx.runtime.raw()?.dimension === 'nether' &&
    ctx.getFeet() && key(cell(ctx.getFeet())) === key(stand) && ctx.runtime.inventory()?.known && !ctx.runtime.inventory().uncertain
  if (!active()) return pending('現在地を確認しています')
  let laid = false
  try { laid = await put(ctx, post, p, active) } catch (error) { if (ctx.signal?.aborted) throw error }
  if (!laid && pad && !post.awaiting && active()) return leave()
  if (!laid) return failed('壁と天井の設置結果を確認します')
  const parts = [...(post.pads ?? []), ...walls(post), ...(post.anchor ? [post.anchor] : [])]
  post.tries = 0
  return pending(`森の床に高さ2の退避場所を作ります（壁と天井 ${parts.filter(q => full(read(get, q))).length}/${parts.length}）`)
}

// Matching heights do not prove a walkable route over a lava gap.
// Keep the last anger window, but do not renew it at an unchanged spot.
function stalledDraw (ctx, state, order, hunt, post) {
  const f = state.focus
  if (!f || f.tries < 3 || !f.position || f.wear !== (hunt.worn ?? 0)) return
  const same = order.find(m => m.runtimeId === f.id)
  if (!same || distance(same.position, f.position) >= 2) return
  state.missedDraws = [...(state.missedDraws ?? []).filter(m => m.id !== f.id), { id: f.id, position: f.position, post: post.key }].slice(-16)
  f.tries = 0
  ctx.log?.('プレイヤーモード: 同じ場所で3回誘っても近づいてこないため、この個体が移動するまで別の相手を探します。')
}

// Hold the chase lock in both cells. Peek from the first roofed cell and
// step straight back after a look. No second target during its anger window.
async function watch (ctx, post, state, at, { now, hunt, order, comes, sees, headOf, looked, walk, goIn, pending, shot, failed }) {
  const [front, end] = post.cells
  const inside = key(at) === key(end)
  if (state.focus?.until <= now) delete state.focus
  if (!post.sealed && !enclosed(ctx.getBlock, post)) return failed('待ち伏せ場所の壁を確認し直します')
  if (!post.cells.some(p => key(p) === key(at)) || ctx.runtime.raw()?.health < 16 || now - (state.lookedAt ?? -Infinity) < 6000) {
    return goIn('横穴の奥で、誘ったエンダーマンを迎え撃ちます')
  }
  // One built before its corners were filled is built anew when the blocks carried cover it (thirteen and seven),
  // and not with a ghast or a herd about: none is built then (pearl-post.js).
  const level = require('./hunt-level'), feet = ctx.getFeet?.()
  if (post.build && !post.pads && !state.focus && !shot && available(ctx) >= 20 && !level.ghastNear(ctx, feet) && !level.herdNear(ctx, feet)) {
    const n = ctx.memory?.nether
    if (n?.pearlHoles) n.pearlHoles = n.pearlHoles.filter(h => h.key !== post.key)
    return failed('囲いの外の角にエンダーマンが立つため、角をふさいだ囲いを作り直します', true)
  }
  stalledDraw(ctx, state, order, hunt, post)
  if (state.view !== post.key) { state.view = post.key; delete state.blindSince }
  const missed = state.missedDraws ?? []
  state.missedDraws = missed.filter(t => !order.some(m => m.runtimeId === t.id && distance(t.position, m.position) >= 2))
  const candidates = order.filter(m => (!state.focus || state.focus.id === m.runtimeId) && comes(m) &&
    !state.missedDraws.some(t => t.id === m.runtimeId))
  const deep = candidates.find(m => sees(end, m))
  const close = order.some(m => m.runtimeId === state.focus?.id && distance(m.position, center(end)) < 5)
  const peek = !shot && !close && now - (hunt.contactAt ?? -Infinity) >= 6000 && candidates.find(m => sees(front, m))
  const target = deep || peek
  if (!target) {
    if (!state.focus && !shot && order.length) {
      state.blindSince ??= now
      const stranded = order.some(m => state.missedDraws.some(t => t.id === m.runtimeId && t.post === post.key))
      if ((stranded || now - state.blindSince >= 60000) && now - (hunt.contactAt ?? -Infinity) > 60000) {
        delete state.blindSince
        return failed('屋根の下から見通せる別の場所を探します', true)
      }
    }
    return goIn('横穴の奥で、エンダーマンが見通せるところに来るのを待ちます')
  }
  delete state.blindSince
  if (deep && !inside) return goIn('横穴の奥から誘います')
  if (!deep && inside) return await walk(front) ? pending('屋根の下からエンダーマンを1体だけ誘います') : failed('屋根の下を移動できません')
  if (await looked(headOf(target))) {
    const f = state.focus, wear = hunt.worn ?? 0
    const again = f?.position && f.id === target.runtimeId && f.wear === wear && distance(f.position, target.position) < 2
    state.focus = { id: target.runtimeId, until: now + 25000, wear, tries: again ? f.tries + 1 : 1,
      position: again ? f.position : { ...target.position } }
    state.drawnAt[target.runtimeId] = state.lookedAt = now
    hunt.looks = (hunt.looks ?? 0) + 1
    hunt.draws = (hunt.draws ?? 0) + 1
    if (!inside && live(ctx) && !ctx.cancelled?.()) return goIn('誘ったエンダーマンを横穴で迎え撃ちます')
  }
  return pending('横穴の奥で、誘った1体を迎え撃ちます')
}

module.exports = { required, enclosed, walls, corners, view, plan, build, watch }
