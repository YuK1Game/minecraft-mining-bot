'use strict'
// 管理画面のマップ: Bot が受信した地表の記録（.local/world-map、src/host/world-map-store.js）と本拠点の位置を返す。
const fs = require('node:fs/promises')
const path = require('node:path')
const { PALETTE } = require('../../src/common/map-colors')
const { FILE_BYTES, REGION } = require('../../src/host/world-map-store')

const HOUSE_SIZE = 17
const NAME = /^[A-Za-z0-9_-]{1,80}$/
const REGION_FILE = /^r\.(-?\d{1,6})\.(-?\d{1,6})\.bin$/

async function readHouse (workspaceRoot) {
  try {
    const raw = JSON.parse(await fs.readFile(path.join(workspaceRoot, '.local', 'player-house.json'), 'utf8'))
    const o = raw?.origin
    if (!o || !['x', 'y', 'z'].every(k => Number.isSafeInteger(o[k]))) return null
    return { x: o.x, y: o.y, z: o.z, size: HOUSE_SIZE, done: raw.done === true }
  } catch { return null }
}

async function entries (dir) { try { return await fs.readdir(dir, { withFileTypes: true }) } catch { return [] } }

// Returning to a previously recorded surface need not write a new region.
// Only fall back to modification times before any live observation.
async function latestMap (root, current) {
  if (current === null) return null
  let latest = null
  for (const realm of await entries(root)) {
    if (current && realm.name !== current.realm) continue
    if (!realm.isDirectory() || !/^realm-/.test(realm.name) || !NAME.test(realm.name)) continue
    for (const dim of await entries(path.join(root, realm.name))) {
      if (current && dim.name !== current.dimension) continue
      if (!dim.isDirectory() || !NAME.test(dim.name)) continue
      const regions = []
      let newest = 0
      for (const file of await entries(path.join(root, realm.name, dim.name))) {
        const m = file.isFile() && REGION_FILE.exec(file.name)
        if (!m) continue
        const stat = await fs.stat(path.join(root, realm.name, dim.name, file.name)).catch(() => null)
        if (!stat) continue
        regions.push({ rx: Number(m[1]), rz: Number(m[2]), version: Math.floor(stat.mtimeMs) })
        newest = Math.max(newest, stat.mtimeMs)
      }
      if (regions.length && (!latest || newest > latest.newest)) latest = { realm: realm.name, dimension: dim.name, regions, newest }
    }
  }
  if (latest) return { realm: latest.realm, dimension: latest.dimension, regions: latest.regions }
  return current ? { ...current, regions: [] } : null
}

function createMapRoutes ({ workspaceRoot }) {
  const root = path.join(workspaceRoot, '.local', 'world-map')
  let current
  function observe (status) {
    if (status.phase !== 'spawned') return
    const id = status.realm?.id, dimension = status.dimension
    const realm = 'realm-' + id
    current = (typeof id === 'string' && id.length > 0 || Number.isSafeInteger(id)) &&
      NAME.test(realm) && ['overworld', 'nether', 'end'].includes(dimension) ? { realm, dimension } : null
  }
  // 戻り値 null は担当外の経路。
  async function handle (url) {
    if (url.pathname === '/api/map/info') {
      return { type: 'json', body: { region: REGION, palette: PALETTE, house: await readHouse(workspaceRoot), map: await latestMap(root, current) } }
    }
    if (url.pathname === '/api/map/region') {
      const realm = url.searchParams.get('realm'), dimension = url.searchParams.get('dimension')
      const rx = Number(url.searchParams.get('rx')), rz = Number(url.searchParams.get('rz'))
      if (!NAME.test(realm ?? '') || !/^realm-/.test(realm) || !NAME.test(dimension ?? '') || ![rx, rz].every(v => Number.isSafeInteger(v) && Math.abs(v) <= 200000)) return { type: 'json', status: 400, body: { error: 'Invalid map region' } }
      try {
        const data = await fs.readFile(path.join(root, realm, dimension, `r.${rx}.${rz}.bin`))
        if (data.length !== FILE_BYTES) throw new Error('bad size')
        return { type: 'binary', body: data }
      } catch { return { type: 'json', status: 404, body: { error: 'Not found' } } }
    }
    return null
  }
  return { handle, observe }
}

module.exports = { createMapRoutes }
