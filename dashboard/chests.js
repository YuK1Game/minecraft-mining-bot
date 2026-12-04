/* Visual chest list & contents viewer mounted in #inventory. Minimal text, icon-first UI. */
(() => {
  'use strict'
  const panel = document.getElementById('inventory')
  if (!panel) return
  const head = panel.querySelector('.panel-title')
  const heading = document.getElementById('inventory-heading')
  if (!head || !heading) return

  const el = (tag, cls, text) => {
    const node = document.createElement(tag)
    if (cls) node.className = cls
    if (text != null) node.textContent = text
    return node
  }

  const NAMES = {
    dirt: '土', grass_block: '草ブロック', cobblestone: '丸石', stone: '石', deepslate: '深層岩',
    cobbled_deepslate: '深層岩の丸石', granite: '花崗岩', diorite: '閃緑岩', andesite: '安山岩',
    tuff: '凝灰岩', calcite: '方解石', coal: '石炭', charcoal: '木炭', iron_ingot: '鉄インゴット',
    raw_iron: '鉄の原石', gold_ingot: '金インゴット', raw_gold: '金の原石', raw_copper: '銅の原石',
    copper_ingot: '銅インゴット', diamond: 'ダイヤ', redstone: 'レッドストーン', lapis_lazuli: 'ラピス',
    emerald: 'エメラルド', stick: '棒', chest: 'チェスト', crafting_table: '作業台', furnace: 'かまど',
    torch: 'たいまつ', bow: '弓', arrow: '矢', shield: '盾', bread: 'パン', apple: 'リンゴ',
    cooked_beef: 'ステーキ', beef: '生牛肉', cooked_porkchop: '焼き豚', porkchop: '生豚肉',
    cooked_mutton: '焼いた羊肉', mutton: '生羊肉', cooked_chicken: '焼き鳥', rotten_flesh: '腐った肉',
    bucket: 'バケツ', water_bucket: '水バケツ', lava_bucket: '溶岩バケツ', ender_pearl: 'パール',
    obsidian: '黒曜石', sand: '砂', gravel: '砂利', flint: '火打石', bone: '骨', string: '糸',
    gunpowder: '火薬', oak_log: 'オーク原木', birch_log: '白樺原木', spruce_log: 'トウヒ原木',
    oak_planks: 'オーク板', birch_planks: '白樺板', cobblestone_slab: '丸石ハーフ', oak_slab: 'オークハーフ',
    white_wool: '白羊毛', ladder: 'はしご', leaf_litter: '落ち葉', oak_boat: 'ボート',
    iron_pickaxe: '鉄ツルハシ', stone_pickaxe: '石ツルハシ', diamond_pickaxe: 'ダイヤツルハシ',
    iron_sword: '鉄の剣', stone_sword: '石の剣', diamond_sword: 'ダイヤの剣',
    iron_helmet: '鉄兜', iron_chestplate: '鉄胸当て', iron_leggings: '鉄レギンス', iron_boots: '鉄ブーツ',
    golden_leggings: '金レギンス', golden_boots: '金ブーツ'
  }
  const bare = name => String(name || '').replace(/^minecraft:/, '')
  const labelOf = name => NAMES[bare(name)] ?? bare(name)
  const fmt = n => new Intl.NumberFormat('ja-JP').format(n)

  let textures = null
  let textureVersion = ''
  const loadTextures = async () => {
    try {
      const res = await fetch('/assets/minecraft/manifest.json', { cache: 'no-store' })
      if (!res.ok) return
      const m = await res.json()
      if (m?.version === 1 && m.items && typeof m.items === 'object') {
        textures = m.items
        const c = typeof m.source?.commit === 'string' ? m.source.commit.slice(0, 12) : ''
        textureVersion = /^[a-f0-9]{12}$/i.test(c) ? `?v=${c}` : ''
        render()
      }
    } catch { /* fallback to glyph */ }
  }

  const texSrc = name => {
    const src = textures?.[name]?.src
    if (typeof src !== 'string' || !/^\/assets\/minecraft\/textures\/(?:items|blocks)\/[a-zA-Z0-9_./-]+\.png$/.test(src)) return null
    return src + textureVersion
  }

  const makeIcon = (name, sizeClass = '') => {
    const src = texSrc(name)
    if (src) {
      const img = document.createElement('img')
      img.className = sizeClass ? `minecraft-texture ${sizeClass}` : 'minecraft-texture'
      img.src = src
      img.alt = ''
      img.decoding = 'async'
      img.draggable = false
      return img
    }
    return el('span', 'chest-slot-fallback', bare(name).slice(0, 2).toUpperCase() || '?')
  }

  // Tab switch in #inventory header
  const tabs = el('div', 'inv-tab-switch')
  tabs.setAttribute('role', 'tablist')
  tabs.setAttribute('aria-label', '所持品とチェストの切替')
  const tabInv = el('button', '', '所持品')
  tabInv.type = 'button'
  tabInv.setAttribute('role', 'tab')
  tabInv.setAttribute('aria-selected', 'true')
  const tabChests = el('button', '')
  tabChests.type = 'button'
  tabChests.setAttribute('role', 'tab')
  tabChests.setAttribute('aria-selected', 'false')
  const chestCountBadge = el('span', 'inv-tab-count', '0')
  tabChests.append(document.createTextNode('チェスト '), chestCountBadge)
  tabs.append(tabInv, tabChests)
  heading.after(tabs)

  // Chest workspace view
  const view = el('div', 'chest-view')
  const toolbar = el('div', 'chest-toolbar')
  const searchWrap = el('div', 'chest-search-wrap')
  const searchInput = el('input', 'chest-search')
  searchInput.type = 'search'
  searchInput.placeholder = 'アイテム・座標'
  searchInput.setAttribute('aria-label', 'チェスト内アイテムを検索')
  searchWrap.append(searchInput)

  const modeToggle = el('div', 'chest-mode-toggle')
  const btnGrid = el('button', '', '▦')
  btnGrid.type = 'button'; btnGrid.title = 'スロット表示'; btnGrid.setAttribute('aria-pressed', 'true')
  const btnList = el('button', '', '≡')
  btnList.type = 'button'; btnList.title = '集計表示'; btnList.setAttribute('aria-pressed', 'false')
  modeToggle.append(btnGrid, btnList)

  const kpis = el('div', 'chest-kpis')
  toolbar.append(searchWrap, modeToggle, kpis)

  const split = el('div', 'chest-split')
  const listEl = el('div', 'chest-list')
  listEl.setAttribute('aria-label', 'チェスト一覧')
  const detailEl = el('div', 'chest-detail')
  split.append(listEl, detailEl)
  view.append(toolbar, split)
  panel.append(view)

  let data = { chests: [] }
  let activeTab = 'inventory'
  let viewMode = 'grid'
  let selectedId = null
  let selectedSlot = null
  let query = ''
  let digest = ''
  let fetching = false

  // The chest view keeps the panel at the height the inventory had, and scrolls inside, so the page never grows
  // with the number of chests (it grew to ~7000px with 90 chests).
  const invBody = panel.querySelector('.inv-body')
  const setTab = next => {
    if (next === 'chests' && activeTab !== 'chests') {
      const h = invBody?.getBoundingClientRect().height ?? 0
      view.style.height = `${Math.max(380, Math.round(h) + 20)}px`
    }
    activeTab = next
    panel.dataset.tab = next
    tabInv.setAttribute('aria-selected', String(next === 'inventory'))
    tabChests.setAttribute('aria-selected', String(next === 'chests'))
    if (next === 'chests') void fetchChests(true)
  }
  tabInv.addEventListener('click', () => setTab('inventory'))
  tabChests.addEventListener('click', () => setTab('chests'))

  btnGrid.addEventListener('click', () => {
    viewMode = 'grid'
    btnGrid.setAttribute('aria-pressed', 'true')
    btnList.setAttribute('aria-pressed', 'false')
    renderDetail()
  })
  btnList.addEventListener('click', () => {
    viewMode = 'summary'
    btnGrid.setAttribute('aria-pressed', 'false')
    btnList.setAttribute('aria-pressed', 'true')
    renderDetail()
  })
  searchInput.addEventListener('input', () => {
    query = searchInput.value.trim().toLowerCase()
    render()
  })

  const itemMatches = name => {
    if (!query || !name) return false
    const b = bare(name).toLowerCase()
    const l = labelOf(name).toLowerCase()
    return b.includes(query) || l.includes(query)
  }

  const chestMatches = c => {
    if (!query) return true
    const coords = `${c.position.x},${c.position.y},${c.position.z}`
    if (coords.includes(query) || c.dimension.includes(query)) return true
    return c.items.some(it => itemMatches(it.name))
  }

  const fillLevel = c => {
    const ratio = c.slotCount > 0 ? c.used / c.slotCount : 0
    return ratio >= 1 ? 'full' : ratio >= 0.78 ? 'warn' : 'ok'
  }

  const shortTime = jst => {
    if (!jst) return '—'
    const m = /(\d{2}:\d{2})/.exec(jst)
    return m ? m[1] : jst
  }

  function renderInspector (inspectorEl, item) {
    inspectorEl.replaceChildren()
    if (!item || !item.name) {
      inspectorEl.append(el('span', 'chest-inspector-id', 'スロットを選択'))
      return
    }
    inspectorEl.append(
      makeIcon(item.name),
      el('span', 'chest-inspector-name', labelOf(item.name)),
      el('span', 'chest-inspector-id', bare(item.name)),
      el('span', 'chest-inspector-qty', `×${fmt(item.count)}`)
    )
  }

  // The map (map.js) marks the chest shown here; opening one from the list also brings the map to it (owner 2026-12-02).
  let focusMap = false
  function announce (chest) {
    const detail = chest ? { id: chest.id, dimension: chest.dimension, position: { ...chest.position }, focus: focusMap } : null
    focusMap = false
    window.dispatchEvent(new CustomEvent('dashboard:chest-selected', { detail }))
  }

  function renderDetail () {
    detailEl.replaceChildren()
    const group = selectedGroup ? groups.find(g => g.key === selectedGroup) : null
    if (group) { renderGroupDetail(group); return }
    const filtered = data.chests.filter(chestMatches)
    const chest = filtered.find(c => c.id === selectedId) ?? filtered[0] ?? null
    if (!chest) {
      detailEl.append(el('div', 'chest-empty', data.chests.length ? '一致するチェストなし' : '記録されたチェストなし'))
      announce(null)
      return
    }
    selectedId = chest.id
    announce(chest)

    const dHead = el('div', 'chest-detail-head')
    const dot = el('span', 'chest-dim-dot')
    dot.dataset.dim = chest.dimension
    const coordsText = `${chest.position.x}, ${chest.position.y}, ${chest.position.z}`
    const copyBtn = el('button', 'chest-copy-btn', '⧉')
    copyBtn.type = 'button'
    copyBtn.title = '座標をコピー'
    copyBtn.addEventListener('click', () => {
      navigator.clipboard?.writeText(`${chest.position.x} ${chest.position.y} ${chest.position.z}`).catch(() => {})
      copyBtn.textContent = '✓'
      setTimeout(() => { copyBtn.textContent = '⧉' }, 900)
    })
    dHead.append(
      dot,
      chest.role === 'base' ? el('span', 'chest-role-tag', '🏠') : document.createTextNode(''),
      el('span', 'chest-detail-coords', coordsText),
      copyBtn,
      el('span', 'chest-size-chip', chest.large ? `大 ${chest.used}/${chest.slotCount}` : `${chest.used}/${chest.slotCount}`),
      el('span', 'chest-time-chip', shortTime(chest.receivedAtJST))
    )

    const body = el('div', 'chest-detail-body')
    const inspector = el('div', 'chest-inspector')

    if (viewMode === 'grid') {
      const grid = el('div', 'chest-slot-grid')
      for (const s of chest.slots) {
        const hit = !!query && itemMatches(s.name)
        const dim = !!query && !hit && !!s.name
        const cls = ['chest-slot', !s.known ? 'unknown' : !s.name ? 'empty' : '', hit ? 'hit' : '', dim ? 'dim' : '', selectedSlot === s.slot ? 'active' : ''].filter(Boolean).join(' ')
        const cell = el('button', cls)
        cell.type = 'button'
        if (s.name) {
          cell.title = `${labelOf(s.name)} ×${s.count}`
          cell.append(makeIcon(s.name))
          if (s.count > 1) cell.append(el('span', 'chest-slot-qty', String(s.count)))
          cell.addEventListener('click', () => {
            selectedSlot = s.slot
            grid.querySelectorAll('.chest-slot.active').forEach(n => n.classList.remove('active'))
            cell.classList.add('active')
            renderInspector(inspector, s)
          })
        } else {
          cell.disabled = true
        }
        grid.append(cell)
      }
      body.append(grid)
      const activeItem = chest.slots.find(s => s.slot === selectedSlot && s.name) ?? chest.items[0] ?? null
      renderInspector(inspector, activeItem)
    } else {
      const sumGrid = el('div', 'chest-summary-grid')
      const items = query ? chest.items.filter(it => itemMatches(it.name)) : chest.items
      if (!items.length) {
        body.append(el('div', 'chest-empty', '空'))
      } else {
        for (const it of items) {
          const tile = el('div', `chest-sum-tile${query && itemMatches(it.name) ? ' hit' : ''}`)
          tile.title = `${labelOf(it.name)} (${bare(it.name)}) ×${it.count}`
          tile.append(makeIcon(it.name), el('span', 'chest-sum-name', labelOf(it.name)), el('span', 'chest-sum-qty', fmt(it.count)))
          sumGrid.append(tile)
        }
        body.append(sumGrid)
      }
      renderInspector(inspector, items[0] ?? null)
    }

    detailEl.append(dHead, body, inspector)
  }

  // Chests are shown in places (the base, each mine level, each field stash) rather than as one long list: a place is a
  // set of chests in one dimension that touch each other within a few blocks (owner 2026-12-05, 90 chests).
  const OPEN_KEY = 'mmb.chests.openGroups'
  const openGroups = (() => {
    try { return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) || '[]')) } catch { return new Set() }
  })()
  const saveOpen = () => { try { localStorage.setItem(OPEN_KEY, JSON.stringify([...openGroups])) } catch { /* optional */ } }
  let selectedGroup = null
  let groups = []

  const NEAR_XZ = 10
  const NEAR_Y = 3
  const DIRS = ['東', '南東', '南', '南西', '西', '北西', '北', '北東']
  const median = values => {
    const s = [...values].sort((a, b) => a - b)
    return s.length ? s[Math.floor(s.length / 2)] : 0
  }

  function buildGroups (chests) {
    const base = chests.filter(c => c.role === 'base')
    const rest = chests.filter(c => c.role !== 'base')
    const parent = rest.map((_, i) => i)
    const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i] } return i }
    for (let i = 0; i < rest.length; i++) {
      for (let j = i + 1; j < rest.length; j++) {
        const a = rest[i].position, b = rest[j].position
        if (rest[i].dimension === rest[j].dimension && Math.abs(a.x - b.x) <= NEAR_XZ && Math.abs(a.z - b.z) <= NEAR_XZ && Math.abs(a.y - b.y) <= NEAR_Y) {
          parent[find(i)] = find(j)
        }
      }
    }
    const sets = new Map()
    rest.forEach((c, i) => {
      const r = find(i)
      if (!sets.has(r)) sets.set(r, [])
      sets.get(r).push(c)
    })
    const baseX = base.length ? median(base.map(c => c.position.x)) : null
    const baseY = base.length ? median(base.map(c => c.position.y)) : null
    const baseZ = base.length ? median(base.map(c => c.position.z)) : null
    const list = []
    const make = (kind, members) => {
      const x = median(members.map(c => c.position.x))
      const y = median(members.map(c => c.position.y))
      const z = median(members.map(c => c.position.z))
      const dimension = members[0].dimension
      const totals = new Map()
      for (const c of members) for (const it of c.items) totals.set(it.name, (totals.get(it.name) ?? 0) + it.count)
      const items = [...totals.entries()].map(([name, count]) => ({ name, count, chests: members.filter(c => c.items.some(i => i.name === name)).length }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      const where = kind === 'base' || baseX == null || dimension !== 'overworld'
        ? ''
        : (() => {
            const dx = x - baseX, dz = z - baseZ
            const d = Math.round(Math.hypot(dx, dz))
            if (d < 4) return '拠点の下'
            return `${DIRS[((Math.round(Math.atan2(dz, dx) / (Math.PI / 4)) % 8) + 8) % 8]} ${d}m`
          })()
      return {
        key: kind === 'base' ? 'base' : `${dimension}:${Math.round(y)}:${Math.floor(x / 16)}:${Math.floor(z / 16)}`,
        kind,
        dimension,
        label: kind === 'base' ? '拠点' : `Y${y}`,
        where,
        position: { x, y, z },
        members: [...members].sort((a, b) => b.used - a.used || b.receivedAt - a.receivedAt || a.id.localeCompare(b.id)),
        used: members.reduce((s, c) => s + c.used, 0),
        slotCount: members.reduce((s, c) => s + c.slotCount, 0),
        emptyChests: members.filter(c => c.used === 0).length,
        latest: Math.max(0, ...members.map(c => c.receivedAt || 0)),
        items
      }
    }
    if (base.length) list.push(make('base', base))
    for (const members of sets.values()) {
      const y = median(members.map(c => c.position.y))
      const underground = baseY != null ? y < baseY - 10 : y < 50
      list.push(make(members[0].dimension === 'overworld' && underground ? 'mine' : 'field', members))
    }
    return list.sort((a, b) => (a.kind === 'base' ? 0 : 1) - (b.kind === 'base' ? 0 : 1) || b.latest - a.latest || a.key.localeCompare(b.key))
  }

  const GROUP_ICON = { base: '🏠', mine: '⛏', field: '📦' }
  const short = n => n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n)
  const chips = (items, limit) => {
    const row = el('div', 'chest-preview-row')
    const ranked = query
      ? [...items].sort((a, b) => (itemMatches(b.name) ? 1 : 0) - (itemMatches(a.name) ? 1 : 0) || b.count - a.count)
      : items
    for (const it of ranked.slice(0, limit)) {
      const chip = el('span', `chest-mini-item${query && itemMatches(it.name) ? ' hit' : ''}`)
      chip.title = `${labelOf(it.name)} ×${fmt(it.count)}${it.chests > 1 ? ` (${it.chests}箱)` : ''}`
      chip.append(makeIcon(it.name), document.createTextNode(short(it.count)))
      row.append(chip)
    }
    if (ranked.length > limit) row.append(el('span', 'chest-mini-more', `+${ranked.length - limit}`))
    return row
  }
  const fillBar = (used, slots) => {
    const bar = el('div', 'chest-bar')
    const ratio = slots > 0 ? used / slots : 0
    bar.dataset.level = ratio >= 1 ? 'full' : ratio >= 0.78 ? 'warn' : 'ok'
    const fill = el('span')
    fill.style.width = `${Math.min(100, Math.round(ratio * 100))}%`
    bar.append(fill)
    return bar
  }

  function selectChest (id) {
    selectedId = id
    selectedGroup = null
    selectedSlot = null
    focusMap = true
    markSelection()
    renderDetail()
  }
  function markSelection () {
    listEl.querySelectorAll('[data-chest-id]').forEach(n => n.setAttribute('aria-pressed', String(!selectedGroup && n.dataset.chestId === selectedId)))
    listEl.querySelectorAll('[data-group-key]').forEach(n => n.classList.toggle('selected', n.dataset.groupKey === selectedGroup))
  }

  function renderGroupDetail (group) {
    const rep = group.members[0]
    announce(rep ? { ...rep, position: { ...group.position } } : null)
    const dHead = el('div', 'chest-detail-head')
    const dot = el('span', 'chest-dim-dot')
    dot.dataset.dim = group.dimension
    dHead.append(
      dot,
      el('span', 'chest-role-tag', GROUP_ICON[group.kind]),
      el('span', 'chest-detail-coords', group.label),
      el('span', 'chest-group-where', group.where || `${group.position.x}, ${group.position.z}`),
      el('span', 'chest-size-chip', `${group.members.length}箱 ${group.used}/${group.slotCount}`),
      el('span', 'chest-time-chip', group.emptyChests ? `空箱 ${group.emptyChests}` : '')
    )
    const body = el('div', 'chest-detail-body')
    const inspector = el('div', 'chest-inspector')
    const items = query ? group.items.filter(it => itemMatches(it.name)) : group.items
    if (!items.length) {
      body.append(el('div', 'chest-empty', '空'))
    } else {
      const sumGrid = el('div', 'chest-summary-grid')
      for (const it of items) {
        const tile = el('div', `chest-sum-tile${query && itemMatches(it.name) ? ' hit' : ''}`)
        tile.title = `${labelOf(it.name)} (${bare(it.name)}) ×${fmt(it.count)} · ${it.chests}箱`
        tile.append(makeIcon(it.name), el('span', 'chest-sum-name', labelOf(it.name)), el('span', 'chest-sum-qty', fmt(it.count)))
        sumGrid.append(tile)
      }
      body.append(sumGrid)
    }
    renderInspector(inspector, items[0] ?? null)
    detailEl.append(dHead, body, inspector)
  }

  function render () {
    const all = data.chests ?? []
    chestCountBadge.textContent = String(all.length)
    const filtered = all.filter(chestMatches)
    const totalEmpty = all.reduce((s, c) => s + (c.empty ?? 0), 0)
    const totalSlots = all.reduce((s, c) => s + (c.slotCount ?? 0), 0)
    const kpiList = [
      el('span', 'chest-kpi', `${filtered.length}/${all.length} 箱`),
      el('span', `chest-kpi${totalEmpty === 0 && all.length ? ' warn' : ''}`, `空き ${totalEmpty}/${totalSlots}`)
    ]
    if (query) {
      const hits = filtered.reduce((s, c) => s + c.items.reduce((t, it) => t + (itemMatches(it.name) ? it.count : 0), 0), 0)
      const hit = el('span', 'chest-kpi hit', `一致 ×${fmt(hits)}`)
      kpiList.splice(1, 0, hit)
    }
    kpis.replaceChildren(...kpiList)

    groups = buildGroups(all)
    const shown = groups.map(g => ({ g, members: g.members.filter(chestMatches) })).filter(x => x.members.length)
    if (selectedGroup && !shown.some(x => x.g.key === selectedGroup)) selectedGroup = null
    if (!selectedGroup && !filtered.some(c => c.id === selectedId)) {
      selectedId = null
      selectedSlot = null
      selectedGroup = shown[0]?.g.key ?? null
    }

    listEl.replaceChildren()
    if (!shown.length) {
      listEl.append(el('div', 'chest-empty', all.length ? '該当なし' : 'チェスト未記録'))
      renderDetail()
      return
    }

    for (const { g, members } of shown) {
      const open = query ? true : openGroups.has(g.key)
      const wrap = el('div', `chest-group${open ? ' open' : ''}`)
      wrap.dataset.kind = g.kind
      const head = el('button', 'chest-group-head')
      head.type = 'button'
      head.dataset.groupKey = g.key
      head.setAttribute('aria-expanded', String(open))
      if (g.key === selectedGroup) head.classList.add('selected')
      const top = el('div', 'chest-card-top')
      const dot = el('span', 'chest-dim-dot')
      dot.dataset.dim = g.dimension
      top.append(
        el('span', 'chest-group-chev', open ? '▾' : '▸'),
        el('span', 'chest-group-icon', GROUP_ICON[g.kind]),
        dot,
        el('span', 'chest-group-name', g.label),
        el('span', 'chest-group-where', g.where),
        el('span', 'chest-cap-text', `${query ? `${members.length}/` : ''}${g.members.length}箱 ${g.used}/${g.slotCount}`)
      )
      head.append(top, fillBar(g.used, g.slotCount), chips(query ? g.items.filter(it => members.some(c => c.items.some(i => i.name === it.name))) : g.items, 6))
      head.addEventListener('click', () => {
        // Closed: open it. Open and shown on the right: close it. Open while one of its chests is shown: show the place.
        if (!query) {
          if (!openGroups.has(g.key)) openGroups.add(g.key)
          else if (selectedGroup === g.key) openGroups.delete(g.key)
          saveOpen()
        }
        selectedGroup = g.key
        selectedSlot = null
        focusMap = true
        render()
      })
      wrap.append(head)

      if (open) {
        const body = el('div', 'chest-group-body')
        const used = members.filter(c => c.used > 0)
        const empty = members.filter(c => c.used === 0)
        for (const c of used) {
          const row = el('button', 'chest-row')
          row.type = 'button'
          row.dataset.chestId = c.id
          row.setAttribute('aria-pressed', String(!selectedGroup && c.id === selectedId))
          const rTop = el('div', 'chest-card-top')
          const level = fillLevel(c)
          rTop.append(
            el('span', 'chest-card-coords', `${c.position.x}, ${c.position.y}, ${c.position.z}`),
            el('span', `chest-cap-text${level === 'full' ? ' full' : ''}`, `${c.used}/${c.slotCount}`)
          )
          row.append(rTop, fillBar(c.used, c.slotCount), chips(c.items, 5))
          row.addEventListener('click', () => selectChest(c.id))
          body.append(row)
        }
        if (empty.length) {
          const strip = el('div', 'chest-empty-strip')
          strip.append(el('span', 'chest-empty-label', `空 ${empty.length}`))
          for (const c of empty) {
            const cell = el('button', 'chest-empty-cell')
            cell.type = 'button'
            cell.dataset.chestId = c.id
            cell.title = `${c.position.x}, ${c.position.y}, ${c.position.z} · 空`
            cell.setAttribute('aria-label', cell.title)
            cell.setAttribute('aria-pressed', String(!selectedGroup && c.id === selectedId))
            cell.addEventListener('click', () => selectChest(c.id))
            strip.append(cell)
          }
          body.append(strip)
        }
        wrap.append(body)
      }
      listEl.append(wrap)
    }
    renderDetail()
  }

  async function fetchChests (force = false) {
    if (fetching) return
    fetching = true
    try {
      const res = await fetch('/api/chests', { cache: 'no-store' })
      if (!res.ok) return
      const next = await res.json()
      const nextDigest = JSON.stringify([next.updatedAt, next.chests?.length, next.chests?.map(c => [c.id, c.used, c.receivedAt])])
      if (force || nextDigest !== digest) {
        digest = nextDigest
        data = next && Array.isArray(next.chests) ? next : { chests: [] }
        render()
      }
    } catch { /* keep previous */ } finally {
      fetching = false
    }
  }

  void loadTextures()
  void fetchChests(true)
  setInterval(() => {
    if (document.visibilityState === 'visible') void fetchChests(false)
  }, 10000)
})()

/* An item's details while the pointer or the focus is on its slot. The page's own renderDetail fills the popup, so it
   shows what the panel beside the inventory used to show; that panel is gone, and a slot is no longer marked as
   "selected": the green frame means one thing only, the slot the Bot holds in its hand. */
;(() => {
  'use strict'
  const page = window.botItems
  if (!page) return
  const element = (tag, cls) => { const el = document.createElement(tag); if (cls) el.className = cls; return el }
  const tip = element('div', 'item-tip'), slot = element('span', 'item-tip-slot mono'), host = element('div', 'item-tip-body')
  tip.id = 'item-tip'; tip.setAttribute('role', 'tooltip'); tip.hidden = true
  slot.id = 'item-tip-slot'
  tip.append(slot, host)
  document.body.append(tip)
  let key = null

  const button = () => key ? [...document.querySelectorAll('button[data-item-key]')].find(b => b.dataset.itemKey === key && b.offsetParent) : null
  function show () {
    const at = button(), entry = key ? page.get(key) : null
    // Nothing to say about an empty or unreceived slot beyond its own label.
    if (!at || !entry || entry.item?.known !== true || !(Number(entry.item?.count) > 0)) { tip.hidden = true; return }
    page.detail(entry, host, 'item-tip-slot')
    tip.hidden = false
    const box = at.getBoundingClientRect(), width = tip.offsetWidth, height = tip.offsetHeight
    const left = Math.max(8, Math.min(box.left + box.width / 2 - width / 2, window.innerWidth - width - 8))
    const top = box.top - 8 - height >= 8 ? box.top - 8 - height : Math.min(box.bottom + 8, Math.max(8, window.innerHeight - height - 8))
    tip.style.left = left + 'px'
    tip.style.top = top + 'px'
  }
  const enter = event => { const b = event.target.closest?.('button[data-item-key]'); if (b) { key = b.dataset.itemKey; show() } }
  const leave = event => { if (!event.target.closest?.('button[data-item-key]')) return; if (event.relatedTarget?.closest?.('button[data-item-key]')) return; key = null; tip.hidden = true }
  document.addEventListener('pointerover', enter)
  document.addEventListener('pointerout', leave)
  document.addEventListener('focusin', enter)
  document.addEventListener('focusout', leave)
  // The slots are drawn again with every poll: the popup follows what is received while it is open.
  setInterval(() => { if (key && !document.hidden) show() }, 1000)
})()
