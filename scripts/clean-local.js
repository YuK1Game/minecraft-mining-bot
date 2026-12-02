'use strict'

// Safe .local/ hygiene utility (`npm run local:clean` for dry-run summary,
// `npm run local:clean -- --apply` to remove stale scratch dumps and trim
// oversized console logs). Never touches active checkpoints, locks, incidents,
// chest indices, world maps or timing journals.
const fs = require('node:fs')
const path = require('node:path')

const PROTECTED_ENTRIES = new Set([
  'bot-mode.json',
  'bot.log',
  'chest-index',
  'dashboard-console.log',
  'depot-mission.json',
  'development-timing',
  'dragon-expedition',
  'incidents',
  'keep-alive-console.log',
  'loadout-reset',
  'loadout-reset-v22',
  'locks',
  'long-travel',
  'manual-chest-deposit',
  'manual-shulker-recovery.json',
  'mission-memory',
  'player-base.json',
  'player-field-chests.json',
  'player-play.json',
  'player-return.json',
  'player-workstations.json',
  'profiles',
  'quarry',
  'quarry-jobs',
  'shore-landmarks',
  'stall-profile',
  'standstill',
  'world-map'
])

const DEFAULT_MAX_AGE_DAYS = 7
const DEFAULT_MAX_LOG_BYTES = 2 * 1024 * 1024

function directorySize (target) {
  const stat = fs.lstatSync(target)
  if (!stat.isDirectory()) return stat.size
  let sum = 0
  for (const entry of fs.readdirSync(target)) {
    sum += directorySize(path.join(target, entry))
  }
  return sum
}

function scanLocalHygiene (root, { now = Date.now(), maxAgeDays = DEFAULT_MAX_AGE_DAYS, maxLogBytes = DEFAULT_MAX_LOG_BYTES } = {}) {
  const localDir = path.resolve(root, '.local')
  if (!fs.existsSync(localDir)) return { localDir, staleEntries: [], oversizedLogs: [], reclaimBytes: 0 }
  const cutoff = now - maxAgeDays * 86400 * 1000
  const staleEntries = []
  const oversizedLogs = []
  let reclaimBytes = 0

  for (const entry of fs.readdirSync(localDir, { withFileTypes: true })) {
    const full = path.join(localDir, entry.name)
    let stat
    try { stat = fs.lstatSync(full) } catch { continue }

    if (entry.name === 'keep-alive-console.log' && stat.isFile() && stat.size > maxLogBytes) {
      const drop = stat.size - Math.floor(maxLogBytes / 2)
      oversizedLogs.push({ name: entry.name, path: full, size: stat.size, keepBytes: Math.floor(maxLogBytes / 2) })
      reclaimBytes += drop
      continue
    }

    if (PROTECTED_ENTRIES.has(entry.name)) continue
    if (entry.name.endsWith('.lock') || entry.name.endsWith('.tmp')) continue
    if (stat.mtimeMs > cutoff) continue

    let bytes = 0
    try { bytes = directorySize(full) } catch { continue }
    staleEntries.push({ name: entry.name, path: full, isDirectory: stat.isDirectory(), bytes, mtimeMs: stat.mtimeMs })
    reclaimBytes += bytes
  }

  return { localDir, staleEntries, oversizedLogs, reclaimBytes }
}

function applyLocalHygiene (plan) {
  let removed = 0
  let trimmed = 0
  let skippedBusy = 0
  for (const item of plan.staleEntries) {
    try {
      fs.rmSync(item.path, { recursive: true, force: true })
      removed++
    } catch (error) {
      if (['EBUSY', 'EPERM', 'EACCES'].includes(error?.code)) skippedBusy++
      else throw error
    }
  }
  for (const log of plan.oversizedLogs) {
    let fd = null
    try {
      fd = fs.openSync(log.path, 'r+')
      const stat = fs.fstatSync(fd)
      if (stat.size > log.keepBytes) {
        const tail = Buffer.alloc(log.keepBytes)
        fs.readSync(fd, tail, 0, log.keepBytes, stat.size - log.keepBytes)
        const nl = tail.indexOf(0x0a)
        const clean = nl >= 0 && nl + 1 < tail.length ? tail.subarray(nl + 1) : tail
        fs.ftruncateSync(fd, 0)
        fs.writeSync(fd, clean, 0, clean.length, 0)
        trimmed++
      }
    } catch (error) {
      if (['EBUSY', 'EPERM', 'EACCES'].includes(error?.code)) skippedBusy++
      else throw error
    } finally {
      if (fd !== null) { try { fs.closeSync(fd) } catch {} }
    }
  }
  return { removed, trimmed, skippedBusy }
}

if (require.main === module) {
  const root = path.resolve(__dirname, '..')
  const apply = process.argv.includes('--apply')
  const plan = scanLocalHygiene(root)
  const mb = (plan.reclaimBytes / (1024 * 1024)).toFixed(1)
  if (!apply) {
    console.log(`.local 整理プレビュー（削除はしていません。実行は --apply）: 対象 ${plan.staleEntries.length} 件 + 肥大化ログ ${plan.oversizedLogs.length} 件（削減見込み ${mb} MB）`)
  } else {
    const done = applyLocalHygiene(plan)
    const busyNote = done.skippedBusy ? `（使用中スキップ ${done.skippedBusy} 件）` : ''
    console.log(`.local 整理完了: 古い一時ファイル/ディレクトリ ${done.removed} 件削除、ログ ${done.trimmed} 件切り詰め${busyNote}（約 ${mb} MB 対象）`)
  }
}

module.exports = { PROTECTED_ENTRIES, scanLocalHygiene, applyLocalHygiene }
