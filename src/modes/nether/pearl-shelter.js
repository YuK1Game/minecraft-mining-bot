'use strict'

// A two-high recess on a forest floor where there is no cliff to dig into.
// Build from the inside, with the approach through the mouth left open.
const { keepInventoryRule } = require('../keep-inventory')
const { walkableCells } = require('../player-drops')
const { cell, center, distance, live } = require('../dragon-nether-portal')
const { isAir, floorOk, cellIssue, key } = require('./tunnel-cells')
const { clearLine, clicks } = require('../house/house-steps')

const required = ctx => ctx.shared?.expeditionStarterOnly === true && !keepInventoryRule(ctx)
const material = /^minecraft:(?:netherrack|dirt|cobbled_deepslate)$/
const cobble = 'minecraft:cobblestone'
const { COBBLE_KEEP } = require('./tunnel-picks')
const read = (get, p, up = 0) => get(p.x, p.y + up, p.z)
const full = b => floorOk(b) && !/fence|wall|stairs|slab|chest|door|sand$|gravel/.test(b.name)
const clear = (get, p) => full(read(get, p, -1)) && isAir(read(get, p)) && isAir(read(get, p, 1))
const step = (p, dx, dz) => ({ x: p.x + dx, y: p.y, z: p.z + dz })
const higher = (p, h) => ({ ...p, y: p.y + h })

function walls ({ mouth, cells: [front, end] }) {
  const dx = front.x - mouth.x, dz = front.z - mouth.z
  const sides = [step(end, dx, dz)]
  for (const p of [end, front]) sides.push(step(p, dz, dx), step(p, -dz, -dx))
  return [...sides, ...sides.map(p => higher(p, 1)), higher(end, 2), higher(front, 2)]
}

function enclosed (get, post) {
  return post.cells.length === 2 && post.cells.every(c => clear(get, c)) && walls(post).every(p => full(read(get, p)))
}

function available (ctx) {
  const bag = ctx.runtime.inventory?.()
  if (!bag?.known || bag.uncertain || ctx.shared.inventoryUncertain) return 0
  // The first trip digs a tunnel. A return trip need not dig any rock.
  const extra = Math.max(0, heldBlocks(bag.items, cobble) - COBBLE_KEEP)
  return bag.items.reduce((sum, i) => sum + (material.test(i?.name) && i.count > 0 ? i.count : 0), extra)
}
const heldBlocks = (items, name) => items.reduce((sum, i) => sum + (i?.name === name && i.count > 0 ? i.count : 0), 0)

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
      const eyes = { ...center(front), y: front.y + 1.62 }
      // No booth on a treetop nine blocks above the mob, or facing away from it.
      const sight = mobs.find(m => {
        const p = m.position, head = { ...p, y: p.y + 2.55 }
        return Math.abs(p.y - end.y) < 3 && distance(p, eyes) < 32 &&
          (p.x - eyes.x) * dx + (p.z - eyes.z) * dz > 2 &&
          Math.abs((p.x - eyes.x) * dz - (p.z - eyes.z) * dx) < (p.x - eyes.x) * dx + (p.z - eyes.z) * dz &&
          clearLine(get, eyes, head, cell(head))
      })
      if (!sight || openRays(get, mouth) < 2) continue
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
      const score = d + todo.length / 12
      if (score < cost) { best = post; cost = score }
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
  const roofs = [higher(end, 2), higher(front, 2)]
  if (post.anchor && distance(post.anchor, front) < distance(post.anchor, end)) roofs.reverse()
  // Stand under the target. The neighbour's vertical face is visible here.
  for (const p of roofs) order.push([p, higher(p, -2)])
  return order.find(([p]) => !full(read(get, p)))
}

async function put (ctx, post, p, active) {
  const { interactions, inventory } = ctx.operations
  const stock = () => {
    const items = ctx.runtime.inventory().items
    const rock = items.filter(i => i?.count > 0 && material.test(i.name))
    if (rock.length || heldBlocks(items, cobble) <= COBBLE_KEEP) return rock
    return items.filter(i => i?.name === cobble && i.count > 0)
  }
  let item = stock().find(i => i.slot < 9)
  if (!item && stock().length && active()) {
    await inventory.equip(stock()[0].slot)
    item = stock().find(i => i.slot < 9)
  }
  if (!item || !active()) return false
  const count = () => heldBlocks(ctx.runtime.inventory().items, item.name)
  for (const c of clicks(ctx.getBlock, { position: p })) {
    if (!full(read(ctx.getBlock, c.clicked))) continue
    const eye = ctx.getFeet()
    const front = (eye.x - c.clicked.x - 0.5) * (p.x - c.clicked.x) +
      (eye.y + 1.62 - c.clicked.y - 0.5) * (p.y - c.clicked.y) + (eye.z - c.clicked.z - 0.5) * (p.z - c.clicked.z)
    if (front <= 0.5) continue
    const options = { ...c, position: p, slot: item.slot }
    if (!interactions.previewPlaceAgainst(options)?.ready || !active()) continue
    const before = count()
    post.awaiting = { p, name: item.name, before }
    const result = await interactions.placeAgainst(options)
    if (!active() || result?.confirmedBy !== 'server_block_and_inventory' ||
        read(ctx.getBlock, p)?.name !== item.name || count() !== before - 1) return false
    delete post.awaiting
    return true
  }
  return false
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
  if (!clear(get, stand)) return failed('壁を作る足場を確認します')
  if (key(at) !== key(stand)) return await walk(stand) ? pending('森の床で、待ち伏せ用の屋根を作る場所へ移ります') : failed('足場まで歩けません')
  if (!available(ctx) || !isAir(read(get, p)) || read(get, p).protected || read(get, p).protectionSource ||
      cellIssue(get, p) || n.fortressTunnel?.dug?.includes(key(p))) return failed('壁を置く場所と資材を確認します')
  const active = () => live(ctx) && !ctx.cancelled?.() && ctx.runtime.raw()?.dimension === 'nether' &&
    ctx.getFeet() && key(cell(ctx.getFeet())) === key(stand) && ctx.runtime.inventory()?.known && !ctx.runtime.inventory().uncertain
  if (!active()) return pending('現在地を確認しています')
  let laid = false
  try { laid = await put(ctx, post, p, active) } catch (error) { if (ctx.signal?.aborted) throw error }
  if (!laid) return failed('壁と天井の設置結果を確認します')
  const parts = [...walls(post), ...(post.anchor ? [post.anchor] : [])]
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
  stalledDraw(ctx, state, order, hunt, post)
  if (state.view !== post.key) { state.view = post.key; delete state.blindSince }
  const missed = state.missedDraws ?? []
  state.missedDraws = missed.filter(t => !order.some(m => m.runtimeId === t.id && distance(t.position, m.position) >= 2))
  const candidates = order.filter(m => (!state.focus || state.focus.id === m.runtimeId) && comes(m) &&
    !state.missedDraws.some(t => t.id === m.runtimeId))
  const deep = candidates.find(m => sees(end, m))
  const peek = !shot && candidates.find(m => sees(front, m))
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

module.exports = { required, enclosed, walls, plan, build, watch }
