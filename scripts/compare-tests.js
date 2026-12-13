'use strict'

// Compare the complete legacy suite at the same Node version/dependencies.
// Known baseline failures remain visible. Incomplete evidence cannot pass.
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { spawn, execFileSync } = require('node:child_process')
const { createWriteStream } = require('node:fs')
const { finished } = require('node:stream/promises')
const { parseTap, compareReports, baselineGaps, withRerun, confirmedByRerun, alsoOnBase } = require('./lib/test-report')
const { parseShard, shardFiles, expandTestFiles, settingsOf, settingsKey, readStored, writeStored, prune } = require('./lib/suite-store')
const root = path.resolve(__dirname, '..')
// Both runs use the same settings, so the comparison stays like for like.
const CONCURRENCY = Math.max(2, Math.min(8, os.availableParallelism()))
const SUITE_LIMIT_MS = 25 * 60 * 1000
// SUITE_SHARD=k/n runs the k-th of n parts of the suite (CI runs the parts on
// separate machines). SUITE_REPORT_DIR keeps the report of a commit so the
// base is not run again on the next push ('none' turns that off).
const SHARD = parseShard(process.env.SUITE_SHARD)
const STORE = process.env.SUITE_REPORT_DIR === 'none' ? null : path.resolve(root, process.env.SUITE_REPORT_DIR || path.join('test-results', 'suite-reports'))
const SETTINGS = settingsOf({ concurrency: CONCURRENCY, shard: SHARD, directory: root })
// 2026-11-15: a run on CI ended normally but its report had no totals (the
// forced exit after the last test can cut the reporter's final output). Such
// a run says nothing, so it is repeated once before the comparison gives up.
// 2026-11-18: the cut is the forced exit dropping what is still in a pipe;
// lib/blocking-output.js closes it for the runner and for every test file.
const BLOCKING_OUTPUT = path.join(__dirname, 'lib', 'blocking-output.js')
// NODE_OPTIONS reaches the runner and the test file processes it starts.
const nodeOptions = () => [process.env.NODE_OPTIONS, `--require="${BLOCKING_OUTPUT.split(path.sep).join('/')}"`].filter(Boolean).join(' ')
async function runSuite (directory, filename, files = []) {
  // TAP starts carry no file name, so retry exactly this shard/file set.
  // Keep the first TAP for the existing test-results artifact. No result
  // from either side (including a confirmation run) may enter the cache or
  // the comparison while any started test remains unresolved.
  try { return await runSuiteOnce(directory, filename, files) } catch (error) {
    if (error?.code !== 'INCOMPLETE_TAP') throw error
    console.warn(`${path.basename(filename)}: ${error.message}; running the same tests once more`)
    await fs.rename(filename, filename + '.incomplete')
    return runSuiteOnce(directory, filename, files, error.expected)
  }
}
async function runSuiteOnce (directory, filename, files = [], expected = []) {
  // Without files Node would look for tests by its own rules; the comparison always names them.
  if (!files.length) throw new Error(`No test files to run in ${directory}`)
  const output = createWriteStream(filename, { flags: 'w' })
  // Failed legacy tests can leave intervals/polling alive. Preserve their
  // reported failures and timeouts, then exit after all test results exist.
  const child = spawn(process.execPath, ['--test', '--test-force-exit', `--test-concurrency=${CONCURRENCY}`, '--test-timeout=30000', '--test-reporter=tap', ...files], { cwd: directory, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_OPTIONS: nodeOptions() } })
  child.stdout.pipe(output, { end: false }); child.stderr.pipe(output, { end: false })
  let expired = false
  const timeout = setTimeout(() => { expired = true; child.kill('SIGTERM') }, SUITE_LIMIT_MS)
  let code
  try { code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (value, signal) => signal ? reject(new Error(`Test suite terminated: ${signal}`)) : resolve(value)) }) } finally { clearTimeout(timeout); output.end(); await finished(output) }
  // The suite outgrew the earlier 12-minute cap (2026-11-14): the kill left a
  // report without totals and every run failed as "incomplete". Say so plainly.
  if (expired) throw new Error(`Test suite did not finish within ${SUITE_LIMIT_MS / 60000} minutes (concurrency ${CONCURRENCY}); no comparison was made`)
  if (![0, 1].includes(code)) throw new Error(`Test process failed unexpectedly (${code})`)
  const report = parseTap(await fs.readFile(filename, 'utf8'), { root: directory, expected })
  if (report.unreported.length) {
    const error = new Error(`Test report is incomplete (${path.basename(filename)}): ${report.unreported.length} missing result(s): ${report.unreported.slice(0, 10).join(' | ')}`)
    error.code = 'INCOMPLETE_TAP'
    error.expected = [...report.reported, ...report.unreported]
    throw error
  }
  if (code !== 0 && report.failures.length === 0) throw new Error(`Test process failed without an attributable test failure (${code})`)
  return report
}
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
async function main () {
  const supplied = process.argv[2] || process.env.CI_BASE_SHA
  const ref = supplied && /^[0-9a-f]{40}$/i.test(supplied) && !/^0+$/.test(supplied) ? supplied : git('merge-base', 'HEAD', 'origin/main')
  const base = git('rev-parse', '--verify', `${ref}^{commit}`)
  // The current tree is a commit only when nothing tracked differs from HEAD.
  const head = git('status', '--porcelain', '--untracked-files=no') === '' ? git('rev-parse', '--verify', 'HEAD^{commit}') : null
  const reports = path.resolve(root, 'test-results')
  await fs.mkdir(reports, { recursive: true })
  // Reports of an earlier comparison are not left beside this one's.
  for (const name of ['baseline.tap', 'current.tap', 'baseline-rerun.tap', 'current-rerun.tap', 'baseline-alone.tap', 'comparison.json']) {
    await fs.rm(path.join(reports, name), { force: true })
    if (name.endsWith('.tap')) await fs.rm(path.join(reports, name + '.incomplete'), { force: true })
  }
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'minecraft-baseline-'))
  const worktree = path.join(temporary, 'repo')
  let attached = false
  // The base commit is checked out only when it has to run: no kept report, or a file of it runs again.
  const baseTree = async () => {
    if (attached) return worktree
    execFileSync('git', ['worktree', 'add', '--detach', worktree, base], { cwd: root, stdio: 'inherit' }); attached = true
    await fs.symlink(path.join(root, 'node_modules'), path.join(worktree, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
    return worktree
  }
  try {
    console.log(`Full suite baseline: ${base}; Node ${process.version}; part ${SETTINGS.shard}; concurrency ${CONCURRENCY}`)
    const kept = readStored(STORE, base, SETTINGS)
    let baseline = kept?.report
    if (kept) console.log(`The base commit's report was kept from an earlier run (${kept.savedAt ?? 'time unknown'}); the base is not run again`)
    else {
      const directory = await baseTree()
      baseline = await runSuite(directory, path.join(reports, 'baseline.tap'), shardFiles(directory, SHARD))
      if (writeStored(STORE, base, SETTINGS, baseline)) console.log(`Kept the base commit's report in ${path.relative(root, STORE)}`)
    }
    const current = await runSuite(root, path.join(reports, 'current.tap'), shardFiles(root, SHARD))
    if (head && writeStored(STORE, head, SETTINGS, current)) console.log(`Kept this commit's report (${head}) for the comparisons based on it`)
    prune(STORE, [base, head])
    // 2026-11-14: a baseline test file ended early, eight of its long-failing
    // tests had no result, and the same failures in the current run were
    // counted as new. A file with such a gap is run once more on the baseline
    // alone; a file the baseline does not have keeps its failures as new.
    const gaps = baselineGaps(baseline, compareReports(baseline, current).introduced)
    if (gaps.length) await baseTree()
    const rerunFiles = expandTestFiles(worktree, gaps)
    if (rerunFiles.length) {
      console.warn(`Baseline recorded no result for tests in ${rerunFiles.length} file(s); running them again on the baseline: ${rerunFiles.join(', ')}`)
      baseline = withRerun(baseline, await runSuite(worktree, path.join(reports, 'baseline-rerun.tap'), rerunFiles), rerunFiles)
    }
    const comparison = { base, node: process.version, shard: SETTINGS.shard, baselineFrom: kept ? 'kept report' : 'run', ...compareReports(baseline, current), baselineRerunFiles: rerunFiles, currentUnreported: current.unreported, passedWhenRunAgain: [], failsOnBaseAlone: [] }
    // 2026-11-15: one timing-sensitive test failed under four workers in the
    // current run only and turned the gate red; it passes when run alone. A
    // new failure is confirmed by running its file once more on the current
    // code: a test that fails again, or has no result there, stays new.
    const suspectFiles = expandTestFiles(root, comparison.introduced.map(item => item.file).filter(file => /^test\/.+\.[cm]?js$/.test(file)))
    if (suspectFiles.length) {
      console.warn(`Running ${suspectFiles.length} file(s) with new failures once more on the current code: ${suspectFiles.join(', ')}`)
      const settled = confirmedByRerun(comparison.introduced, await runSuite(root, path.join(reports, 'current-rerun.tap'), suspectFiles))
      comparison.introduced = settled.confirmed; comparison.passedWhenRunAgain = settled.passed
    }
    // 2026-11-18: a test that fails on the base whenever its file runs alone
    // was recorded as passing in the base's whole-suite run (under four
    // workers its operation ran out of time before the step the test looks
    // at, test/runtime-learning-shore-executor.test.js "uid change ..."), so
    // the failure of the current code, alone and twice, was counted as new.
    // The two sides are settled the same way: a failure that is still new
    // after the second run is new only when its file, run alone on the base
    // commit, does not fail the same way.
    const baseFiles = comparison.introduced.length ? expandTestFiles(await baseTree(), [...new Set(comparison.introduced.map(item => item.file).filter(file => /^test\/.+\.[cm]?js$/.test(file)))]) : []
    if (baseFiles.length) {
      console.warn(`Running ${baseFiles.length} file(s) with new failures alone on the base commit: ${baseFiles.join(', ')}`)
      const settled = alsoOnBase(comparison.introduced, await runSuite(worktree, path.join(reports, 'baseline-alone.tap'), baseFiles))
      comparison.introduced = settled.introduced; comparison.failsOnBaseAlone = settled.onBase
      if (settled.onBase.length) console.warn(`${settled.onBase.length} failure(s) are also on the base commit when the file runs alone; they are not counted as new: ${settled.onBase.map(item => `${item.file}: ${item.name}`).join(' | ')}`)
    }
    await fs.writeFile(path.join(reports, 'comparison.json'), JSON.stringify(comparison, null, 2) + '\n')
    console.log(JSON.stringify(comparison, null, 2))
    if (baseline.failures.length) console.warn(`Known baseline failures: ${baseline.failures.length}. A green regression comparison is NOT a fully passing legacy suite.`)
    if (comparison.introduced.length) process.exitCode = 1
  } finally {
    // Unlink the node_modules junction first: on Windows a recursive removal
    // of the temporary worktree followed it and emptied the real node_modules
    // (2026-11-09). Only the link is removed, never its target.
    await fs.unlink(path.join(worktree, 'node_modules')).catch(() => {})
    if (attached) execFileSync('git', ['worktree', 'remove', '--force', worktree], { cwd: root, stdio: 'inherit' })
    await fs.rm(temporary, { recursive: true, force: true })
  }
}
if (require.main === module) {
  // Actions uses the same identity as readStored, including this runner's
  // exact Node version and concurrency. This mode runs no tests or Git commands.
  if (process.argv[2] === '--cache-key') console.log(`key=${settingsKey(SETTINGS)}`)
  else main().catch(error => { console.error(error.stack); process.exitCode = 1 })
}
module.exports = { runSuite, nodeOptions }
