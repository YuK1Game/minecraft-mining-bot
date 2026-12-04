'use strict'

// Every temporary block the Bot stacks or bridges on its own way (the dig-and-stack walk's pillar and floor blocks,
// player-scaffold-ports.js) is written down where it was placed, one file per server
// (`.local/scaffold-ledger/realm-<id>.json`), so that a restart does not forget it. The finished build takes back
// every one that still stands there as it was placed (user 2026-12-05 01:26 JST: 「今後は仮ブロックはすべて撤去する
// 仕様にしてほしい」, and 01:57: 「仮ブロック設置した場所を記録してまだ仮ブロックがあれば回収する仕様？」).
//
// The record is never proof: a cell is taken back only while the received block there is still the block that was
// placed. A cell that now holds anything else (mined, built over, burnt) leaves the record.
const fs = require('node:fs')
const path = require('node:path')
const { writeDurableJson } = require('../common/durable-json')

const VERSION = 1, MAX_CELLS = 5000
const DIMENSIONS = new Set(['overworld', 'nether', 'end'])
const point = p => p && ['x', 'y', 'z'].every(k => Number.isSafeInteger(p[k]))
const cell = p => `${p.x},${p.y},${p.z}`
const safe = id => String(id).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80)

function ledgerFile (root, realmId) { return path.join(root, '.local', 'scaffold-ledger', `realm-${safe(realmId)}.json`) }

function readLedger (file, realmId) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''))
    if (data?.version === VERSION && String(data.realmId) === realmId && data.cells && typeof data.cells === 'object' && !Array.isArray(data.cells)) return data
  } catch { /* No file yet, or one that cannot be read: start empty. */ }
  return { version: VERSION, realmId, cells: {} }
}

// `state()` is the received state (realm and dimension). Returns the ledger the scaffold and the sweep share.
function createScaffoldLedger ({ root, state, log = () => {}, write = writeDurableJson, read = readLedger, now = Date.now }) {
  let data = null, writing = null, dirty = false, realm = null
  const scope = () => {
    let s = null
    try { s = state() } catch { s = null }
    const id = s?.realm?.id
    return id != null && DIMENSIONS.has(s?.dimension) ? { realmId: String(id), dimension: s.dimension } : null
  }
  const load = at => {
    if (data && realm === at.realmId) return data
    realm = at.realmId
    data = read(ledgerFile(root, at.realmId), at.realmId)
    return data
  }
  const flush = at => {
    if (writing) { dirty = true; return writing }
    writing = (async () => {
      try { do { dirty = false; await write(ledgerFile(root, at.realmId), { ...data, updatedAt: now() }) } while (dirty) } catch (error) {
        log(`仮ブロックの記録を保存できません ${String(error?.message ?? error).slice(0, 80)}`)
      } finally { writing = null }
    })()
    return writing
  }

  // A block the Bot placed as its own temporary footing, with the received name it was placed as.
  function note (position, name, purpose = 'scaffold') {
    const at = scope()
    if (!at || !point(position) || typeof name !== 'string' || !name) return null
    load(at)
    const key = `${at.dimension}:${cell(position)}`
    delete data.cells[key]
    data.cells[key] = { dimension: at.dimension, position: { x: position.x, y: position.y, z: position.z }, name, purpose, placedAt: now() }
    const keys = Object.keys(data.cells)
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_CELLS))) delete data.cells[old]
    return flush(at)
  }

  // The cell is no longer the Bot's: taken back, or found holding something else.
  function drop (position) {
    const at = scope()
    if (!at || !point(position)) return null
    load(at)
    const key = `${at.dimension}:${cell(position)}`
    if (!(key in data.cells)) return null
    delete data.cells[key]
    return flush(at)
  }

  // The recorded cells of the current dimension that `inside(position)` accepts.
  function cells (inside = () => true) {
    const at = scope()
    if (!at) return []
    load(at)
    return Object.values(data.cells).filter(entry => entry?.dimension === at.dimension && point(entry.position) && inside(entry.position))
      .map(entry => ({ position: { ...entry.position }, name: entry.name, purpose: entry.purpose, placedAt: entry.placedAt }))
  }

  return { note, drop, cells, flush: () => writing }
}

module.exports = { createScaffoldLedger, ledgerFile, readLedger }
