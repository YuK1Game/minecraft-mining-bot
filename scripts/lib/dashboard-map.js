'use strict'
// 管理画面のマップ: シード由来のバイオームタイルと、本拠点（.local/player-house.json）の位置を返す。
const fs = require('node:fs/promises')
const path = require('node:path')
const { createTileStore, TILE, SCALES } = require('./seed-map/map-tiles')
const { biomePalette } = require('./seed-map/biome-palette')

// Bot が start_game で受け取った対象 Realm のシード値。別 Realm では MAP_SEED で差し替える。
const DEFAULT_SEED = '2554692787878617770'
const HOUSE_SIZE = 17

function seedValue (value) {
  return typeof value === 'string' && /^-?\d{1,20}$/.test(value.trim()) ? value.trim() : DEFAULT_SEED
}

async function readHouse (workspaceRoot) {
  try {
    const raw = JSON.parse(await fs.readFile(path.join(workspaceRoot, '.local', 'player-house.json'), 'utf8'))
    const o = raw?.origin
    if (!o || !['x', 'y', 'z'].every(k => Number.isSafeInteger(o[k]))) return null
    return { x: o.x, y: o.y, z: o.z, size: HOUSE_SIZE, done: raw.done === true }
  } catch { return null }
}

function createMapRoutes ({ workspaceRoot, seed = seedValue(process.env.MAP_SEED) } = {}) {
  let store = null
  const tiles = () => (store ||= createTileStore({ seed }))

  // 戻り値 null は担当外の経路。
  async function handle (url) {
    if (url.pathname === '/api/map/info') {
      return { type: 'json', body: { seed, tile: TILE, scales: SCALES, palette: biomePalette(), house: await readHouse(workspaceRoot) } }
    }
    if (url.pathname === '/api/map/tile') {
      const scale = Number(url.searchParams.get('scale'))
      const tx = Number(url.searchParams.get('tx'))
      const tz = Number(url.searchParams.get('tz'))
      try { return { type: 'binary', body: Buffer.from(tiles().tile(scale, tx, tz)) } } catch { return { type: 'json', status: 400, body: { error: 'Invalid map tile' } } }
    }
    return null
  }
  return { handle }
}

module.exports = { createMapRoutes, seedValue }
