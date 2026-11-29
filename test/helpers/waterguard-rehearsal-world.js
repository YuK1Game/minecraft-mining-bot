'use strict'

// A dress rehearsal of the starter base: the production builder (waterguard-builder-world.js) on terrain received from
// the test Realm, with the peer as strict as the server was on the day the build stood still for hours.
//
// The builder world before this one was a flat stone plot, a peer that mined whatever was in sight, and chests that
// always named their partner. Each part passed its own test, and the parts disagreed in the open: the site took
// grass as ground the mining refused, the walk out of a pit was asked a question no cell could answer, four chests
// in a row never proved (live 2026-11-29/30). Here:
// - the terrain is test/fixtures/waterguard-plot-terrain.json (hills, trees, leaf litter, grass, gravel, water, the
//   pocket the Bot's own cobblestone gathering left), moved so that the Realm's plot is the builder's plot;
// - a dig is asked of the real mining check (actions/mining.js) before the peer takes the block;
// - chests name no partner unless asked for (`nbt`).
// `rehearse` runs the builder to its end and fails when it answers the same thing too often: a standstill is a
// failed test here, before it is one in the Realm.
const { builderWorld } = require('./waterguard-builder-world')
const { received } = require('./waterguard-world')
const { createMining } = require('../../src/actions/mining')
// REHEARSAL_TERRAIN: another terrain file of the same form (.local/investigate/dump-terrain.py), to rehearse the Realm as it is now.
const terrain = process.env.REHEARSAL_TERRAIN ? JSON.parse(require('node:fs').readFileSync(process.env.REHEARSAL_TERRAIN, 'utf8')) : require('../fixtures/waterguard-plot-terrain.json')

// The pillar step of the peer: one carried block under the feet, the Bot one higher (the builder world has none).
function withPillar (w) {
  w.ctx.hands.pillar = async (column, feetY) => {
    const row = w.items.find(item => /^minecraft:(?:dirt|cobblestone)$/.test(item.name) && item.count > 0)
    const head = w.getBlock(column.x, feetY + 2, column.z)
    if (!row || head.boundingBox === 'block') return { ok: false, reason: row ? 'ASCENT_HEADSPACE_BLOCKED' : 'NO_BLOCKS' }
    row.count--
    w.put({ x: column.x, y: feetY, z: column.z }, row.name.replace('minecraft:', ''))
    w.setFeet({ x: column.x + 0.5, y: feetY + 1, z: column.z + 0.5 })
    return { ok: true }
  }
  return w
}

function rehearsalWorld (t, { nbt = false, strictMining = true, start = 'plot' } = {}) {
  const w = withPillar(builderWorld(t))
  const shift = { x: w.origin.x - terrain.site.x, y: w.origin.y - terrain.site.y, z: w.origin.z - terrain.site.z }
  const shapes = new Map()
  const shape = name => { if (!shapes.has(name)) { let found = null; try { found = received(name) } catch { found = null } shapes.set(name, found) } return shapes.get(name) }
  const span = { x: terrain.max.x - terrain.min.x + 1, y: terrain.max.y - terrain.min.y + 1, z: terrain.max.z - terrain.min.z + 1 }
  let index = 0
  for (let r = 0; r < terrain.runs.length; r += 2) {
    const id = terrain.runs[r], count = terrain.runs[r + 1]
    if (id >= 0) {
      // A palette entry is a name, or `name|{properties}` and `|+layer,…` where the dump carried them (a base half built).
      const [name, second, third] = terrain.palette[id].split('|'), like = shape(name)
      const given = second && second[0] === '{' ? JSON.parse(second) : null, layers = [second, third].find(part => part && part[0] === '+')
      for (let i = index; i < index + count; i++) {
        const z = i % span.z, y = Math.floor(i / span.z) % span.y, x = Math.floor(i / (span.z * span.y))
        const at = { x: terrain.min.x + x + shift.x, y: terrain.min.y + y + shift.y, z: terrain.min.z + z + shift.z }
        w.put(at, name)
        const block = w.getBlock(at.x, at.y, at.z)
        block.position = at
        if (like) { block.boundingBox = like.boundingBox; block.properties = { ...like.properties } }
        if (given) block.properties = { ...block.properties, ...given }
        if (layers) block.extra = layers.slice(1).split(',').map(layer => ({ known: true, name: 'minecraft:' + layer, properties: {} }))
        if (name === 'water') block.boundingBox = 'empty'
      }
    }
    index += count
  }
  if (!nbt) w.ctx.operations.interactions.chestPair = () => null
  if (strictMining) {
    const peer = w.ctx.operations.mining
    const state = () => { const feet = w.feet(), held = w.items.find(row => row.slot === 0 && row.count > 0) ?? null
      return { ...w.raw, phase: 'spawned', dimension: 'overworld', gameMode: 'survival', health: 20, position: { x: feet.x, y: feet.y + 1.62, z: feet.z }, selectedSlot: 0, heldItem: held, inventory: w.inv } }
    const input = { lookAt () {}, start () {}, stop () {}, sendAction () {}, stats: () => ({ running: false }) }
    const real = createMining({ getState: state, world: { getBlock: (x, y, z) => ({ position: { x, y, z }, ...w.getBlock(x, y, z) }) }, getInput: () => input, blockTimeoutMs: 120 })
    const refusal = out => { const first = out?.errors?.[0]; return String(first?.message ?? first?.reason ?? first ?? out?.reason ?? 'refused') }
    w.refusals = []
    w.ctx.operations.mining = { ...peer,
      preview: targets => { const out = real.preview(targets); if (!out.ready) w.refusals.push(refusal(out)); return out },
      start: targets => {
        const out = real.preview(targets)
        if (!out.ready) { w.refusals.push(refusal(out)); throw new Error(refusal(out)) }
        return peer.start(targets)
      } }
  }
  // Somewhere to stand: on the plot's own ground, or in the pocket ten below it.
  const top = (x, z) => { for (let y = w.origin.y + 16; y > w.origin.y - 16; y--) { const b = w.getBlock(x, y, z); if (b.boundingBox === 'block' && !/leaves|log/.test(b.name)) return y + 1 } return w.origin.y }
  if (start === 'pit') w.setFeet({ x: terrain.pit.x + shift.x + 0.5, y: terrain.pit.y + shift.y, z: terrain.pit.z + shift.z + 0.5 })
  else { const x = w.origin.x + 8, z = w.origin.z - 2; w.setFeet({ x: x + 0.5, y: top(x, z), z: z + 0.5 }) }
  // The long trip is not rehearsed: it "arrives" where the Bot stands, as it does within 20 m of its target.
  w.ctx.travelTo ??= async () => ({ ok: true })
  w.give('cobblestone', 192)
  w.give('dirt', 64)
  // A few slabs over the carried reserve (mine-carry RETAIN 128): the build crafts more from cobblestone at a table, and this
  // world has no chest to fetch planks for one (no supply.withdraw), which is not what the rehearsal tests.
  w.give('cobblestone_slab', 12)
  return { ...w, shift }
}

// Runs `step` until `done`, at most `ticks` times. The same answer `same` times in a row is a standstill: the test
// fails with what was answered and where the Bot stood.
async function rehearse ({ step, done, ticks = 1500, same = 20, describe = () => ({}) }) {
  let last = null, run = 0
  const seen = new Map()
  for (let tick = 0; tick < ticks; tick++) {
    if (done()) return { ticks: tick, seen }
    const out = await step(tick)
    const sig = out == null ? 'null' : `${out.code ?? '?'}|${String(out.reason ?? '').replace(/-?\d+(?:\.\d+)?/g, '#')}`
    seen.set(sig, (seen.get(sig) ?? 0) + 1)
    run = sig === last ? run + 1 : 1
    last = sig
    // An answer of confirmed work may repeat for as long as there is work; the number of looks bounds it.
    if (/PROGRESS/.test(out?.code ?? '')) continue
    if (run >= same && !/VERIFY_STORAGE|MATERIAL$/.test(out?.code ?? '')) {
      throw new Error(`立ち止まり: 同じ答えが ${run} 回続きました（${tick} 回目）: ${sig}\n${JSON.stringify(describe(), null, 1).slice(0, 1800)}`)
    }
    if (run >= same * 4) throw new Error(`立ち止まり: 進んでいるという答えが ${run} 回続いても終わりません（${tick} 回目）: ${sig}\n${JSON.stringify(describe(), null, 1).slice(0, 1800)}`)
  }
  if (!done()) throw new Error(`${ticks} 回で終わりませんでした: ${JSON.stringify([...seen].sort((a, b) => b[1] - a[1]).slice(0, 8))}\n${JSON.stringify(describe(), null, 1).slice(0, 1800)}`)
  return { ticks, seen }
}

module.exports = { rehearsalWorld, rehearse, withPillar, terrain }
