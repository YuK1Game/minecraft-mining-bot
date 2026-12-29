'use strict'
// 地図アイテム風のマップ: 受信した地表だけを記録・保存し、管理画面から読む。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { colorOf, WATER } = require('../src/common/map-colors')
const { createWorldMapStore, decodeRegion } = require('../src/host/world-map-store')
const { createWorldMapRecorder } = require('../src/host/world-map-recorder')
const { createMapRoutes } = require('../scripts/lib/dashboard-map')

test('the map draws all hostile types in red, the Bot in green and the selected chest as an orange square', async () => {
  const circles = [], squares = [], events = {}
  let frame, point
  const ctx = {
    setTransform () {}, beginPath () {}, stroke () {}, strokeRect () {},
    arc (x, z, radius) { point = [x, z, radius] },
    fill () { circles.push([...point, this.fillStyle]) },
    fillRect (x, z, w, h) { squares.push([x, z, w, h, this.fillStyle]) }
  }
  const element = () => ({
    clientWidth: 200, clientHeight: 120, getContext: () => ctx,
    append () {}, before () {}, setAttribute () {}, addEventListener () {}
  })
  const status = { online: true, position: { x: 0, z: 0 },
    hostiles: ['creeper', 'skeleton', 'unknown'].map((type, i) => ({ type, x: 10 + i * 10, z: 10 })) }
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname, '../dashboard/map.js'), 'utf8'), {
    document: { querySelector: element, createElement: element },
    window: { addEventListener: (name, cb) => { events[name] = cb } },
    ResizeObserver: class { observe () {} }, setInterval () {},
    requestAnimationFrame: cb => { frame = cb; return 1 },
    fetch: async url => ({ ok: true, json: async () => url === '/api/status' ? status : { region: 128, map: { dimension: 'overworld', regions: [] } } })
  })
  await new Promise(resolve => setImmediate(resolve))
  events['dashboard:chest-selected']({ detail: { position: { x: -20, z: 0 } } })
  frame()
  assert.deepEqual(circles, [[110, 70, 4, '#ff3434'], [120, 70, 4, '#ff3434'], [130, 70, 4, '#ff3434'], [100, 60, 5, '#18d657']])
  assert.deepEqual(squares.at(-1), [75.5, 55.5, 10, 10, '#f5a623'])
})

// 受信済みの区画だけを返す模擬ワールド。blocks は "x,y,z" → 名前、known は受信済み区画 "sx,sy,sz"。
function fakeWorld () {
  const blocks = new Map(), known = new Set(), listeners = new Set()
  return {
    blocks, known,
    dimension: () => 'overworld',
    onTerrain: fn => { listeners.add(fn); return () => listeners.delete(fn) },
    emit: event => { for (const fn of listeners) fn(event) },
    getBlock (x, y, z) {
      if (!known.has(`${Math.floor(x / 16)},${Math.floor(y / 16)},${Math.floor(z / 16)}`)) return { known: false }
      return { known: true, name: blocks.get(`${x},${y},${z}`) ?? 'minecraft:air' }
    }
  }
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'world-map-'))
const heightmap = fn => Array.from({ length: 16 }, (_, lz) => Array.from({ length: 16 }, (_, lx) => fn(lx, lz)))

test('色分けは地図アイテムに倣い、写らないブロックは 0', () => {
  assert.equal(colorOf('minecraft:grass_block'), 1)
  assert.equal(colorOf('minecraft:water'), WATER)
  assert.equal(colorOf('minecraft:oak_leaves'), 7)
  assert.equal(colorOf('minecraft:acacia_log'), 15)
  assert.equal(colorOf('minecraft:red_wool'), 28)
  assert.equal(colorOf('minecraft:torch'), 0)
  assert.equal(colorOf('minecraft:air'), 0)
})

test('高さマップが示す列の地表だけを記録し、並びの向きは受信ブロックで決める', () => {
  const world = fakeWorld(), root = tmp()
  const store = createWorldMapStore({ root })
  // 区画 (0,4,0) = y 64..79。地表は x に応じて高さが変わる（向きの取り違えを見分けるため）。
  world.known.add('0,4,0'); world.known.add('0,5,0')
  const top = (lx) => 66 + (lx % 5)
  for (let lx = 0; lx < 16; lx++) for (let lz = 0; lz < 16; lz++) {
    for (let y = 64; y <= top(lx); y++) world.blocks.set(`${lx},${y},${lz}`, y === top(lx) ? 'minecraft:grass_block' : 'minecraft:dirt')
  }
  // 未受信の区画の列（x=0..15, z=16..）は来ない。
  const recorder = createWorldMapRecorder({ world, store, realmId: () => '42', flushMs: 0, schedule: () => {} })
  // サーバーの高さマップ: [z][x] 並びで「最上段+1」（y 基準は区画の底）。
  world.emit({ kind: 'subchunk', x: 0, y: 4, z: 0, heightmapType: 'has_data', heightmap: heightmap((lx) => top(lx) + 1 - 64) })
  world.emit({ kind: 'subchunk', x: 0, y: 3, z: 0, heightmapType: 'too_high', heightmap: null })
  recorder.drain()
  for (const lx of [0, 4, 9]) assert.deepEqual(store.get('42', 'overworld', lx, 7), { color: 1, height: top(lx), depth: 0 })
  assert.equal(store.get('42', 'overworld', 0, 20), null)
  assert.equal(recorder.flush(), 1)
  const region = decodeRegion(fs.readFileSync(path.join(root, 'realm-42', 'overworld', 'r.0.0.bin')))
  assert.equal(region.color[(7 << 8) | 4], 1)
  assert.equal(region.height[(7 << 8) | 4], top(4))
  recorder.stop()
})

test('水は水面の色と水深を記録し、記録済みの列はブロックの設置で引き直す', () => {
  const world = fakeWorld(), store = createWorldMapStore({ root: tmp() })
  world.known.add('0,3,0'); world.known.add('0,4,0')
  for (let lx = 0; lx < 16; lx++) for (let lz = 0; lz < 16; lz++) {
    world.blocks.set(`${lx},58,${lz}`, 'minecraft:sand')
    for (let y = 59; y <= 62; y++) world.blocks.set(`${lx},${y},${lz}`, 'minecraft:water')
  }
  const recorder = createWorldMapRecorder({ world, store, realmId: () => 'r', flushMs: 0, schedule: () => {} })
  // 高さマップが水を数えず砂を指していても、空気まで上へたどって水面を地表にする。
  world.emit({ kind: 'subchunk', x: 0, y: 3, z: 0, heightmapType: 'has_data', heightmap: heightmap(() => 58 + 1 - 48) })
  recorder.drain()
  assert.deepEqual(store.get('r', 'overworld', 5, 5), { color: WATER, height: 62, depth: 4 })
  world.blocks.set('5,63,5', 'minecraft:oak_planks')
  world.emit({ kind: 'block', position: { x: 5, y: 63, z: 5 } })
  world.emit({ kind: 'block', position: { x: 6, y: 40, z: 6 } }) // 地表より下の変化は無視
  recorder.drain()
  assert.deepEqual(store.get('r', 'overworld', 5, 5), { color: 13, height: 63, depth: 0 })
  assert.equal(store.get('r', 'overworld', 6, 6).height, 62)
  recorder.stop()
})

test('Realm が未確定のあいだは記録しない', () => {
  const world = fakeWorld(), store = createWorldMapStore({ root: tmp() })
  const recorder = createWorldMapRecorder({ world, store, realmId: () => null, flushMs: 0, schedule: () => {} })
  world.emit({ kind: 'subchunk', x: 0, y: 4, z: 0, heightmapType: 'has_data', heightmap: heightmap(() => 3) })
  assert.equal(recorder.pending(), 0)
  recorder.stop()
})

test('管理画面は最新の Realm・次元の区画一覧と区画データ、本拠点を返す', async () => {
  const root = tmp()
  const store = createWorldMapStore({ root: path.join(root, '.local', 'world-map') })
  store.set('7', 'overworld', -5, 300, { color: 1, height: 70 })
  store.flush()
  fs.writeFileSync(path.join(root, '.local', 'player-house.json'), JSON.stringify({ origin: { x: 15325, y: 78, z: 11505 } }))
  const routes = createMapRoutes({ workspaceRoot: root })
  const info = (await routes.handle(new URL('http://127.0.0.1:3001/api/map/info'))).body
  assert.equal(info.map.realm, 'realm-7')
  assert.equal(info.map.dimension, 'overworld')
  assert.deepEqual(info.map.regions.map(r => [r.rx, r.rz]), [[-1, 1]])
  assert.equal(info.house.size, 17)
  assert.equal(info.palette[1], '#7fb238')
  const region = await routes.handle(new URL('http://127.0.0.1:3001/api/map/region?realm=realm-7&dimension=overworld&rx=-1&rz=1'))
  assert.equal(region.type, 'binary')
  assert.equal(decodeRegion(region.body).height[((300 & 255) << 8) | (-5 & 255)], 70)
  assert.equal((await routes.handle(new URL('http://127.0.0.1:3001/api/map/region?realm=..&dimension=overworld&rx=0&rz=0'))).status, 400)
  assert.equal((await routes.handle(new URL('http://127.0.0.1:3001/api/map/region?realm=realm-7&dimension=overworld&rx=3&rz=0'))).status, 404)
  assert.equal(await routes.handle(new URL('http://127.0.0.1:3001/api/map/other')), null)
})

test('敵の位置は種類と座標だけを最大64体まで管理画面へ渡す', () => {
  const { hostileMarks } = require('../scripts/lib/dashboard-hostiles')
  const { sanitizeStatus } = require('../scripts/lib/dashboard-state')
  const list = [{ entityType: 'minecraft:creeper', position: { x: 1.5, y: 70, z: -3 }, runtimeId: '9' }, { entityType: 'minecraft:zombie', position: null }, ...Array.from({ length: 80 }, (_, i) => ({ entityType: 'minecraft:zombie', position: { x: i, y: 64, z: 0 } }))]
  const marks = hostileMarks(list)
  assert.equal(marks.length, 64)
  assert.deepEqual(marks[0], { type: 'creeper', x: 1.5, y: 70, z: -3 })
  assert.deepEqual(hostileMarks('x'), [])
  assert.deepEqual(sanitizeStatus({ phase: 'spawned', health: 20, mapHostiles: list.slice(0, 1) }).hostiles, [{ type: 'creeper', x: 1.5, y: 70, z: -3 }])
  // 管理画面の /api/status は保存形を sanitizeCachedStatus で再検査して返すため、そこでも敵が残ること。
  const { sanitizeCachedStatus } = require('../scripts/lib/dashboard-state')
  const live = sanitizeStatus({ phase: 'spawned', health: 20, mapHostiles: list.slice(0, 1) }, { observedAt: '2026-11-30T14:40:00.000Z' })
  assert.deepEqual(sanitizeCachedStatus(live, { apiAvailable: true }).hostiles, [{ type: 'creeper', x: 1.5, y: 70, z: -3 }])
  assert.deepEqual(sanitizeCachedStatus(live, { apiAvailable: false }).hostiles, [])
})

test('受信したオーバーワールドの時計だけを、受信時刻つきで管理画面へ渡す', () => {
  const { overworldClock } = require('../src/runtime/world-clock')
  const { clockMark } = require('../scripts/lib/dashboard-world-clock')
  const { sanitizeStatus } = require('../scripts/lib/dashboard-state')
  const at = '2026-11-30T16:00:00.000Z'
  const shared = { worldClocks: { 1: { name: 'minecraft:overworld', source: 'server_sync_world_clocks', time: 13500, paused: false, observedAt: at } } }
  assert.deepEqual(overworldClock(shared, 'nether'), { time: 13500, paused: false, observedAt: at, source: 'server_sync_world_clocks' })
  assert.deepEqual(overworldClock({ worldTime: { ticks: 100, source: 'server_set_time', observedAt: at } }, 'overworld').time, 100)
  assert.equal(overworldClock({ worldTime: { ticks: 100, source: 'server_set_time' } }, 'nether'), null)
  assert.equal(overworldClock({}, 'overworld'), null)
  assert.equal(clockMark({ time: 5 }), null)
  assert.deepEqual(sanitizeStatus({ phase: 'spawned', health: 20, worldClock: overworldClock(shared, 'overworld') }).worldClock, { time: 13500, paused: false, observedAt: at })
})
