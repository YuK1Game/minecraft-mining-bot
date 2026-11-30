/* World map (player mode): seed-derived surface biomes, the Bot and the base.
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
  const here = element('span', 'chip map-here', '—'); here.title = 'Botのいるバイオーム（シード値からの予測）'
  const scaleLabel = element('span', 'map-scale mono', '')
  title.append(icon, heading, here, scaleLabel)
  const view = element('div', 'map-view')
  const canvas = element('canvas', 'map-canvas')
  canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', 'バイオームの地図')
  view.append(canvas)
  panel.append(title, view)
  side.before(panel)

  const ZOOMS = [1, 2, 4, 8, 16, 32, 64] // blocks per CSS pixel
  let info = null, zoom = 2, center = null, follow = true, bot = null
  const tiles = new Map(), queue = [], pending = new Set()
  let inFlight = 0, frame = 0

  const tileScale = () => Math.max(4, ZOOMS[zoom])
  const color = id => info?.palette?.[id]?.color ?? '#000000'
  const biomeName = id => info?.palette?.[id]?.name ?? '不明'

  function paintTile (key, ids) {
    const size = info.tile, c = document.createElement('canvas')
    c.width = c.height = size
    const ctx = c.getContext('2d'), img = ctx.createImageData(size, size)
    const rgb = {}
    for (let i = 0; i < ids.length; i++) {
      const hex = rgb[ids[i]] ??= color(ids[i])
      img.data[i * 4] = parseInt(hex.slice(1, 3), 16); img.data[i * 4 + 1] = parseInt(hex.slice(3, 5), 16); img.data[i * 4 + 2] = parseInt(hex.slice(5, 7), 16); img.data[i * 4 + 3] = 255
    }
    ctx.putImageData(img, 0, 0)
    tiles.set(key, { canvas: c, ids })
  }

  function pump () {
    while (inFlight < 3 && queue.length) {
      const key = queue.shift()
      if (tiles.has(key) || pending.has(key)) continue
      const [s, tx, tz] = key.split(':')
      pending.add(key); inFlight++
      fetch(`/api/map/tile?scale=${s}&tx=${tx}&tz=${tz}`, { cache: 'default' })
        .then(r => r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status))))
        .then(buffer => { paintTile(key, new Uint8Array(buffer)); schedule() })
        .catch(() => {})
        .finally(() => { pending.delete(key); inFlight--; pump() })
    }
  }

  function schedule () { if (!frame) frame = requestAnimationFrame(() => { frame = 0; draw() }) }

  function draw () {
    const w = view.clientWidth, h = view.clientHeight, dpr = window.devicePixelRatio || 1
    if (!w || !h) return
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr) }
    const ctx = canvas.getContext('2d')
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.imageSmoothingEnabled = false
    ctx.fillStyle = '#e9eeea'; ctx.fillRect(0, 0, w, h)
    const bpp = ZOOMS[zoom]
    scaleLabel.textContent = `1px=${bpp}ブロック`
    if (!info || !center) return
    const s = tileScale(), span = info.tile * s, px = span / bpp
    const x0 = center.x - w / 2 * bpp, z0 = center.z - h / 2 * bpp
    const tx0 = Math.floor(x0 / span), tx1 = Math.floor((x0 + w * bpp) / span)
    const tz0 = Math.floor(z0 / span), tz1 = Math.floor((z0 + h * bpp) / span)
    const wanted = []
    for (let tz = tz0; tz <= tz1; tz++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const key = `${s}:${tx}:${tz}`, t = tiles.get(key)
        const sx = (tx * span - x0) / bpp, sz = (tz * span - z0) / bpp
        if (t) ctx.drawImage(t.canvas, sx, sz, px, px)
        else wanted.push({ key, d: Math.hypot(sx + px / 2 - w / 2, sz + px / 2 - h / 2) })
      }
    }
    queue.length = 0
    queue.push(...wanted.sort((a, b) => a.d - b.d).map(t => t.key))
    pump()
    const toScreen = (x, z) => [(x - x0) / bpp, (z - z0) / bpp]
    const house = info.house
    if (house) {
      const [hx, hz] = toScreen(house.x, house.z), hs = Math.max(house.size / bpp, 7)
      ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.strokeRect(hx - 1, hz - 1, hs + 2, hs + 2)
      ctx.fillStyle = '#3b6fd4cc'; ctx.fillRect(hx, hz, hs, hs)
    }
    if (bot) {
      const [bx, bz] = toScreen(bot.x, bot.z)
      ctx.beginPath(); ctx.arc(bx, bz, 5, 0, Math.PI * 2)
      ctx.fillStyle = '#e0352b'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke()
    }
  }

  function biomeAtScreen (cx, cz) {
    if (!info || !center) return null
    const bpp = ZOOMS[zoom], s = tileScale(), span = info.tile * s
    const x = center.x + (cx - view.clientWidth / 2) * bpp, z = center.z + (cz - view.clientHeight / 2) * bpp
    const tx = Math.floor(x / span), tz = Math.floor(z / span), t = tiles.get(`${s}:${tx}:${tz}`)
    const i = Math.floor((x - tx * span) / s), j = Math.floor((z - tz * span) / s)
    return { x: Math.floor(x), z: Math.floor(z), id: t ? t.ids[j * info.tile + i] : null }
  }

  let drag = null
  canvas.addEventListener('pointerdown', event => { drag = { x: event.clientX, y: event.clientY, c: center && { ...center } }; canvas.setPointerCapture(event.pointerId) })
  canvas.addEventListener('pointerup', () => { drag = null })
  canvas.addEventListener('pointermove', event => {
    const rect = canvas.getBoundingClientRect()
    if (drag?.c) {
      const bpp = ZOOMS[zoom]
      center = { x: drag.c.x - (event.clientX - drag.x) * bpp, z: drag.c.z - (event.clientY - drag.y) * bpp }
      follow = false; schedule()
    }
    const at = biomeAtScreen(event.clientX - rect.left, event.clientY - rect.top)
    canvas.title = at ? `${at.id == null ? '読込中' : biomeName(at.id)}  X ${at.x}  Z ${at.z}` : ''
  })
  canvas.addEventListener('wheel', event => {
    event.preventDefault()
    const next = Math.min(ZOOMS.length - 1, Math.max(0, zoom + (event.deltaY > 0 ? 1 : -1)))
    if (next !== zoom) { zoom = next; schedule() }
  }, { passive: false })
  canvas.addEventListener('dblclick', () => { follow = true; if (bot) center = { x: bot.x, z: bot.z }; schedule() })
  new ResizeObserver(schedule).observe(view)

  async function poll () {
    try {
      if (!info) { const r = await fetch('/api/map/info', { cache: 'no-store' }); if (r.ok) info = await r.json() }
      const r = await fetch('/api/status', { cache: 'no-store' })
      const p = r.ok ? (await r.json())?.position : null
      bot = p && Number.isFinite(p.x) && Number.isFinite(p.z) ? { x: p.x, z: p.z } : null
      if (!center || follow) center = bot ? { x: bot.x, z: bot.z } : info?.house ? { x: info.house.x, z: info.house.z } : center
      if (bot && info) {
        const r2 = await fetch(`/api/map/tile?scale=4&tx=${Math.floor(bot.x / (info.tile * 4))}&tz=${Math.floor(bot.z / (info.tile * 4))}`, { cache: 'default' })
        if (r2.ok) {
          const ids = new Uint8Array(await r2.arrayBuffer()), span = info.tile * 4
          const i = Math.floor((bot.x - Math.floor(bot.x / span) * span) / 4), j = Math.floor((bot.z - Math.floor(bot.z / span) * span) / 4)
          here.textContent = biomeName(ids[j * info.tile + i])
        }
      } else here.textContent = '—'
      schedule()
    } catch {}
  }
  poll()
  setInterval(() => { if (document.body.dataset.mode === 'player' && !document.hidden) poll() }, 2000)
})()
