'use strict'

// The blazes' spawner is looked for in what the Bot has received, and is where the hunt waits for them.
//
// On a fortress's bridges a blaze is met by chance, and mostly out of reach: from 00:38 to 00:56 JST on 2026-12-10
// the Bot stood on the fortress at (1977, 78, 2106) with a blaze 7 m below it and one 26 m off, struck none and died
// in their fire 66 m west of it. By their spawner they come to the Bot: up to four every ten to forty seconds, within
// four blocks of it, while a player stands within sixteen.
// A spawner in the nether is the blazes' when nether bricks lie round it (a bastion's, for magma cubes, stands on
// blackstone). The server sends three sub-chunks each way round the Bot, so the look reads one sub-chunk a call, the
// nearest first, and keeps which ones it has read for this session.
const SPAWNER = 'minecraft:mob_spawner'
const AROUND = [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [1, 0, 1], [-1, 0, -1], [1, 0, -1], [-1, 0, 1]]
const WAIT_AT_M = 5 // a blaze that spawns within four blocks of the spawner is at the sword
const WAIT_MS = 4 * 60000 // by the spawner with no blaze seen: the place is left for REST_MS
const REST_MS = 10 * 60000

const brickBy = (getBlock, p) => [-1, 0, 1].some(dy => AROUND.some(([dx, , dz]) => /nether_brick/.test(getBlock(p.x + dx, p.y + dy, p.z + dz)?.name ?? '')))
const chunkOf = n => Math.floor(n / 16)

// One sub-chunk read, or none when every one round the Bot is read or not received. Returns the spawner found.
function look (ctx, nether, at) {
  if (!nether || !at) return null
  const getBlock = ctx.getBlock
  const known = nether.blazeSpawner
  if (known) {
    const there = getBlock(known.x, known.y, known.z)
    if (there?.known === true && there.name !== SPAWNER) delete nether.blazeSpawner
    else return known
  }
  const state = ctx.shared ? ctx.shared.netherSpawnerLook ??= { read: new Set() } : { read: new Set() }
  if (!(state.read instanceof Set)) state.read = new Set()
  const cx = chunkOf(at.x), cy = chunkOf(at.y), cz = chunkOf(at.z)
  const order = []
  for (let dx = -2; dx <= 2; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -2; dz <= 2; dz++) {
    const id = `${cx + dx},${cy + dy},${cz + dz}`
    if (!state.read.has(id)) order.push({ id, x: (cx + dx) * 16, y: (cy + dy) * 16, z: (cz + dz) * 16, d: Math.abs(dx) + Math.abs(dy) + Math.abs(dz) })
  }
  order.sort((a, b) => a.d - b.d)
  for (const sub of order) {
    // Received as a whole or not at all: one corner tells.
    if (getBlock(sub.x, sub.y, sub.z)?.known !== true) continue
    state.read.add(sub.id)
    for (let x = sub.x; x < sub.x + 16; x++) for (let z = sub.z; z < sub.z + 16; z++) for (let y = sub.y; y < sub.y + 16; y++) {
      if (getBlock(x, y, z)?.name !== SPAWNER || !brickBy(getBlock, { x, y, z })) continue
      nether.blazeSpawner = { x, y, z }
      ctx.log?.(`プレイヤーモード: ブレイズのスポナーを見つけました（${x}, ${y}, ${z}・ここから ${Math.round(Math.hypot(x - at.x, y - at.y, z - at.z))}m）。ここでブレイズが湧くのを待って倒します`)
      return nether.blazeSpawner
    }
    return null
  }
  return null
}

// The spawner as the hunt's place: not while it rests after a wait with no blaze.
function place (ctx, nether, now = Date.now()) {
  const p = nether?.blazeSpawner
  if (!p) return null
  const wait = ctx.shared?.netherSpawnerWait
  return wait?.restUntil > now ? null : p
}

// By the spawner: true while the Bot should stand and wait there. A blaze seen (blaze-site.js `at`) starts the
// wait's clock again.
function waiting (ctx, nether, at, now = Date.now()) {
  const p = place(ctx, nether, now)
  if (!p || !at || Math.hypot(p.x - at.x, p.y - at.y, p.z - at.z) > WAIT_AT_M) { if (ctx.shared?.netherSpawnerWait && !(ctx.shared.netherSpawnerWait.restUntil > now)) delete ctx.shared.netherSpawnerWait; return false }
  if (!ctx.shared) return true
  const wait = ctx.shared.netherSpawnerWait ??= { since: now }
  const seenAt = Number(nether.blazeSite?.at ?? 0)
  if (seenAt > wait.since) wait.since = seenAt
  if (now - wait.since < WAIT_MS) return true
  wait.restUntil = now + REST_MS
  ctx.log?.(`プレイヤーモード: ブレイズのスポナー（${p.x}, ${p.y}, ${p.z}）のそばで ${Math.round(WAIT_MS / 60000)} 分待ってもブレイズが湧かないため、${Math.round(REST_MS / 60000)} 分は要塞のほかの場所を探します`)
  return false
}

// A spawner remembered across trips must still be present in this world.
// This only keeps combat from chasing. Ordinary melee and bow shots from
// the current stand, the post's own steps and the escape route remain live.
function nearPost (record, feet, getBlock) {
  const p = record?.nether?.blazeSpawner
  if (record?.stage !== 'nether' || !p || !feet ||
      !(Math.hypot(feet.x - p.x - 0.5, feet.y - p.y, feet.z - p.z - 0.5) <= 16)) return false
  const b = getBlock?.(p.x, p.y, p.z)
  return b?.known === true && b.name === SPAWNER
}

module.exports = { look, place, waiting, nearPost, WAIT_AT_M, WAIT_MS, REST_MS }
