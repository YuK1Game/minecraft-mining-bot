'use strict'

// Local predictions only. No file descriptors or other capabilities are
// passed into WebAssembly. Use a short-lived worker to bound the biome search.
const { isMainThread, Worker, workerData, parentPort } = require('node:worker_threads')
const path = require('node:path')
const kind = 'bedrock-stronghold-search'

function compute ({ seed, grid }) {
  const bytes = require('node:fs').readFileSync(path.join(__dirname, 'strongholds.wasm'))
  const deny = () => { throw Error('unsupported model I/O') }
  const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
    wasi_snapshot_preview1: {
      fd_prestat_get: () => 8, // EBADF, no preopened directories
      fd_close: deny, fd_fdstat_get: deny, fd_prestat_dir_name: deny,
      fd_seek: deny, fd_write: deny, proc_exit: deny
    }
  })
  const api = instance.exports
  api._initialize()
  const read = (ptr, index = 0) => {
    if (!ptr) return null
    const [startX, startZ, x, , z] = new Int32Array(api.memory.buffer, ptr + index * 20, 5)
    if (Math.max(Math.abs(x), Math.abs(z)) > 29999984 || Math.hypot(x - startX, z - startZ) > 256) return null
    return { x, z }
  }
  const near = api.predict(seed)
  const villages = [0, 1, 2].map(i => read(near, i)).filter(Boolean)
  const remote = grid.map(p => read(api.grid(seed, p.x, p.z)) ?? p)
  return { villages, remote }
}

if (!isMainThread && workerData?.kind === kind) parentPort.postMessage(compute(workerData))

async function predict (value, grid = []) {
  if (typeof value !== 'bigint' && !Number.isSafeInteger(value) &&
      !(typeof value === 'string' && /^-?\d{1,20}$/.test(value))) return null
  let seed
  try { seed = BigInt.asUintN(64, BigInt(value)) } catch { return null }
  let worker
  try {
    worker = new Worker(__filename, { workerData: { kind, seed, grid }, env: {}, execArgv: [] })
  } catch { return null }
  return new Promise(resolve => {
    const timer = setTimeout(() => finish(null), 3500)
    let done = false
    function finish (sites) {
      if (done) return
      done = true
      clearTimeout(timer)
      worker.terminate().catch(() => {})
      resolve(sites)
    }
    worker.once('message', finish)
    worker.once('error', () => finish(null))
    worker.once('exit', () => finish(null))
  })
}

module.exports = { predict }
