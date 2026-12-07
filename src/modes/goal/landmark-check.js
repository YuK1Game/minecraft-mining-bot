'use strict'

// Remembered places checked against the received world, in one list.
//
// The expedition remembers places it means to come back to: the overworld nether gate, other overworld gates a return
// came out at, field chests. A remembered place outlives the block that made it one. The home gate (15330, 80, 11520)
// stood on the waterguard base's plot, the base's building replaced it with cobblestone and air, and the Bot waited
// beside it 「帰り道のポータルブロックの受信を確認しています」 while the goal was decided again 146 times, since nothing in
// the decision looked at the place (live 2026-12-08 03:16-03:28 JST; user 03:41: 「行き当たりばったりな修正にしてない？」).
//
// Each entry names a kind of place, lists the places of that kind in the record, and says whether the received block
// at a place still makes it one: true (it does), false (received as something else), null (not received: unknown is
// never taken as gone). A place received as gone is let go by its own `drop`. `staleLandmarks` runs on every decision
// of a stalled goal (dragon-runtime.js onReset) and the steps that pick a place use `landmarkHolds` before waiting at one.
const bare = block => String(block?.name ?? '').replace(/^minecraft:/, '')
const received = block => block?.known === true

// A gate cell is one while it is a portal block, or an empty frame that can be lit again (air over obsidian).
function gateHolds (getBlock, p) {
  const block = getBlock(p.x, p.y, p.z)
  if (!received(block)) return null
  if (/portal$/.test(bare(block))) return true
  if (/^(?:air|cave_air|void_air)$/.test(bare(block)) && !block.extra?.length) {
    const below = getBlock(p.x, p.y - 1, p.z)
    if (!received(below)) return null
    return bare(below) === 'obsidian'
  }
  return false
}

function chestHolds (getBlock, p) {
  const block = getBlock(p.x, p.y, p.z)
  if (!received(block)) return null
  return /chest$/.test(bare(block))
}

// In order: the other overworld gates are looked at before the home gate, so a home gate let go is replaced by one
// of them that is not known to be gone.
const LANDMARKS = [
  {
    kind: 'overworld gate',
    places: ({ record, dimension }) => dimension === 'overworld' ? (record?.nether?.extraOverworldGates ?? []).map(gate => ({
      at: gate,
      drop: () => { record.nether.extraOverworldGates = record.nether.extraOverworldGates.filter(other => other !== gate) }
    })) : [],
    holds: gateHolds
  },
  {
    kind: 'home gate',
    places: ({ record, dimension }) => dimension === 'overworld' && record?.nether?.homeGate ? [{
      at: record.nether.homeGate,
      // The gate's build site and a departure through it go with it. Another overworld gate linked to the same nether
      // gate becomes the home gate; with none, a new gate is found or built (dragon-nether.js overworld).
      drop: () => {
        const n = record.nether
        delete n.homeGate; delete n.site; delete n.departure
        const linked = (n.extraOverworldGates ?? []).filter(g => !g.fromNetherGate || !n.gate || Math.hypot(g.fromNetherGate.x - n.gate.x, g.fromNetherGate.y - n.gate.y, g.fromNetherGate.z - n.gate.z) < 8)
        if (linked.length) {
          const next = linked[0]
          n.homeGate = { x: next.x, y: next.y, z: next.z }
          n.extraOverworldGates = n.extraOverworldGates.filter(g => g !== next)
        }
      }
    }] : [],
    holds: gateHolds
  },
  {
    kind: 'field chest',
    places: ({ shared, scope }) => scope == null ? [] : (shared?.playerFieldChests ?? [])
      .filter(entry => entry?.consolidated !== true && entry.position && entry.scope === scope)
      .map(entry => ({ at: entry.position, drop: () => { entry.consolidated = true; entry.goneAt = Date.now() } })),
    holds: chestHolds
  }
]

function landmarkHolds (kind, getBlock, p) {
  const entry = LANDMARKS.find(e => e.kind === kind)
  return entry ? entry.holds(getBlock, p) : null
}

// Lets go of every remembered place received as no longer what it was. Returns short names of what was let go.
function staleLandmarks ({ record = null, shared = {}, dimension = null, scope = null, getBlock, log = () => {} } = {}) {
  if (typeof getBlock !== 'function') return []
  const dropped = []
  for (const entry of LANDMARKS) {
    let places = []
    try { places = entry.places({ record, shared, dimension, scope }) } catch { continue }
    for (const place of places) {
      const p = place.at
      if (!p || ![p.x, p.y, p.z].every(Number.isFinite)) continue
      let holds = null
      try { holds = entry.holds(getBlock, p) } catch { holds = null }
      if (holds !== false) continue
      try { place.drop() } catch { continue }
      const name = `${entry.kind} ${p.x},${p.y},${p.z}`
      dropped.push(name)
      log(`遠征: 覚えていた ${entry.kind} (${p.x}, ${p.y}, ${p.z}) は受信した地形にもう無いため、記録から外します`)
    }
  }
  return dropped
}

module.exports = { staleLandmarks, landmarkHolds, gateHolds, chestHolds, LANDMARKS }
