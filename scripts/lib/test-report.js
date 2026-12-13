'use strict'

const path = require('node:path')
// TAP reports may be read on a different OS from the one that produced them.
// Never resolve an already absolute POSIX root through Windows' current drive.
function normalize (text, root) {
  let value = String(text ?? '').replaceAll('\\', '/')
  if (!root) return value
  const supplied = String(root).replaceAll('\\', '/')
  const windows = /^[A-Za-z]:\//.test(supplied) || supplied.startsWith('//')
  const absolute = windows
    ? path.win32.normalize(String(root)).replaceAll('\\', '/')
    : path.posix.isAbsolute(supplied) ? path.posix.normalize(supplied) : path.resolve(root).replaceAll('\\', '/')
  // Node's TAP diagnostic formatter can double the slashes of a Windows path.
  // Normalize just known checkout prefixes; do not alter unrelated paths/URLs.
  const prefix = absolute.replace(/\/$/, '') + '/'
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = windows ? escaped.replaceAll('/', '/+') : escaped
  value = value.replace(new RegExp(pattern, windows ? 'gi' : 'g'), '')
  // Relative Windows source locations also contain doubled separators.
  if (windows && /^(?:test|src|scripts)\//.test(value)) value = value.replace(/\/+/g, '/')
  return value
}
function parseTap (text, { root = '', expected = [] } = {}) {
  const lines = text.split(/\r?\n/), failures = []
  // A test file whose process ends early can leave starts with no results.
  // Node's TAP reporter nests children by four spaces. Track the parent path
  // so a sibling suite's identically named child cannot fill that gap.
  const started = new Map(), reported = new Map(), parents = []
  const bump = (map, name) => map.set(name, (map.get(name) ?? 0) + 1)
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const begin = /^((?:    )*)# Subtest: (.*)$/.exec(line)
    const result = begin ? null : /^((?:    )*)(ok|not ok) \d+ - (.*?)( # (?:SKIP|TODO)\b.*)?$/.exec(line)
    if (!begin && !result) continue
    const indent = (begin ?? result)[1].length
    const depth = indent / 4
    if (depth > parents.length) continue // e.g. a TAP excerpt in YAML diagnostics
    parents.length = depth
    const label = normalize(begin ? begin[2] : result[3], root)
    const name = depth ? JSON.stringify([...parents, label]) : label
    if (begin) {
      bump(started, name)
      parents.push(label)
      continue
    }
    bump(reported, name)
    if (result[2] !== 'not ok' || result[4]) continue
    const detail = []
    for (let next = index + 1; next < lines.length; next++) {
      if (new RegExp(`^\\s{0,${indent}}(?:ok |not ok |# Subtest:|1\\.\\.)`).test(lines[next])) break
      detail.push(lines[next])
      if (lines[next].trim() === '...') break
    }
    const field = key => {
      const line = detail.find(line => line.trimStart().startsWith(`${key}: `))
      let value = line?.trim().slice(key.length + 2) ?? ''
      if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1).replaceAll("''", "'")
      if (value.startsWith('"') && value.endsWith('"')) { try { value = JSON.parse(value) } catch {} }
      return normalize(value, root)
    }
    const file = (field('location').replace(/:\d+(?::\d+)?$/, '') || (/^test\/.+\.[cm]?js$/.test(name) ? name : 'unknown'))
    const failureType = field('failureType'), code = field('code')
    failures.push({ name, file, failureType, code, key: JSON.stringify([file, name, failureType, code]) })
  }
  // A retry cannot pass by omitting the original test altogether. Keep the
  // multiplicity too: one result cannot settle two starts with the same name.
  const required = new Map()
  for (const name of expected) bump(required, name)
  for (const [name, count] of started) required.set(name, Math.max(count, required.get(name) ?? 0))
  const unreported = []
  for (const [name, count] of required) {
    for (let n = reported.get(name) ?? 0; n < count; n++) unreported.push(name)
  }
  const counts = {}
  for (const line of lines) {
    const match = /^# (tests|pass|fail|cancelled|skipped|todo) (\d+)\s*$/.exec(line)
    if (match) counts[match[1]] = Number(match[2])
  }
  if (!Number.isSafeInteger(counts.tests) || !Number.isSafeInteger(counts.fail) || !Number.isSafeInteger(counts.pass) || !/^1\.\.\d+\s*$/m.test(text)) {
    throw Object.assign(new Error('Test report is incomplete; baseline comparison is not valid'), {
      code: 'INCOMPLETE_TAP', expected: [...required].flatMap(([name, count]) => Array(count).fill(name))
    })
  }
  return { counts, failures, unreported, reported: [...reported].flatMap(([name, count]) => Array(count).fill(name)) }
}
function compareReports (baseline, current) {
  const allowance = new Map()
  for (const item of baseline.failures) allowance.set(item.key, (allowance.get(item.key) ?? 0) + 1)
  const introduced = []
  for (const item of current.failures) {
    const count = allowance.get(item.key) ?? 0
    if (count) allowance.set(item.key, count - 1)
    else introduced.push(item)
  }
  return { baseline: baseline.counts, current: current.counts, introduced, removedFailureCount: [...allowance.values()].reduce((sum, count) => sum + count, 0) }
}
// Files of new failures for which the baseline run recorded no result at all
// (neither pass nor failure). When a baseline test file ends early, every test
// after that point is missing; the baseline is silent about them, so those
// files need another baseline run before a failure there can be called new.
function baselineGaps (baseline, introduced) {
  const known = new Set(baseline.reported ?? [])
  return [...new Set(introduced.filter(item => !known.has(item.name) && /^test\/.+\.[cm]?js$/.test(item.file)).map(item => item.file))].sort()
}
// Adds the failures of a second run of some files to a report of the whole suite.
function withRerun (report, rerun, files) {
  const again = new Set(files)
  return { ...report, failures: [...report.failures.filter(item => !again.has(item.file)), ...rerun.failures] }
}
// Splits new failures by a second run of their files on the current code. Only
// a test that has a result there and did not fail is taken off the list; one
// that fails again, or has no result in the second run, stays a new failure.
function confirmedByRerun (introduced, rerun) {
  const ran = new Set(rerun.reported ?? []), failed = new Set(rerun.failures.map(item => JSON.stringify([item.file, item.name])))
  const confirmed = [], passed = []
  for (const item of introduced) (ran.has(item.name) && !failed.has(JSON.stringify([item.file, item.name])) ? passed : confirmed).push(item)
  return { confirmed, passed }
}
// Splits confirmed new failures by a run of their files alone on the base
// commit. One that fails there the same way (same file, name, kind and code)
// is a failure the base has; only the rest are new. A file the base does not
// have reports nothing there, so its failures stay new.
function alsoOnBase (confirmed, baseAlone) {
  const allowance = new Map()
  for (const item of baseAlone.failures) allowance.set(item.key, (allowance.get(item.key) ?? 0) + 1)
  const introduced = [], onBase = []
  for (const item of confirmed) {
    const count = allowance.get(item.key) ?? 0
    if (count) { allowance.set(item.key, count - 1); onBase.push(item) } else introduced.push(item)
  }
  return { introduced, onBase }
}
module.exports = { parseTap, compareReports, baselineGaps, withRerun, confirmedByRerun, alsoOnBase }
