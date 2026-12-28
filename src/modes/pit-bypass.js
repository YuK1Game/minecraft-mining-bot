'use strict'

// Keep a roof over every step. Replan from the last confirmed column
// because the mob may have followed the player above ground.
const { exitThreat, inPit } = require('../travel/night-stop')
const { solid } = require('./pit-tools')
const { PUT_FIRST } = require('./player-scaffold-ports')
const air = b => b?.known && !b.extra?.length && /^minecraft:(?:air|cave_air)$/.test(b.name)
const wall = b => solid(b) && !b.protected && !b.protectionSource && !b.houseBlock && b.natural !== false
const sides = [[1,0],[-1,0],[0,1],[0,-1]]
const key = p => [p.x,p.z].join(',')
const clear = (block, p) => [1,2].every(d => air(block(p.x,p.y+d,p.z)))
function landing (block, x, y, z) {
  const feet = block(x,y+1,z)
  return solid(block(x,y,z)) && air(block(x,y+2,z)) && (air(feet) ||
    (feet?.known && !feet.extra?.length && feet.boundingBox === 'empty' && /^minecraft:(?:leaf_litter|short_grass|fern)$/.test(feet.name)))
}

function path (lid, block, enemies, denied, dayTime) {
  if (!Array.isArray(enemies) || enemies.some(a => a.alive !== false && (a.positionKnown === false ||
    ![a.position?.x,a.position?.y,a.position?.z].every(Number.isFinite)))) return null
  const queue = [{ p: lid, steps: [] }], seen = new Set([key(lid)])
  const y = lid.y
  for (const { p, steps } of queue) {
    if (steps.length >= 8) continue
    for (const [dx,dz] of sides) {
      const x = p.x + dx, z = p.z + dz, q = { x,y,z }, id = key(q)
      if (seen.has(id) || denied?.has(id)) continue
      seen.add(id)
      if (!wall(block(x,y,z)) || !solid(block(x,y-3,z))) continue
      const body = [y-1,y-2]
      if (!body.every(h => air(block(x,h,z)) || wall(block(x,h,z)))) continue
      if (!sides.every(([a,b]) => body.every(h => {
        const face = block(x+a,h,z+b)
        return solid(face) || air(face) && (x+a === lid.x && z+b === lid.z || steps.some(r => r.x === x+a && r.z === z+b))
      }))) continue
      const next = [...steps, q]
      if (clear(block,q) && !exitThreat(q,enemies,block,dayTime) &&
          enemies.every(a => a.alive === false || Math.abs(a.position.y-y) > 6 || Math.hypot(x+0.5-a.position.x,z+0.5-a.position.z) > 4) &&
          sides.some(([a,b]) => landing(block,x+a,y,z+b))) return next
      queue.push({ p:q, steps:next })
    }
  }
  return null
}

// A lone pursuer can follow directly above the tunnel. Keep our roof
// and the lower wall, exposing only the neighbouring column. Combat
// takes over only when its own sight and reach checks succeed.
function slit (lid, block, enemies) {
  if (!Array.isArray(enemies) || enemies.some(a => a.alive !== false && (!a.position || a.positionKnown === false))) return null
  const near = enemies.filter(a => a.alive !== false && Math.hypot(a.position.x-lid.x-0.5,a.position.y-lid.y,a.position.z-lid.z-0.5) <= 12)
  if (near.length !== 1 || !/^minecraft:(witch|zombie|husk|skeleton|stray|pillager)$/.test(near[0].entityType)) return null
  const p = near[0].position, x = Math.floor(p.x), z = Math.floor(p.z), y = lid.y
  if (Math.abs(x-lid.x)+Math.abs(z-lid.z) !== 1 || Math.abs(p.y-y-1) > 0.1 ||
      !wall(block(x,y,z)) || !solid(block(x,y-2,z)) || !clear(block,{x,y,z})) return null
  if (!sides.every(([a,b]) => {
    const roof = block(x+a,y,z+b)
    return (solid(roof) || air(roof)) && (x+a === lid.x && z+b === lid.z || solid(block(x+a,y-1,z+b)))
  })) return null
  const face = block(x,y-1,z)
  if (!wall(face) && !air(face)) return null
  return { x, y: air(face) ? y : y-1, z }
}

async function advance (pit, { hands, block, hostiles, cancelled, log, dayTime, armed }) {
  const lid = pit.cover, { scope, inventory } = hands.buildConditions()
  if (!scope || !inventory?.known || inventory.uncertain || !inventory.items.some(i => PUT_FIRST.includes(i.name) && i.count >= 3)) return false
  const live = () => !cancelled() && pit.cover === lid && hands.health() >= 16 && hands.buildConditions().scope === scope
  const feet = hands.feet()
  if (!live() || !feet || Math.abs(feet.y-lid.y+2) > 0.1 || !solid(block(lid.x,lid.y,lid.z))) return false
  const prior = pit.bypass
  // Defence can interrupt a walk after the tunnel opened. Use the
  // last recorded stand rather than opening a roof based on prediction.
  if (!inPit(lid,feet)) {
    const { x, y, z } = lid
    if (prior?.scope !== scope || prior.lid !== lid ||
        Math.hypot(feet.x-x-0.5, feet.z-z-0.5) > 8.5 ||
        !solid(block(x,y-3,z)) || !air(block(x,y-2,z)) || !air(block(x,y-1,z))) return false
    const back = await hands.walk({ x:x+0.5, y:y-2, z:z+0.5 })
    return !!back && live() && inPit(lid,hands.feet())
  }
  const state = prior?.scope === scope && prior.lid === lid ? prior : { scope, lid, denied: new Set(), count: 0 }
  const route = path(lid,block,hostiles(),state.denied,dayTime)
  if (state.count > 0 && dayTime >= 1200 && dayTime < 10000 && hands.health() >= 18 && armed?.()) {
    const p = slit(lid, block, hostiles())
    if (p && live()) {
      const b = block(p.x,p.y,p.z)
      const mined = await hands.mine({ ...p, travelStep: true, accessPreparation: 'quarry', expectedName: b.name, expectedRuntimeId: b.runtimeId })
      if (mined && air(block(p.x,p.y,p.z))) log?.('避難穴: 頭上と足元の壁を残し、隣のマスから迎撃できるか確かめます。')
      return false
    }
  }
  // A pursuer can change sides and block the planned exit. Retrace
  // only our own covered steps to regain a column with headroom.
  if (state.count > 0 && !clear(block,lid) && (!route || !exitThreat(lid,hostiles(),block,dayTime))) {
    const last = [...state.denied].at(-1)
    if (last) {
      const [x,z] = last.split(',').map(Number), y = lid.y
      const back = { x,y,z }
      if (Math.abs(x-lid.x)+Math.abs(z-lid.z) === 1 && solid(block(x,y,z)) && solid(block(x,y-3,z)) &&
          air(block(x,y-2,z)) && air(block(x,y-1,z)) && live() &&
          await hands.walk({ x:x+0.5, y:y-2, z:z+0.5 }) && live() && inPit(back,hands.feet())) {
        state.denied.delete(last)
        state.lid = pit.cover = back
        log?.('避難穴: 出口の状態が変わったため、開通済みの横穴を戻ります。')
        return true
      }
    }
  }
  if (state.count >= 8) return false
  if (!route || route.length + state.count > 8) return false
  const next = route[0], { x,y,z } = next
  pit.bypass = state
  for (const h of [y-1,y-2]) {
    if (!live() || !inPit(lid,hands.feet())) return false
    const b = block(x,h,z)
    if (air(b)) continue
    if (!wall(b) || !wall(block(x,y,z))) return false
    const mined = await hands.mine({ x, y:h, z, travelStep:true, accessPreparation:'quarry', expectedName:b.name, expectedRuntimeId:b.runtimeId })
    if (!live()) return false
    if (!mined || !air(block(x,h,z))) {
      if (log && !state.refused) log(`避難穴: 横穴の採掘を再確認します（${hands.why?.() ?? '未確認'}）`)
      state.refused = true
      return false
    }
  }
  if (!live() || !solid(block(x,y-3,z)) || !wall(block(x,y,z))) return false
  const walked = await hands.walk({ x:x+0.5, y:y-2, z:z+0.5 })
  if (!live() || !walked || !inPit(next,hands.feet()) || Math.abs(hands.feet().y-y+2) > 0.1) return false
  state.denied.add(key(lid))
  state.refused = false
  state.count++
  state.lid = pit.cover = next
  log?.(`避難穴: ふたを残して横へ移動しました（${state.count}マス）。出口の周囲を再確認します。`)
  return true
}

module.exports = { path, advance, clear }
