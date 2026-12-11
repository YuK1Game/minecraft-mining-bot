'use strict'

// What the Bot gave up on, and until when, kept over a restart of the process.
//
// The rests and give-ups of the supplies live in `shared`: a hot reload keeps them, a rejoin (exit 75 after a server
// silence or a 20-minute stall) or any other restart forgot them all, and the Bot walked once more to every chest,
// tree and old mine it had just given up on (the sixth trip to an unreachable old mine after a rejoin, live
// 2026-12-08 23:52 JST; that one was saved on the mine record by hand). The slots named here are written to one
// file a world every SAVE_MS when they changed, and read back once when the world is first known and the file is no
// older than KEEP_MS (the longest rest is an hour). A slot this process has already put something in is left as it is.
//
// Only slots whose keys still mean something after a restart belong here: places and item names, not entity ids.
const path = require('node:path')
const fs = require('node:fs')
const { createHash } = require('node:crypto')
const { writeDurableJson } = require('../../common/durable-json')

const PLAIN = ['dragonStoredTried', 'dragonStoredHomeAway', 'dragonStoredIronTried', 'dragonCellRest', 'cellFailures', 'dragonCellTries', 'gatherSpent', 'dragonFoodMiss', 'dragonKitFilled', 'netherTopUp', 'playerChestTried', 'playerFishing', 'netherBootsWait', 'netherKitCommit', 'netherReentries', 'fieldKitchen']
const MAPS = ['mineFetchFailed']
const SAVE_MS = 30000
const KEEP_MS = 2 * 60 * 60000
const MAX_TEXT = 512 * 1024

function snapshot (shared) {
  const slots = {}
  for (const name of PLAIN) if (shared[name] && typeof shared[name] === 'object') slots[name] = shared[name]
  for (const name of MAPS) if (shared[name] instanceof Map && shared[name].size) slots[name] = { map: [...shared[name]] }
  return slots
}

function createDurableMemory ({ root, shared, scope, now = Date.now, write = writeDurableJson, read = file => fs.readFileSync(file, 'utf8'), log = null }) {
  let restoredFor = null, lastText = null, lastLookAt = 0, writing = false
  const fileOf = key => path.join(root, '.local', 'give-up-memory', createHash('sha256').update(String(key)).digest('hex').slice(0, 24) + '.json')
  function restore (key) {
    let doc = null
    try { doc = JSON.parse(read(fileOf(key))) } catch { return 0 }
    if (doc?.scope !== String(key) || !(now() - doc.savedAt <= KEEP_MS) || !doc.slots) return 0
    let count = 0
    for (const name of PLAIN) {
      const value = doc.slots[name]
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue
      // A slot a step has already made and left empty is filled in place: whoever holds it sees the rests.
      const mine = shared[name]
      if (mine === undefined) shared[name] = value
      else if (mine && typeof mine === 'object' && !Array.isArray(mine) && !Object.keys(mine).length) Object.assign(mine, value)
      else continue
      count++
    }
    for (const name of MAPS) {
      const rows = (doc.slots[name]?.map ?? null), mine = shared[name]
      if (!Array.isArray(rows) || mine !== undefined && !(mine instanceof Map && !mine.size)) continue
      const map = mine ?? (shared[name] = new Map())
      for (const row of rows) if (Array.isArray(row) && row.length === 2) map.set(row[0], row[1])
      count++
    }
    if (count) log?.(`プレイヤーモード: 前回の接続で諦めた場所と休ませた相手の記録を ${count} 種類引き継ぎました`)
    return count
  }
  // Called on every tick of the expedition; cheap until SAVE_MS has passed.
  function tick () {
    const key = scope()
    if (key == null) return
    if (restoredFor !== key) {
      restoredFor = key
      restore(key)
      try { lastText = JSON.stringify(snapshot(shared)) } catch { lastText = null }
      lastLookAt = now()
      return
    }
    if (writing || now() - lastLookAt < SAVE_MS) return
    lastLookAt = now()
    let text
    try { text = JSON.stringify(snapshot(shared)) } catch { return }
    if (text === lastText || text.length > MAX_TEXT) return
    writing = true
    Promise.resolve(write(fileOf(key), { scope: String(key), savedAt: now(), slots: JSON.parse(text) }))
      .then(() => { lastText = text }, () => {})
      .finally(() => { writing = false })
  }
  return { tick, restore, fileOf }
}

module.exports = { createDurableMemory, PLAIN, MAPS, SAVE_MS, KEEP_MS }
