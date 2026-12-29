/* World map (player mode), map-item style: only the surface the Bot has received is drawn.
   Wheel zooms, drag pans, double-click follows the Bot again. */
(() => {
  'use strict'
  const grid = document.querySelector('.workspace-grid'), side = document.querySelector('.work-sidebar')
  if (!grid || !side) return
  const element = (tag, cls, text) => { const el = document.createElement(tag); if (cls) el.className = cls; if (text != null) el.textContent = text; return el }

  const panel = element('section', 'panel map-panel section')
  panel.id = 'map'; panel.setAttribute('aria-labelledby', 'map-heading')
  const title = element('div', 'panel-title')
  const icon = element('span', 'title-icon', '🗺'); icon.setAttribute('aria-hidden', 'true')
  const heading = element('h2', '', 'マップ'); heading.id = 'map-heading'
  const where = element('span', 'chip map-where', '—'); where.title = '記録している次元と、受信したゲーム内の時刻'
  const scaleLabel = element('span', 'map-scale mono', '')
  title.append(icon, heading, where, scaleLabel)
  const view = element('div', 'map-view')
  const canvas = element('canvas', 'map-canvas')
  canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', 'Botが受け取った地形の地図。緑の丸はBot、赤い丸は敵、オレンジの四角は選択中のチェスト、青い枠は本拠点。')
  view.append(canvas)
  panel.append(title, view)
  side.before(panel)

  const DIMENSIONS = { overworld: '地上', nether: 'ネザー', end: 'エンド' }
  const ZOOMS = [8, 4, 2, 1, 0.5, 0.25, 0.125] // screen pixels per block
  const SHADE = [180, 220, 255] // lower / level / higher than the block to the north
  let info = null, zoom = 3, center = null, follow = true, bot = null, hostiles = [], clock = null
  let pin = null // the chest open in the chest panel (chests.js)
  const MOBS = { zombie: 'ゾンビ', husk: 'ハスク', drowned: 'ドラウンド', zombie_villager: '村人ゾンビ', skeleton: 'スケルトン', stray: 'ストレイ', bogged: 'ボグド', creeper: 'クリーパー', spider: 'クモ', cave_spider: '洞窟グモ', enderman: 'エンダーマン', witch: 'ウィッチ', slime: 'スライム', phantom: 'ファントム', pillager: 'ピリジャー', vindicator: 'ヴィンディケーター', silverfish: 'シルバーフィッシュ', breeze: 'ブリーズ', blaze: 'ブレイズ', ghast: 'ガスト', magma_cube: 'マグマキューブ', piglin_brute: 'ピグリンブルート', hoglin: 'ホグリン', wither_skeleton: 'ウィザースケルトン', guardian: 'ガーディアン', ender_dragon: 'エンダードラゴン', shulker: 'シュルカー' }
  const mobName = type => MOBS[type] ?? type
  // Received overworld clock → time of day (0 = 6:00, 6000 = noon, 13000 = night falls, 23000 = dawn).
  function dayTime () {
    if (!clock) return null
    const elapsed = clock.paused ? 0 : Math.max(0, Date.now() - Date.parse(clock.observedAt)) / 50
    return (((clock.time + Math.floor(elapsed)) % 24000) + 24000) % 24000
  }
  function dayPhase (t) {
    if (t == null) return null
    const hours = Math.floor((t / 1000 + 6) % 24), minutes = Math.floor((t % 1000) * 0.06)
    const clockText = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
    if (t < 12000) return { label: `☀ 昼 ${clockText}`, dark: 0 }
    if (t < 13000) return { label: `🌇 夕方 ${clockText}`, dark: (t - 12000) / 1000 }
    if (t < 23000) return { label: `🌙 夜 ${clockText}`, dark: 1 }
    return { label: `🌅 明け方 ${clockText}`, dark: (24000 - t) / 1000 }
  }
  const regions = new Map() // `${rx},${rz}` → { version, canvas, height, color }
  let loading = new Set()
  let frame = 0

  const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))

  function paint (buffer) {
    const size = info.region, cells = size * size, bytes = new Uint8Array(buffer)
    const view = new DataView(buffer)
    const color = bytes.subarray(4, 4 + cells), depth = bytes.subarray(4 + cells * 3, 4 + cells * 4)
    const height = new Int16Array(cells)
    for (let i = 0; i < cells; i++) height[i] = view.getInt16(4 + cells + i * 2, true)
    const c = document.createElement('canvas'); c.width = c.height = size
    const ctx = c.getContext('2d'), img = ctx.createImageData(size, size), palette = info.palette.map(h => h && rgb(h))
    for (let i = 0; i < cells; i++) {
      const base = palette[color[i]]
      if (!base) continue
      let shade
      if (depth[i]) shade = depth[i] <= 2 ? 255 : depth[i] <= 6 ? 220 : 180
      else {
        const north = i >= size && color[i - size] ? height[i - size] : height[i]
        shade = SHADE[Math.sign(height[i] - north) + 1]
      }
      for (let k = 0; k < 3; k++) img.data[i * 4 + k] = Math.floor(base[k] * shade / 255)
      img.data[i * 4 + 3] = 255
    }
    ctx.putImageData(img, 0, 0)
    return { canvas: c, height, color }
  }

  // The controls can receive a dimension change before the next surface
  // is written or indexed. Only request visible, previously saved regions
  // of the actual Realm, and discard pending images from the old view.
  let liveMap = null
  window.addEventListener('dashboard-control-live', event => {
    const live = event.detail, id = live?.realm?.id, dimension = live?.dimension
    if (!live?.ready || !['overworld', 'nether', 'end'].includes(dimension) ||
        !['string', 'number'].includes(typeof id) || !/^[A-Za-z0-9_-]{1,74}$/.test(String(id))) return
    liveMap = { realm: 'realm-' + id, dimension }
  })
  function visibleRegions (x0, z0, w, h, ppb, size) {
    const map = info.map
    if (!map) return []
    if (map.regions) return map.regions
    if (!Number.isSafeInteger(size) || size < 1) return []
    const list = []
    const lastX = Math.floor((x0 + w / ppb) / size), lastZ = Math.floor((z0 + h / ppb) / size)
    for (let rx = Math.floor(x0 / size); rx <= lastX; rx++) {
      for (let rz = Math.floor(z0 / size); rz <= lastZ; rz++) list.push({ rx, rz, version: 0 })
    }
    const range = r => Math.hypot(r.rx + 0.5 - center.x / size, r.rz + 0.5 - center.z / size)
    return list.sort((a, b) => range(a) - range(b))
  }

  function load (r) {
    const key = `${r.rx},${r.rz}`, have = regions.get(key)
    if (have?.version === r.version || loading.has(key) || !r.version && loading.size >= 4) return
    const pending = loading
    pending.add(key)
    const map = info.map
    fetch(`/api/map/region?realm=${encodeURIComponent(map.realm)}&dimension=${encodeURIComponent(map.dimension)}&rx=${r.rx}&rz=${r.rz}`, { cache: 'no-store' })
      .then(res => {
        if (res.ok) return res.arrayBuffer()
        if (res.status === 404 && pending === loading && !r.version) regions.set(key, { version: 0 })
        return null
      })
      .then(buffer => {
        if (pending !== loading || !buffer) return
        regions.set(key, { version: r.version, ...paint(buffer) })
        schedule()
      })
      .catch(() => {})
      .finally(() => pending.delete(key))
  }

  function schedule () { if (!frame) frame = requestAnimationFrame(() => { frame = 0; draw() }) }

  function draw () {
    const w = view.clientWidth, h = view.clientHeight, dpr = window.devicePixelRatio || 1
    if (!w || !h) return
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr) }
    const ctx = canvas.getContext('2d')
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h)
    const ppb = ZOOMS[zoom]
    scaleLabel.textContent = ppb >= 1 ? `1ブロック=${ppb}px` : `1px=${1 / ppb}ブロック`
    if (!info || !center) return
    const x0 = center.x - w / 2 / ppb, z0 = center.z - h / 2 / ppb, size = info.region, span = size * ppb
    ctx.imageSmoothingEnabled = ppb < 1
    for (const r of visibleRegions(x0, z0, w, h, ppb, size)) {
      const sx = (r.rx * size - x0) * ppb, sz = (r.rz * size - z0) * ppb
      if (sx > w || sz > h || sx + span < 0 || sz + span < 0) continue
      load(r)
      const t = regions.get(`${r.rx},${r.rz}`)
      if (t?.canvas) ctx.drawImage(t.canvas, sx, sz, span, span)
    }
    const toScreen = (x, z) => [(x - x0) * ppb, (z - z0) * ppb]
    const house = info.house
    if (house && info.map?.dimension !== 'nether' && info.map?.dimension !== 'end') {
      const [hx, hz] = toScreen(house.x, house.z), hs = Math.max(house.size * ppb, 7)
      ctx.lineWidth = 2; ctx.strokeStyle = '#3b6fd4'; ctx.strokeRect(hx, hz, hs, hs)
    }
    const phase = info.map?.dimension === 'overworld' || !info.map ? dayPhase(dayTime()) : null
    if (phase?.dark) { ctx.fillStyle = `rgba(8, 14, 48, ${0.5 * phase.dark})`; ctx.fillRect(0, 0, w, h) }
    const dimensionLabel = info?.map ? DIMENSIONS[info.map.dimension] ?? info.map.dimension : '未記録'
    where.textContent = phase ? `${dimensionLabel} ${phase.label}` : dimensionLabel
    for (const m of hostiles) {
      const [mx, mz] = toScreen(m.x, m.z)
      if (mx < -6 || mz < -6 || mx > w + 6 || mz > h + 6) continue
      ctx.beginPath(); ctx.arc(mx, mz, 4, 0, Math.PI * 2)
      ctx.fillStyle = '#ff3434'; ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = '#000'; ctx.stroke()
    }
    if (pin && pin.dimension === (info.map?.dimension ?? 'overworld')) {
      const [px, pz] = toScreen(pin.x + 0.5, pin.z + 0.5)
      ctx.fillStyle = '#f5a623'; ctx.fillRect(px - 5, pz - 5, 10, 10)
      ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.strokeRect(px - 5, pz - 5, 10, 10)
      ctx.lineWidth = 1; ctx.strokeStyle = '#000'; ctx.strokeRect(px - 6.5, pz - 6.5, 13, 13)
    }
    if (bot) {
      const [bx, bz] = toScreen(bot.x, bot.z)
      ctx.beginPath(); ctx.arc(bx, bz, 5, 0, Math.PI * 2)
      ctx.fillStyle = '#18d657'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke()
    }
  }

  function cellAt (cx, cz) {
    if (!info || !center) return null
    const ppb = ZOOMS[zoom], size = info.region
    const x = Math.floor(center.x + (cx - view.clientWidth / 2) / ppb), z = Math.floor(center.z + (cz - view.clientHeight / 2) / ppb)
    const rx = Math.floor(x / size), rz = Math.floor(z / size), t = regions.get(`${rx},${rz}`)
    const i = (z - rz * size) * size + (x - rx * size)
    return { x, z, y: t?.color[i] ? t.height[i] : null }
  }

  let drag = null
  canvas.addEventListener('pointerdown', event => { drag = { x: event.clientX, y: event.clientY, c: center && { ...center } }; canvas.setPointerCapture(event.pointerId) })
  canvas.addEventListener('pointerup', () => { drag = null })
  canvas.addEventListener('pointermove', event => {
    const rect = canvas.getBoundingClientRect()
    if (drag?.c) {
      const ppb = ZOOMS[zoom]
      center = { x: drag.c.x - (event.clientX - drag.x) / ppb, z: drag.c.z - (event.clientY - drag.y) / ppb }
      follow = false; schedule()
    }
    const at = cellAt(event.clientX - rect.left, event.clientY - rect.top)
    const ppb = ZOOMS[zoom], near = at && hostiles.filter(m => Math.hypot((m.x - at.x - 0.5) * ppb, (m.z - at.z - 0.5) * ppb) <= 8)
    const mobs = near?.length ? '\n' + near.map(m => `${mobName(m.type)}（Y ${Math.floor(m.y)}）`).join('\n') : ''
    canvas.title = at ? `X ${at.x}  Z ${at.z}${at.y == null ? '  未受信' : `  地表 Y ${at.y}`}${mobs}` : ''
  })
  canvas.addEventListener('wheel', event => {
    event.preventDefault()
    const next = Math.min(ZOOMS.length - 1, Math.max(0, zoom + (event.deltaY > 0 ? 1 : -1)))
    if (next !== zoom) { zoom = next; schedule() }
  }, { passive: false })
  canvas.addEventListener('dblclick', () => { follow = true; if (bot) center = { x: bot.x, z: bot.z }; schedule() })
  // The chest open in the chest panel is marked; opening one there brings the map to it (double-click follows the Bot again).
  window.addEventListener('dashboard:chest-selected', event => {
    const c = event.detail, p = c?.position
    pin = p && Number.isFinite(p.x) && Number.isFinite(p.z) ? { x: p.x, z: p.z, dimension: c.dimension ?? 'overworld' } : null
    if (pin && c.focus === true && pin.dimension === (info?.map?.dimension ?? 'overworld')) { follow = false; center = { x: pin.x + 0.5, z: pin.z + 0.5 } }
    schedule()
  })
  new ResizeObserver(schedule).observe(view)

  let polling = false
  async function poll () {
    if (polling) return
    polling = true
    try {
      const [mapRes, statusRes] = await Promise.all([fetch('/api/map/info', { cache: 'no-store' }), fetch('/api/status', { cache: 'no-store' })])
      if (mapRes.ok) {
        const next = await mapRes.json()
        if (liveMap && (liveMap.realm !== next.map?.realm || liveMap.dimension !== next.map?.dimension)) {
          if (liveMap.realm !== next.map?.realm) next.house = null
          next.map = liveMap
        }
        if (info?.map?.realm !== next.map?.realm || info?.map?.dimension !== next.map?.dimension) {
          regions.clear()
          loading = new Set()
          follow = true
          center = null
          drag = null
        }
        info = next
      }
      const status = statusRes.ok ? await statusRes.json() : null, p = status?.position
      hostiles = status?.online && Array.isArray(status.hostiles) ? status.hostiles : []
      clock = status?.online && status.worldClock?.observedAt ? status.worldClock : null
      bot = p && Number.isFinite(p.x) && Number.isFinite(p.z) ? { x: p.x, z: p.z } : null
      if (!center || follow) center = bot ? { x: bot.x, z: bot.z } : info?.house ? { x: info.house.x, z: info.house.z } : center
      schedule()
    } catch {} finally { polling = false }
  }
  poll()
  setInterval(() => { if (document.body.dataset.mode === 'player' && !document.hidden) poll() }, 2000)
})()
