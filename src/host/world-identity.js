'use strict'

// Which world the remembered state in .local belongs to.
// The user replaced the Realm's world (2026-12-24 JST: 「新しいワールドにしたので
// エンダードラゴン討伐するまでプログラム見直して」). The Realm id stays the same,
// so files keyed by the Realm (chest index, scaffold ledger, world map) and the
// unkeyed ones (base chest, house, workstations, return goal, give-up memory)
// would send the Bot to chests, a base and mines of a world that is gone.
//
// The seed from start_game names the world. .local/world-identity.json keeps
// the seed the files were written for. When the seed differs, every
// world-bound record is moved, never deleted, to .local/archive/world-<seed>-<time>/
// and the process exits with WORLD_CHANGED_EXIT so it starts clean (keep-alive
// restarts it): the running behaviour code already holds the old records in
// memory, so only a fresh process can start from nothing.
//
// Without an identity file (state written before this guard), the previous
// world is read from the newest dragon expedition checkpoint, whose scope names
// its seed. When nothing tells, the current world is adopted as it is.
const fs = require('node:fs')
const path = require('node:path')

const WORLD_CHANGED_EXIT = 75
const IDENTITY = 'world-identity.json'
// Records that describe places, blocks or progress in one world. Logs, locks,
// the chosen mode and whether the player was playing are kept.
const WORLD_BOUND = [
  'player-base.json', 'player-house.json', 'player-return.json', 'player-workstations.json', 'player-field-chests.json',
  'player-chest-pairs.json', 'shore-landmarks.json', 'mission-memory.json', 'server-silence.json',
  'chest-index', 'scaffold-ledger', 'world-map', 'give-up-memory', 'long-travel', 'dragon-expedition', 'shulker-recovery',
  'quarry', 'loadout-reset', 'loadout-reset-v22', 'manual-chest-deposit', 'standstill', 'incidents'
]
const WORLD_BOUND_PATTERN = /^depot-.+\.json$/

function seedKey (value) {
  if (value == null || value === '') return null
  try { return BigInt.asUintN(64, BigInt(String(value))).toString() } catch { return null }
}
const signedSeed = key => key == null ? null : BigInt.asIntN(64, BigInt(key)).toString()

function worldBoundEntries (local, io = fs) {
  let names = []
  try { names = io.readdirSync(local) } catch (error) { if (error.code === 'ENOENT') return []; throw error }
  return names.filter(name => WORLD_BOUND.includes(name) || WORLD_BOUND_PATTERN.test(name)).sort()
}

function readIdentity (local, io = fs) {
  try {
    const doc = JSON.parse(String(io.readFileSync(path.join(local, IDENTITY), 'utf8')).replace(/^\uFEFF/, ''))
    return doc?.version === 1 ? seedKey(doc.seed) : null
  } catch { return null }
}

// The seed of the newest expedition checkpoint: its scope is [profile, realm, seed].
function legacySeed (local, io = fs) {
  const directory = path.join(local, 'dragon-expedition')
  let newest = null
  let names = []
  try { names = io.readdirSync(directory) } catch { return null }
  for (const name of names.filter(name => name.endsWith('.json'))) {
    try {
      const file = path.join(directory, name)
      const stat = io.statSync(file)
      if (!stat.isFile() || stat.size > 4 * 1024 * 1024) continue
      const scope = JSON.parse(String(io.readFileSync(file, 'utf8')))?.scope
      const seed = seedKey(JSON.parse(scope)?.[2])
      if (seed != null && (!newest || stat.mtimeMs > newest.at)) newest = { seed, at: stat.mtimeMs }
    } catch { /* Unreadable checkpoints say nothing about the world. */ }
  }
  return newest?.seed ?? null
}

const stamp = date => date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')

// Decides only; nothing is moved. Returns { seed, previous, changed, entries, source }.
function inspectWorldIdentity ({ root, startGame, io = fs }) {
  const local = path.join(root, '.local')
  const seed = seedKey(startGame?.seed)
  if (seed == null) return { seed: null, previous: null, changed: false, entries: [], source: 'no_seed' }
  const recorded = readIdentity(local, io)
  const entries = worldBoundEntries(local, io)
  if (recorded != null) return { seed, previous: recorded, changed: recorded !== seed && entries.length > 0, entries, source: 'identity' }
  const legacy = entries.length > 0 ? legacySeed(local, io) : null
  return { seed, previous: legacy, changed: legacy != null && legacy !== seed, entries, source: legacy == null ? 'adopted' : 'expedition' }
}

function writeIdentity ({ root, startGame, io = fs, now = () => new Date() }) {
  const local = path.join(root, '.local')
  const seed = seedKey(startGame?.seed)
  if (seed == null) return false
  io.mkdirSync(local, { recursive: true })
  const doc = { version: 1, seed, seedSigned: signedSeed(seed), worldName: startGame?.world_name ?? null, levelId: startGame?.level_id ?? null, recordedAt: now().toISOString() }
  const temporary = path.join(local, `${IDENTITY}.${process.pid}.tmp`)
  io.writeFileSync(temporary, JSON.stringify(doc, null, 1) + '\n')
  io.renameSync(temporary, path.join(local, IDENTITY))
  return true
}

// Moves the world-bound records (read again now: some may have been written
// since the inspection) and records the new world. Synchronous: it runs at exit.
function archiveWorld ({ root, startGame, previous, io = fs, now = () => new Date() }) {
  const local = path.join(root, '.local')
  const entries = worldBoundEntries(local, io)
  const target = path.join(local, 'archive', `world-${signedSeed(previous) ?? 'unknown'}-${stamp(now())}`)
  const moved = [], failed = []
  if (entries.length > 0) io.mkdirSync(target, { recursive: true })
  for (const name of entries) {
    try { io.renameSync(path.join(local, name), path.join(target, name)); moved.push(name) } catch (error) { failed.push({ name, code: error.code ?? String(error.message) }) }
  }
  // A record left behind would be read as the new world's: the identity is
  // written only when everything moved, so the next start tries again.
  if (failed.length === 0) writeIdentity({ root, startGame, io, now })
  return { target, moved, failed }
}

function createWorldIdentityGuard ({ root, io = fs, now = () => new Date(), log = () => {} }) {
  let pending = null
  return {
    // Returns true when the process must restart before anything else runs.
    observe (startGame) {
      if (pending) return true
      const found = inspectWorldIdentity({ root, startGame, io })
      if (found.seed == null) return false
      if (!found.changed) {
        if (found.source !== 'identity' || found.previous !== found.seed) {
          try { writeIdentity({ root, startGame, io, now }) } catch (error) { log('ワールドの識別情報を保存できません。', { level: 'WARN', category: 'system', error }) }
        }
        return false
      }
      pending = { startGame, previous: found.previous }
      log(`別のワールドに参加しました（記録のシード ${signedSeed(found.previous)} → 今のシード ${signedSeed(found.seed)}）。前のワールドの記録 ${found.entries.length} 件を .local/archive へ移し、記録なしで再起動します。`, { level: 'WARN', category: 'system', context: { entries: found.entries } })
      return true
    },
    pending: () => pending != null,
    // Called once, after cleanup wrote its last records and right before exit.
    finish () {
      if (!pending) return null
      const job = pending; pending = null
      return archiveWorld({ root, startGame: job.startGame, previous: job.previous, io, now })
    }
  }
}

module.exports = { WORLD_CHANGED_EXIT, WORLD_BOUND, seedKey, signedSeed, inspectWorldIdentity, archiveWorld, writeIdentity, createWorldIdentityGuard }
