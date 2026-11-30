'use strict'
// シード値からのバイオーム生成（cubiomes 移植）と管理画面のマップ経路。
// 移植は cubiomes の MC 1.20 基準ハッシュ 0x0f8888ab（tests.c, 6ビット・4096シード）と一致を確認済み。
// ここでは同梱の 1.21 Winter Drop 表での値を回帰として固定し、実ワールドで見た地物とも照合する。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createBiomeSource } = require('../scripts/lib/seed-map/biome-source')
const { createTileStore, TILE } = require('../scripts/lib/seed-map/map-tiles')
const { BIOMES } = require('../scripts/lib/seed-map/biome-palette')
const { createMapRoutes, seedValue } = require('../scripts/lib/dashboard-map')

const REALM_SEED = 2554692787878617770n
const hash32 = x => { x >>>= 0; x ^= x >>> 15; x = Math.imul(x, 0xd168aaad) >>> 0; x ^= x >>> 15; x = Math.imul(x, 0xaf723597) >>> 0; x ^= x >>> 15; return x >>> 0 }

test('cubiomes の getRef と同じ手順の4ビットハッシュが固定値に一致する', () => {
  const bits = 4, r = 1 << (bits - 1)
  let h = 0
  for (let x = -r; x < r; x++) {
    for (let z = -r; z < r; z++) {
      const s = (z << bits) ^ x
      const y = (((hash32(s) & 0x7fffffff) % 384) - 64) >> 2
      const id = createBiomeSource(BigInt(s)).biomeAt(x, y, z)
      h = (h ^ hash32(s ^ (id << 2 * bits))) >>> 0
    }
  }
  assert.equal(h.toString(16).padStart(8, '0'), '35598664')
})

test('本拠点付近は実ワールドの地物（アカシア・粗い土・アルマジロ）どおり吹きさらしのサバンナ', () => {
  const source = createBiomeSource(REALM_SEED)
  assert.equal(BIOMES[source.surfaceBiomeAt(15325 >> 2, 11505 >> 2)][0], 'windswept_savanna')
  // 北東の森の開始地点はツタの付いたオークが見えた沼地。
  assert.equal(BIOMES[source.surfaceBiomeAt(15366 >> 2, 11471 >> 2)][0], 'swamp')
})

test('タイルは 64×64 のバイオーム番号で、範囲外は拒否し、同じタイルは使い回す', () => {
  const store = createTileStore({ seed: REALM_SEED.toString(), capacity: 2 })
  const a = store.tile(16, 15, 11)
  assert.equal(a.length, TILE * TILE)
  assert.ok(a.every(id => BIOMES[id]), '既知のバイオームだけ')
  assert.equal(store.tile(16, 15, 11), a)
  assert.throws(() => store.tile(5, 0, 0), RangeError)
  assert.throws(() => store.tile(16, 0.5, 0), RangeError)
  assert.throws(() => store.tile(16, 1e9, 0), RangeError)
})

test('マップ経路は本拠点の位置とタイルを返し、不正な値は 400 にする', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'map-'))
  fs.mkdirSync(path.join(root, '.local'))
  fs.writeFileSync(path.join(root, '.local', 'player-house.json'), JSON.stringify({ origin: { x: 15325, y: 78, z: 11505 }, done: false }))
  const routes = createMapRoutes({ workspaceRoot: root })
  const info = await routes.handle(new URL('http://127.0.0.1:3001/api/map/info'))
  assert.deepEqual(info.body.house, { x: 15325, y: 78, z: 11505, size: 17, done: false })
  assert.equal(info.body.palette[163].name, '吹きさらしのサバンナ')
  const tile = await routes.handle(new URL('http://127.0.0.1:3001/api/map/tile?scale=64&tx=3&tz=2'))
  assert.equal(tile.type, 'binary')
  assert.equal(tile.body.length, TILE * TILE)
  const bad = await routes.handle(new URL('http://127.0.0.1:3001/api/map/tile?scale=64&tx=x&tz=2'))
  assert.equal(bad.status, 400)
  assert.equal(await routes.handle(new URL('http://127.0.0.1:3001/api/map/other')), null)
  const missing = await createMapRoutes({ workspaceRoot: path.join(root, 'none') }).handle(new URL('http://127.0.0.1:3001/api/map/info'))
  assert.equal(missing.body.house, null)
})

test('シード値の差し替えは整数の文字列だけ受け付ける', () => {
  assert.equal(seedValue('123'), '123')
  assert.equal(seedValue(' -42 '), '-42')
  assert.equal(seedValue('abc'), '2554692787878617770')
  assert.equal(seedValue(undefined), '2554692787878617770')
})
