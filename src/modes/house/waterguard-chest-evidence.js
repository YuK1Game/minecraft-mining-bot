'use strict'

// Dense rows have three adjacent candidates. Only the server's Chest block
// entities, followed by that container's 54-slot window, identify a pair.
// Keep no inventory contents here, and discard evidence on a scope change.
const point = at => at && ['x', 'y', 'z'].every(axis => Number.isSafeInteger(at[axis]))
const key = at => `${at.x},${at.y},${at.z}`
const same = (a, b) => point(a) && point(b) && a.x === b.x && a.y === b.y && a.z === b.z
const value = node => node && typeof node === 'object' && 'value' in node ? node.value : node
const { chunkEntities } = require('./waterguard-chunk-entities')

function chestEntity (packet) {
  let tag = packet?.nbt?.nbt ?? packet?.nbt ?? packet?.namedtag
  tag = value(tag)
  if (!tag || typeof tag !== 'object' || Array.isArray(tag)) return null
  const id = String(value(tag.id) ?? '').replace(/^minecraft:/, '')
  if (!/^chest$/i.test(id)) return null
  const nbtAt = { x: value(tag.x), y: value(tag.y), z: value(tag.z) }
  const at = point(packet.position) ? packet.position : nbtAt
  if (!point(at) || point(nbtAt) && !same(at, nbtAt)) return null
  const pair = { x: value(tag.pairx), y: at.y, z: value(tag.pairz) }
  if (!point(pair) || Math.abs(pair.x - at.x) + Math.abs(pair.z - at.z) !== 1) return { at, pair: null }
  return { at: { x: at.x, y: at.y, z: at.z }, pair }
}

function createWaterguardChestEvidence ({ getScope, getBlock, now = Date.now, memory = null }) {
  if (typeof getScope !== 'function' || typeof getBlock !== 'function') throw new Error('Chest evidence requires received scope and blocks')
  const state = memory ?? { scope: null, pairs: new Map() }
  if (!(state.pairs instanceof Map)) state.pairs = new Map()
  function current () {
    const scope = getScope()
    const encoded = scope == null ? null : typeof scope === 'string' ? scope : JSON.stringify(scope)
    if (encoded !== state.scope || encoded == null) { state.scope = encoded; state.pairs.clear() }
    return encoded != null
  }
  function invalidate (at) {
    if (!point(at)) return
    state.pairs.delete(key(at))
    for (const [id, entry] of state.pairs) if (same(entry.pair, at)) state.pairs.delete(id)
  }
  function applyPacket (name, packet) {
    if (!current()) return
    if (['start_game', 'change_dimension', 'disconnect'].includes(name)) { state.pairs.clear(); return }
    if (name === 'level_chunk' || name === 'subchunk') {
      for (const { area, entities } of chunkEntities(name, packet)) {
        for (const [id, entry] of state.pairs) if (Math.floor(entry.at.x / 16) === area.x && Math.floor(entry.at.z / 16) === area.z && (area.y == null || Math.floor(entry.at.y / 16) === area.y)) state.pairs.delete(id)
        for (const entity of entities) applyPacket('block_entity_data', entity)
      }
      return
    }
    if (['update_block', 'update_block_synced'].includes(name) && (packet?.layer ?? 0) === 0) { invalidate(packet.position); return }
    if (name === 'update_subchunk_blocks') { for (const entry of packet?.blocks ?? []) invalidate(entry.position); return }
    if (name !== 'block_entity_data') return
    const received = chestEntity(packet)
    if (!received) { invalidate(packet?.position); return }
    // A received single chest replaces older pairing, including its old mate.
    if (!received.pair) { invalidate(received.at); return }
    state.pairs.set(key(received.at), { ...received, atTime: now() })
    // The bound is a memory limit, not permission to guess an evicted pair.
    while (state.pairs.size > 256) state.pairs.delete(state.pairs.keys().next().value)
  }
  function pairAt (at) {
    if (!current() || !point(at)) return null
    const own = state.pairs.get(key(at))
    const other = own && state.pairs.get(key(own.pair))
    if (!own || !other || !same(other.pair, at)) return null
    for (const cell of [at, own.pair]) {
      const block = getBlock(cell.x, cell.y, cell.z)
      if (block?.known !== true || block.name !== 'minecraft:chest') return null
    }
    return { ...own.pair }
  }
  return { applyPacket, pairAt }
}

module.exports = { createWaterguardChestEvidence, chestEntity }
