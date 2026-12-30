/* Browser-only control UI. Inventory rendering remains independent. */
(() => {
  'use strict'
  const $ = id => document.getElementById('control-' + id)
  const phases = { offline: '未接続', starting: '起動中', authenticating: '認証待ち', selecting_realm: '選択待ち', connecting: '接続中', joined: '読込中', spawned: '接続済み', stopping: '切断中', disconnected: '未接続' }
  const jobs = { IDLE: '計画待ち', PREFLIGHT: '開始確認', SURVEY: '調査中', PLAN: '計画中', MOVE: '移動中', MINE: '採掘中', COLLECT: '回収中', RETURN: '搬入移動', DEPOSIT: '収納中', PORTABLE_STORAGE: '収納中', RESTOCK: '補給中', COMBAT: '戦闘中', SUSPEND_FOR_COMBAT: '戦闘へ切替', COMBAT_SETTLE: '安全確認', RECOVER_AFTER_COMBAT: '復帰確認', RECOVER: '回復中', RECONCILE: '照合中', HAZARD: '危険対処', FINAL_CHECK: '最終確認', EGRESS_PREPARE: '帰還準備', EGRESS: '地上へ帰還中', PAUSED: '一時停止', STOPPING: '停止確認中', FINISHED: 'ジョブ終了', DISCONNECTED: '未接続' }
  let token = null, current = null, plan = null, busy = 0, polling = false, version = 0, viewEpoch = 0, lastPhase = null, gridOrigin = null, preset = 1, resetPreview = null, storagePreview = null
  const clean = value => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ')
  // Every note is shown in the page's activity banner; no panel grows to hold a message.
  function message (kind, text, error = false) {
    const el = $(kind + '-message'); el.textContent = text; el.hidden = !text; el.classList.toggle('error', error)
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('dashboard-control-note', { detail: { kind, text: String(text ?? ''), error: error === true } }))
  }
  // Use the existing error note, without leaking filesystem errors or adding a panel.
  let travelSaveFailed = false
  function travelSaveNote (live) {
    const failed = live?.travel?.saveFailed === true
    if (failed === travelSaveFailed) return
    travelSaveFailed = failed
    window.dispatchEvent(new CustomEvent('dashboard-control-note', { detail: { kind: 'travel-save', text: failed ? '長距離移動の進捗を保存できません。再接続時の再開地点を確認してください。' : '', error: failed } }))
  }
  async function request (route, body) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), body === undefined ? 5000 : 35000)
    try {
      const response = await fetch('/api/control/' + route, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
        headers: { ...(token ? { 'X-Bot-Control': token } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || '操作に失敗しました。')
      return data
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('応答がありません。操作を繰り返さず現在の状態を確認してください。')
      throw error
    } finally { clearTimeout(timer) }
  }
  const MIN = -1875000, MAX = 1874999
  const element = (tag, cls, text) => { const el = document.createElement(tag); if (cls) el.className = cls; if (text != null) el.textContent = text; return el }
  // The fields hold block coordinates; the Bot API keeps taking whole chunks.
  const BLOCK_MIN = -30000000, BLOCK_MAX = 29999999
  const chunkOf = block => Math.floor(block / 16)
  const span = (a, b = a) => `${Math.min(a, b) * 16}〜${Math.max(a, b) * 16 + 15}`
  const blockRange = chunks => chunks?.length ? `X ${span(Math.min(...chunks.map(c => c.x)), Math.max(...chunks.map(c => c.x)))} / Z ${span(Math.min(...chunks.map(c => c.z)), Math.max(...chunks.map(c => c.z)))}` : '未確認'
  function area () {
    const value = id => { const input = $(id); return input.value.trim() && input.validity.valid && Number.isSafeInteger(Number(input.value)) ? Number(input.value) : null }
    const blocks = [value('x1'), value('z1'), $('x2').value.trim() ? value('x2') : value('x1'), $('z2').value.trim() ? value('z2') : value('z1')]
    if (blocks.some(n => n === null || n < BLOCK_MIN || n > BLOCK_MAX)) return { valid: false, message: '座標を入力' }
    const [x1, z1, x2, z2] = blocks.map(chunkOf)
    const width = Math.abs(x2 - x1) + 1, depth = Math.abs(z2 - z1) + 1, count = width * depth
    return { x1, z1, x2, z2, width, depth, count, valid: count <= 4, message: count > 4 ? '最大4チャンク' : '' }
  }
  function renderArea () {
    const a = area(), live = current?.live, actualChunk = observedChunk(live)
    $('area-count').textContent = a.count ?? '—'
    $('area-size').textContent = a.count && !a.valid ? a.message : a.count ? `X ${span(a.x1, a.x2)} / Z ${span(a.z1, a.z2)}` : '範囲未設定'
    $('area-size').classList.toggle('error', !!a.count && !a.valid)
    $('range-message').textContent = a.count && !a.valid ? a.message : ''
    $('range-message').hidden = !(a.count && !a.valid)
    $('size-one').setAttribute('aria-pressed', String(a.valid && a.width === 1 && a.depth === 1))
    $('size-four').setAttribute('aria-pressed', String(a.valid && a.width === 2 && a.depth === 2))
    const centre = gridOrigin ?? { x: a.x1 ?? actualChunk?.x ?? 0, z: a.z1 ?? actualChunk?.z ?? 0 }
    const left = Math.min(MAX - 4, Math.max(MIN, centre.x - 2)), top = Math.min(MAX - 4, Math.max(MIN, centre.z - 2))
    const grid = $('grid'), signature = JSON.stringify([left, top, a, actualChunk, busy, live?.chunkMove?.busy === true])
    grid.dataset.invalid = String(!!a.count && !a.valid)
    $('grid-origin').textContent = `X ${span(left, left + 4)} / Z ${span(top, top + 4)}`
    if (grid.dataset.signature === signature) return a
    $('grid-x').replaceChildren(...Array.from({ length: 5 }, (_, i) => element('span', '', i === 0 ? `X ${left * 16}` : String((left + i) * 16))))
    $('grid-z').replaceChildren(...Array.from({ length: 5 }, (_, i) => element('span', '', `Z ${(top + i) * 16}`)))
    const focus = grid.contains(document.activeElement) ? document.activeElement.dataset.key : null
    grid.dataset.signature = signature
    const fragment = document.createDocumentFragment()
    for (let z = top; z < top + 5; z++) for (let x = left; x < left + 5; x++) {
      const selected = a.count && x >= Math.min(a.x1, a.x2) && x <= Math.max(a.x1, a.x2) && z >= Math.min(a.z1, a.z2) && z <= Math.max(a.z1, a.z2)
      const here = live?.ready === true && actualChunk?.x === x && actualChunk?.z === z
      const cell = element('button', 'chunk-cell' + (here ? ' bot' : ''), `${x * 16}, ${z * 16}`)
      cell.type = 'button'; cell.dataset.x = x; cell.dataset.z = z; cell.dataset.key = `${x}:${z}`
      cell.setAttribute('aria-label', `X ${span(x)}, Z ${span(z)}${here ? '・現在地' : ''}`)
      cell.setAttribute('aria-pressed', String(!!selected)); cell.title = cell.getAttribute('aria-label'); cell.disabled = busy > 0 || live?.chunkMove?.busy === true
      cell.tabIndex = focus ? cell.dataset.key === focus ? 0 : -1 : x === Math.min(MAX, Math.max(MIN, centre.x)) && z === Math.min(MAX, Math.max(MIN, centre.z)) ? 0 : -1
      fragment.append(cell)
    }
    grid.replaceChildren(fragment)
    if (!grid.querySelector('[tabindex="0"]')) grid.firstElementChild.tabIndex = 0
    if (focus) [...grid.children].find(c => c.dataset.key === focus)?.focus({ preventScroll: true })
    return a
  }
  const diagnosticLabels = { NO_CARGO_SHULKER: '収納用シュルカーなし', SHULKER_ONLY_STORAGE: 'シュルカー専用', Y_TOP_PROVISIONAL: '上限Y 未確定', Y_TOP_UNKNOWN: '上限Y 未受信', NO_PICKAXE: 'ツルハシなし', NO_FOOD: '食料なし', NO_SEAL_MATERIAL: '土・止水材なし', LARGE_FLUID_IN_TARGET: '水・溶岩あり', PROTECTED_BLOCKS_IN_TARGET: '保護ブロックあり', INVENTORY_UNKNOWN: '所持品 未受信', NOT_SURVIVAL: 'サバイバルで接続', NOT_SPAWNED: '参加位置 未確定', WRONG_DIMENSION: '次元が不一致', WORLD_IDENTITY_UNKNOWN: 'ワールド 未確認',
    LOADOUT_CHEST_INSIDE_QUARRY: 'デバッグチェストが採掘範囲の中（範囲の外へ設置し直す）', LOADOUT_CHEST_NEAR_QUARRY_EDGE: 'デバッグチェストが採掘範囲の端から2ブロック以内', LOADOUT_CHEST_NOT_CONFIGURED: 'デバッグチェスト 未設置',
    LOADOUT_START_INVENTORY_NOT_EMPTY: '所持品が空ではない', LOADOUT_TARGET_CHUNK_MISMATCH: 'チェストのチャンクが採掘範囲と不一致', V22_RUNTIME_UNAVAILABLE: 'Bot本体が初期セットに未対応（再起動）',
    CAVE_VOLUME_HIGH: '大きな洞窟あり', CAVE_VOLUME_PROVISIONAL: '洞窟 未確認', PLAN_EXIT_UNAVAILABLE: '脱出列なし', EXIT_PREFLIGHT_PROVISIONAL: '脱出列 未確認', STAIR_START_UNKNOWN: '階段の開始位置 不明', STORAGE_INSIDE_EXCAVATION: '収納先が採掘範囲の中',
    SUPPLY_BINDINGS_INVALID: '補給箱の設定が不正', INVALID_SUPPLY_LAYOUT: '補給の構成が不正', INVALID_INITIAL_LOADOUT: '初期セットの指定が不正', INVALID_PICKUP_MODE: '回収方針が不正', INVALID_DEPOSIT_POLICY: '収納方針が不正', UNSUPPORTED_STORAGE_POLICY: '収納方針の組み合わせが未対応' }
  function showPlan (result) {
    const p = result.plan, host = $('plan-summary')
    const fact = (label, value) => { const row = element('div', 'plan-fact'); row.append(element('span', '', label), element('b', '', clean(value))); host.append(row) }
    host.replaceChildren()
    fact('ワールド', result.state.realm?.name ?? '未確認')
    fact('範囲', blockRange(p.chunks))
    fact('高さ', `Y ${p.yTop ?? '未確認'} → ${p.yBottom ?? '未確認'}`)
    if (p.warnings?.includes('INITIAL_LOADOUT_ON_START')) fact('初期セット', '開始時にチェストから受領')
    for (const [allCodes, kind, label] of [[p.issues, 'blocked', '停止理由'], [p.warnings, 'warning', '注意']]) {
      const codes = kind === 'warning' ? allCodes?.filter(code => code !== 'INITIAL_LOADOUT_ON_START') : allCodes
      if (!codes?.length) continue
      const group = element('div', 'plan-diagnostics ' + kind); group.setAttribute('role', 'group'); group.setAttribute('aria-label', label)
      for (const code of codes) { const chip = element('span', 'plan-diagnostic', (kind === 'blocked' ? '× ' : '△ ') + (diagnosticLabels[code] || clean(code))); chip.title = clean(code); group.append(chip) }
      host.append(group)
    }
    $('plan-title').textContent = p.ready ? '計画確認済み' : '開始不可'
    $('plan-results').classList.toggle('blocked', !p.ready)
    $('plan-results').querySelector('.plan-check').textContent = p.ready ? '✓' : '!'
    $('plan-results').hidden = false
  }
  function render () {
    const s = current, live = s?.live, q = live?.quarry, ready = live?.ready === true, connected = !!s?.managed || !!live, idle = !busy && !!token && live?.loadout?.busy !== true && live?.storage?.busy !== true && live?.chunkMove?.busy !== true
    $('size-one').disabled = busy > 0; $('size-four').disabled = busy > 0
    const a = renderArea()
    document.getElementById('control').dataset.online = String(ready)
    if (!plan) $('plan-results').hidden = true
    const running = ready && q && !['IDLE', 'PAUSED', 'STOPPING', 'FINISHED'].includes(q.state)
    document.getElementById('control').dataset.running = String(!!running)
    $('phase').textContent = s?.phase === 'reconnecting' ? '再接続待ち' : phases[s?.phase] ?? '確認中'
    $('phase').className = 'badge connect-state' + (ready ? ' live' : s?.phase === 'authenticating' ? ' warn' : '')
    $('step-connect').className = ready ? 'done' : 'active'
    $('step-area').className = ready && !running ? 'active' : ''
    $('step-run').className = running ? 'active' : ''
    $('profile').disabled = connected || busy > 0
    $('realms').disabled = !idle || !!live?.realm || s?.phase === 'connecting' || s?.phase === 'stopping' || s?.incompatible === true
    const old = $('world').value, options = s?.realms ?? []
    const signature = JSON.stringify(options)
    if ($('world').dataset.signature !== signature) {
      $('world').dataset.signature = signature
      const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = options.length ? 'ワールドを選択' : (live?.realm?.name || '未取得')
      $('world').replaceChildren(placeholder)
      for (const realm of options) { const option = document.createElement('option'); option.value = realm.id; option.textContent = clean(realm.name) + (realm.available ? '' : '（閉鎖・期限切れ・参加不可）'); option.disabled = !realm.available; $('world').append(option) }
      const selected = live?.realm?.id ?? old
      if (options.some(r => r.id === selected && (live?.realm?.id === selected || r.available))) $('world').value = selected
    }
    if (live?.realm?.id && options.some(r => r.id === live.realm.id)) $('world').value = live.realm.id
    $('world').disabled = !idle || s?.phase !== 'selecting_realm'
    $('connect').disabled = !idle || s?.phase !== 'selecting_realm' || !$('world').value
    $('disconnect').disabled = !token || (!connected && !s?.reconnect?.pending) || s?.phase === 'stopping'
    $('here').disabled = !idle || !ready || !observedChunk(live)
    $('plan').disabled = !idle || !ready || !a.valid || !!q && !['IDLE', 'FINISHED'].includes(q.state)
    $('start').disabled = !idle || !ready || !plan?.planToken || plan.expiresAt <= Date.now() || plan.state.session !== live?.session || plan.plan.jobId !== q?.jobId || q?.state !== 'IDLE'
    // The one stop button: available while another request is in flight, and for a move, storage or chest placement without a running job.
    const otherWork = live?.loadout?.busy === true || live?.storage?.busy === true || live?.chunkMove?.busy === true
    $('pause').disabled = !token || !live || !otherWork && (!q || ['IDLE', 'FINISHED', 'PAUSED'].includes(q.state))
    $('resume').disabled = !idle || !ready || q?.state !== 'PAUSED'
    $('cancel').disabled = !idle || !q || q.state === 'FINISHED'
    const auth = s?.auth
    $('auth').hidden = !auth || auth.expiresAt <= Date.now()
    if (auth) { $('auth-code').textContent = auth.code; $('auth-expiry').textContent = '期限 ' + new Date(auth.expiresAt).toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo' }) + ' JST' }
    const realm = live?.realm ?? options.find(r => r.id === $('world').value)
    $('world-heading').textContent = realm?.name ? clean(realm.name) : 'ワールド未選択'
    $('world-heading').title = realm?.name ? clean(realm.name) : ''
    $('world-state').textContent = ready ? 'CONNECTED' : s?.phase === 'authenticating' ? 'AUTHENTICATION' : s?.phase === 'connecting' || s?.phase === 'joined' ? 'CONNECTING' : 'OFFLINE'
    $('dimension').textContent = live?.dimension ? clean(live.dimension).toUpperCase() : 'REALMS'
    $('live').textContent = q ? jobs[q.state] ?? clean(q.state) : 'ジョブ未設定'
    $('live').title = q?.jobId ? clean(q.jobId) : ''
    $('live').className = 'badge run-state' + (running ? ' live' : q ? ' warn' : '')
    // A scheduled bounded automatic retry is a wait, not an error (2026-11-13).
    const retry = q?.state === 'PAUSED' && q.autoRetry ? q.autoRetry : null
    $('job-reason').textContent = retry ? `待機中（自動で再試行）${clean(retry.reason ?? q.pauseReason ?? '')} · あと${retry.inSeconds ?? '?'}秒 · ${retry.attempt ?? '?'}/${retry.max ?? '?'}回目` : q?.pauseReason ? clean(q.pauseReason) : ''
    $('job-reason').classList.toggle('error', !retry)
    $('job-reason').classList.toggle('waiting', !!retry)
    $('job-reason').hidden = !q?.pauseReason
    if (plan?.planToken && (plan.state.session !== live?.session || plan.plan.jobId !== q?.jobId || q?.state !== 'IDLE')) {
      plan = null; $('plan-results').hidden = true
      message('action', '状態変更：計画を再確認', true)
    }
    if (plan?.planToken) {
      const seconds = Math.max(0, Math.ceil((plan.expiresAt - Date.now()) / 1000))
      $('plan-time').textContent = seconds ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : '期限切れ'
      if (!seconds) { $('plan-title').textContent = '計画を再確認'; $('plan-results').classList.add('blocked'); $('plan-results').querySelector('.plan-check').textContent = '!' }
    } else $('plan-time').textContent = ''
    if (s?.message) message('connection', s.message, s.incompatible === true)
    else if (s?.phase !== lastPhase) message('connection', '')
    lastPhase = s?.phase
    renderReset()
    renderStorage()
    renderChunkMove()
    travelSaveNote(current?.live)
    window.dispatchEvent(new CustomEvent('dashboard-control-live', { detail: current?.live ?? null }))
  }
  async function poll () {
    if (!token || polling || document.hidden) return
    const epoch = viewEpoch; polling = true
    try { const state = await request('state'); if (epoch === viewEpoch) { current = state; render() } }
    catch (error) { if (epoch === viewEpoch) { current = null; plan = null; message('connection', error.message, true); render() } }
    finally { polling = false }
  }
  async function act (kind, route, body, success) {
    busy++; viewEpoch++; render(); message(kind, '')
    try { const result = await request(route, body); if (result.state) current = { ...current, live: result.state, phase: result.state.phase }; await success?.(result); }
    catch (error) { message(kind, error.message, true) }
    finally { busy--; viewEpoch++; render(); await poll() }
  }
  function number (id, optional = false) {
    const el = $(id)
    if (optional && el.value.trim() === '') return null
    if (!el.value.trim() || !el.checkValidity() || !Number.isSafeInteger(Number(el.value))) { el.setAttribute('aria-invalid', 'true'); el.focus(); throw new Error('整数の座標を入力してください。') }
    return Number(el.value)
  }
  function config () {
    const chunk = (id, optional) => { const block = number(id, optional); return block === null ? null : chunkOf(block) }
    return { x1: chunk('x1'), z1: chunk('z1'), x2: chunk('x2', true), z2: chunk('z2', true), top: number('top', true), bottom: number('bottom', true) }
  }
  const fields = ['x1', 'z1', 'x2', 'z2', 'top', 'bottom']
  function invalidate (keepGrid = false) { plan = null; version++; if (resetPreview) closeReset(); if (!keepGrid) gridOrigin = null; $('plan-results').hidden = true; message('action', ''); render() }
  for (const field of fields) $(field).addEventListener('input', () => { $(field).removeAttribute('aria-invalid'); invalidate() })
  // Once an entry is finished, show the whole-chunk range it selects.
  for (const [low, high] of [['x1', 'x2'], ['z1', 'z2']]) for (const field of [low, high]) $(field).addEventListener('change', () => {
    const a = area()
    if (!Number.isSafeInteger(a.x1)) return
    const [from, to] = low === 'x1' ? [a.x1, a.x2] : [a.z1, a.z2]
    $(low).value = Math.min(from, to) * 16
    if ($(high).value.trim()) $(high).value = Math.max(from, to) * 16 + 15
    render()
  })
  function selectArea (x, z, size = preset, keepGrid = false) {
    if (current?.live?.chunkMove?.busy) return
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(z)) return
    x = Math.min(MAX - size + 1, Math.max(MIN, x)); z = Math.min(MAX - size + 1, Math.max(MIN, z))
    const shown = keepGrid && !gridOrigin ? $('grid')?.firstElementChild : null
    if (shown) gridOrigin = { x: Number(shown.dataset.x) + 2, z: Number(shown.dataset.z) + 2 } // keep the window the user clicked in
    if (keepGrid && !gridOrigin) gridOrigin = { x: area().x1 ?? current?.live?.chunk?.x ?? 0, z: area().z1 ?? current?.live?.chunk?.z ?? 0 }
    $('x1').value = x * 16; $('z1').value = z * 16; $('x2').value = size > 1 ? (x + size) * 16 - 1 : ''; $('z2').value = size > 1 ? (z + size) * 16 - 1 : ''
    invalidate(keepGrid)
  }
  $('grid').addEventListener('click', event => {
    if (busy || current?.live?.chunkMove?.busy) return
    const cell = event.target.closest('button[data-x]')
    if (!cell || cell.disabled) return
    selectArea(Number(cell.dataset.x), Number(cell.dataset.z), preset, true)
  })
  $('grid').addEventListener('keydown', event => {
    const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -5, ArrowDown: 5 }[event.key]
    if (!delta) return
    const cells = [...$('grid').children], index = cells.indexOf(event.target), next = index + delta
    if (index < 0) return
    event.preventDefault()
    if (next < 0 || next >= cells.length || Math.abs(delta) === 1 && Math.floor(index / 5) !== Math.floor(next / 5)) return
    cells.forEach(c => { c.tabIndex = -1 }); cells[next].tabIndex = 0; cells[next].focus()
  })
  for (const [id, size] of [['size-one', 1], ['size-four', 2]]) $(id).addEventListener('click', () => {
    if (busy || current?.live?.chunkMove?.busy) return
    preset = size
    selectArea(area().x1 ?? current?.live?.chunk?.x ?? 0, area().z1 ?? current?.live?.chunk?.z ?? 0, size)
  })
  $('world').addEventListener('change', render)
  $('realms').addEventListener('click', () => act('connection', 'realms', { profile: $('profile').value.trim() }, result => { current = result; message('connection', '') }))
  $('connect').addEventListener('click', () => act('connection', 'connect', { processId: current.processId, realmId: $('world').value }, result => { current = result; plan = null; message('connection', '') }))
  $('disconnect').addEventListener('click', () => {
    if (!confirm('Botを切断します。採掘中なら停止と保存を行います。よろしいですか？')) return
    const live = current?.live
    act('connection', 'disconnect', { processId: current?.processId, session: live?.session, jobId: live?.quarry?.jobId ?? null }, () => { current = null; plan = null; message('connection', '') })
  })
  $('here').addEventListener('click', () => { const chunk = observedChunk(); if (!busy && !current?.live?.chunkMove?.busy && chunk) selectArea(chunk.x, chunk.z) })
  $('plan').addEventListener('click', () => {
    let value
    try { value = config() } catch (error) { message('action', error.message, true); return }
    const revision = version; plan = null
    act('action', 'quarry', { command: 'plan', session: current.live.session, config: value }, result => {
      if (revision !== version) { message('action', '入力が変わりました。もう一度計画を確認してください。'); return }
      plan = result; showPlan(result); message('action', '')
    })
  })
  $('start').addEventListener('click', () => {
    if (globalThis.botMode?.run('start')) return
    if (!plan) return
    const p = plan
    plan = null; $('plan-results').hidden = true
    act('action', 'quarry', { command: 'start', session: p.state.session, planToken: p.planToken }, () => message('action', ''))
  })
  for (const [button, command, label] of [['pause', 'pause', '一時停止'], ['resume', 'resume', '再開'], ['cancel', 'cancel', 'キャンセル']]) {
    $(button).addEventListener('click', () => {
      if (globalThis.botMode?.run(button)) return
      if (button === 'cancel' && !confirm(`現在のジョブを${label}しますか？`)) return
      plan = null; $('plan-results').hidden = true
      act('action', 'quarry', { command, session: current?.live?.session, jobId: current?.live?.quarry?.jobId ?? null }, () => message('action', ''))
    })
  }

  const itemNames = { diamond_helmet: 'ダイヤのヘルメット', diamond_chestplate: 'ダイヤのチェストプレート', diamond_leggings: 'ダイヤのレギンス', diamond_boots: 'ダイヤのブーツ', diamond_sword: 'ダイヤの剣', diamond_pickaxe: 'ダイヤのツルハシ', diamond_shovel: 'ダイヤのシャベル', bow: '無限の弓' }
  const enchantNames = { protection: 'ダメージ軽減', unbreaking: '耐久力', mending: '修繕', thorns: '棘の鎧', respiration: '水中呼吸', aqua_affinity: '水中採掘', swift_sneak: 'スニーク速度', feather_falling: '落下耐性', depth_strider: '水中歩行', soul_speed: 'ソウルスピード', efficiency: '効率', fortune: '幸運', silk_touch: 'シルクタッチ', sharpness: '鋭さ', looting: 'ドロップ増加', fire_aspect: '火属性', knockback: 'ノックバック', power: 'パワー', infinity: '無限', flame: 'フレイム', punch: 'パンチ' }
  const kitTextures = Object.fromEntries(['diamond_helmet', 'diamond_chestplate', 'diamond_leggings', 'diamond_boots', 'diamond_sword', 'diamond_pickaxe', 'diamond_shovel', 'bread', 'arrow', 'totem_of_undying'].map(n => [n, 'items/' + n]))
  Object.assign(kitTextures, { bow: 'items/bow_standby', dirt: 'blocks/dirt', ...Object.fromEntries(['purple', 'blue', 'light_blue', 'yellow', 'brown'].map(c => [c + '_shulker_box', 'blocks/shulker_top_' + c])) })
  function kitIcon (name) {
    const key = String(name ?? '').replace(/^minecraft:/, ''), src = kitTextures[key]
    const host = element('span', 'loadout-item-icon', src ? '' : '?'); host.setAttribute('aria-hidden', 'true')
    if (src) { const image = document.createElement('img'); image.alt = ''; image.draggable = false; image.src = '/assets/minecraft/textures/' + src + '.png'; image.addEventListener('error', () => { host.textContent = '?' }, { once: true }); host.append(image) }
    return host
  }
  function showLoadoutKit (m) {
    const short = { diamond_helmet: 'ヘルメット', diamond_chestplate: 'チェスト', diamond_leggings: 'レギンス', diamond_boots: 'ブーツ', diamond_sword: '剣', diamond_pickaxe: 'ツルハシ', diamond_shovel: 'シャベル', bow: '無限の弓' }
    $('reset-gear').replaceChildren(...[...m.armor, ...m.tools].map(item => {
      const key = item.name.replace('minecraft:', ''), name = itemNames[key] || clean(item.name)
      const tile = element('div', 'loadout-gear-tile'); tile.tabIndex = 0; tile.title = name + ' / ' + Object.entries(item.enchants).map(([n, l]) => `${enchantNames[n] || n} ${l}`).join(' / ')
      tile.setAttribute('aria-label', tile.title); tile.append(kitIcon(item.name), element('span', '', short[key] || name)); return tile
    }))
    const cargoCount = Number.isSafeInteger(m.cargoBoxes) && m.cargoBoxes >= 0 && m.cargoBoxes <= 36 ? m.cargoBoxes : 0
    $('reset-cargo-count').textContent = cargoCount
    $('reset-cargo-grid').replaceChildren(...Array.from({ length: cargoCount }, () => kitIcon('purple_shulker_box')))
    $('reset-cargo-grid').setAttribute('aria-label', `空の収納用シュルカー ${cargoCount}箱`)
    $('reset-supply-count').textContent = m.supplies.length
    const roles = { pickaxe: 'ツルハシ', shovel: 'シャベル', food: 'パン', dirt: '土', totem: '不死のトーテム' }
    $('reset-supply-grid').replaceChildren(...m.supplies.map(box => {
      const card = element('div', 'loadout-supply-card'); card.dataset.role = ['pickaxe', 'shovel', 'food', 'dirt', 'totem'].includes(box.role) ? box.role : ''
      const icons = element('div', 'loadout-supply-icons'); icons.append(kitIcon(box.name), kitIcon(box.item.name))
      const caption = element('div', 'loadout-supply-caption'); caption.append(element('span', '', roles[box.role] || clean(box.role)), element('b', '', Number(box.total).toLocaleString('ja-JP')))
      card.append(icons, caption); return card
    }))
    $('reset-hand').replaceChildren(...[['bread', 'パン', m.hand.bread], ['dirt', '土', m.hand.dirt], ['arrow', '矢', m.hand.arrows]].map(([name, label, count]) => {
      const card = element('div', 'loadout-hand-item'); card.append(kitIcon(name), element('span', '', label), element('b', '', Number(count).toLocaleString('ja-JP'))); return card
    }))
  }
  function selectedArea () {
    const value = area()
    return value.valid ? { x1: Math.min(value.x1, value.x2), z1: Math.min(value.z1, value.z2), x2: Math.max(value.x1, value.x2), z2: Math.max(value.z1, value.z2) } : null
  }
  const areaKey = value => value ? JSON.stringify([value.x1, value.z1, value.x2, value.z2]) : null
  function observedProof (live = current?.live) {
    const proof = live?.positionProof, feet = proof?.feet
    const observedAt = typeof proof?.observedAt === 'number' ? proof.observedAt : Date.parse(proof?.observedAt)
    const valid = live?.chunkMove?.available === true && proof?.confirmed === true && !!live?.session && proof.session === live.session &&
      Number.isSafeInteger(proof.generation) && proof.generation >= 0 && typeof proof.source === 'string' && /position/i.test(proof.source) && !/prediction/i.test(proof.source) &&
      Number.isFinite(observedAt) && observedAt <= Date.now() && !!feet && ['x', 'y', 'z'].every(axis => Number.isFinite(feet[axis]) && Math.abs(feet[axis]) <= 30000000) &&
      Number.isFinite(proof.radius) && proof.radius >= 0 && proof.radius <= 1.5
    return valid ? proof : null
  }
  function observedChunk (live = current?.live) {
    const proof = observedProof(live)
    if (proof) return { x: Math.floor(proof.feet.x / 16), z: Math.floor(proof.feet.z / 16) }
    // Choosing an area changes nothing in the world, so without a fresh proof the
    // Bot's own reported chunk is enough here. Placement still needs the proof.
    const chunk = live?.ready === true ? live.chunk : null
    return Number.isSafeInteger(chunk?.x) && Number.isSafeInteger(chunk?.z) ? { x: chunk.x, z: chunk.z } : null
  }
  function proofInsideArea (live = current?.live, selected = selectedArea()) {
    const proof = observedProof(live), feet = proof?.feet
    return !!selected && !!proof && feet.x - proof.radius >= selected.x1 * 16 && feet.x + proof.radius < (selected.x2 + 1) * 16 &&
      feet.z - proof.radius >= selected.z1 * 16 && feet.z + proof.radius < (selected.z2 + 1) * 16
  }
  function canMoveToArea () {
    const live = current?.live, q = live?.quarry
    return !busy && !!token && live?.ready === true && live.chunkMove?.available === true && !live.chunkMove.busy &&
      !live.loadout?.busy && !live.storage?.busy && (!q || ['IDLE', 'PAUSED', 'FINISHED'].includes(q.state)) && !!selectedArea()
  }
  function reportedInsideArea (live = current?.live, selected = selectedArea()) {
    const p = live?.ready === true ? live.position : null
    return !!selected && Number.isFinite(p?.x) && Number.isFinite(p?.z) && p.x >= selected.x1 * 16 && p.x < (selected.x2 + 1) * 16 && p.z >= selected.z1 * 16 && p.z < (selected.z2 + 1) * 16
  }
  // The Bot confirms its position with the server when a placement is requested,
  // so the button only needs the Bot to be in the area by proof or by its own report.
  const insideArea = (live = current?.live, selected = selectedArea()) => proofInsideArea(live, selected) || reportedInsideArea(live, selected)
  const sameProof = (preview, live) => live?.positionProof?.generation == null || preview.proofGeneration == null || preview.proofGeneration === live.positionProof.generation
  // Why the debug chest cannot be placed right now; null when it can.
  function resetBlocker (live = current?.live) {
    const r = live?.loadout, selected = selectedArea()
    if (!live?.ready || !r) return '未接続'
    if (r.busy) return null
    if (live.chunkMove?.busy) return '移動中'
    if (live.storage?.busy) return '収納中'
    if (live.quarry && !['IDLE', 'PAUSED', 'FINISHED'].includes(live.quarry.state)) return '採掘中'
    if (!selected) return '範囲を選択'
    return insideArea(live, selected) ? null : '範囲の外'
  }
  function renderChunkMove () {
    const live = current?.live, move = live?.chunkMove, moving = move?.busy === true
    for (const id of ['x1', 'z1', 'x2', 'z2', 'size-one', 'size-four']) $(id).disabled = !!busy || moving
    $('here').disabled = !!busy || moving || !live?.ready || !observedChunk(live)
    $('move').disabled = !canMoveToArea()
    $('move').textContent = moving ? '移動中' : 'Botを移動させる'
    $('move-cancel').hidden = !moving
    $('move-cancel').disabled = !!busy || !token || !live?.session || typeof move?.operationId !== 'string' || !move.operationId
    // Progress and failures of a move are shown in the page's activity banner.
    if (moving) { plan = null; $('plan-results').hidden = true; message('move', '') }
    // Player travel routinely cancels a leg when its target is found.
    // Replaying that terminal result on every poll masks the live activity.
    else if (live?.mode?.current === 'player') message('move', '')
    else if (['cancelled', 'canceled'].includes(move?.phase)) message('move', '中断しました')
    else if (move?.error || move?.phase === 'failed') message('move', '')
    else if (move?.serverConfirmed === true && proofInsideArea(live)) message('move', '位置を確認済み')
    else message('move', '')
  }
  $('move').addEventListener('click', () => {
    if (!canMoveToArea()) return
    const selected = selectedArea()
    if (resetPreview) closeReset()
    plan = null; $('plan-results').hidden = true
    act('move', 'quarry', { command: 'moveToChunk', session: current.live.session, area: selected }, () => {})
  })
  $('move-cancel').addEventListener('click', () => {
    const live = current?.live, move = live?.chunkMove
    if (busy || !token || !live?.session || move?.busy !== true || typeof move.operationId !== 'string' || !move.operationId) return
    act('move', 'quarry', { command: 'cancelChunkMove', session: live.session, operationId: move.operationId }, () => {})
  })
  function closeReset () { resetPreview = null; $('reset-dialog').close() }
  function renderReset () {
    const live = current?.live, r = live?.loadout
    const idleJob = !live?.quarry || ['IDLE', 'PAUSED', 'FINISHED'].includes(live.quarry.state)
    const selected = selectedArea(), locationReady = insideArea(live, selected) && live?.chunkMove?.busy !== true
    $('reset').disabled = !!busy || !token || !live?.ready || !r || r.busy || live?.storage?.busy || !idleJob || !locationReady
    $('reset').textContent = r?.busy ? 'デバッグチェスト設置中' : 'デバッグチェスト設置'
    const why = resetBlocker(live)
    $('reset-why').textContent = why ?? ''; $('reset-why').hidden = !why; $('reset').title = why ? '設置不可: ' + why : ''
    $('reset-confirm').disabled = !!busy || !live?.ready || live?.storage?.busy || r?.busy || !idleJob || !locationReady || !resetPreview || resetPreview.expiresAt <= Date.now() || resetPreview.session !== live?.session || resetPreview.areaKey !== areaKey(selected) || !sameProof(resetPreview, live)
    if (resetPreview && (resetPreview.session !== live?.session || resetPreview.expiresAt <= Date.now() || resetPreview.areaKey !== areaKey(selected) || !sameProof(resetPreview, live) || !locationReady)) { closeReset(); message('reset', '設置場所を確認し直してください。', true) }
    $('reset-progress').hidden = !r || r.phase === 'idle'
    $('reset-progress').classList.toggle('failed', r?.phase === 'failed')
    $('reset-progress').classList.toggle('running', r?.busy === true)
    $('reset-stop').hidden = r?.busy !== true
    $('reset-icon').textContent = r?.busy ? '↻' : r?.serverConfirmed ? '✓' : '!'
    $('reset-state').textContent = r?.busy ? r.step || '開始確認中' : r?.serverConfirmed ? 'デバッグチェスト設置済み' : r?.phase === 'failed' ? 'チェスト設置未完了' : ''
    $('reset-detail').textContent = r?.error ? clean(r.error.message) + (r.stage ? ` / 一時箱 ${r.stage.x}, ${r.stage.y}, ${r.stage.z}` : '') : r?.supplyProgress ? `${r.supplyProgress.role}  ${r.supplyProgress.filled} / 27  ·  補給箱 ${r.suppliesCompleted} / 4` : ''
  }
  $('reset').addEventListener('click', () => {
    const live = current?.live, selected = selectedArea(), key = areaKey(selected), revision = version
    if (busy || !token || !live?.ready || !live.loadout || live.loadout.busy || live.storage?.busy || live.chunkMove?.busy || !insideArea(live, selected) || live.quarry && !['IDLE', 'PAUSED', 'FINISHED'].includes(live.quarry.state)) return
    resetPreview = null
    act('reset', 'loadout', { command: 'resetPreview', session: live.session, area: selected }, result => {
      const p = result.resetPreview
      if (revision !== version || key !== areaKey(selectedArea()) || result.state.session !== current?.live?.session || !insideArea(result.state, selected) || result.state.chunkMove?.busy) return
      resetPreview = { ...p, session: result.state.session, area: selected, areaKey: key, proofGeneration: result.state.positionProof?.generation ?? null }
      $('reset-world').textContent = clean(p.target.realm)
      $('reset-player').textContent = clean(p.target.player)
      showLoadoutKit(p.manifest)
      $('reset-stage').textContent = `X ${p.stage.x} / Y ${p.stage.y} / Z ${p.stage.z}`
      const rows = [...p.manifest.armor, ...p.manifest.tools].map(item => {
        const row = element('div', 'loadout-equipment-row')
        row.append(element('b', '', itemNames[item.name.replace('minecraft:', '')] || item.name), element('span', '', Object.entries(item.enchants).map(([n, l]) => `${enchantNames[n] || n} ${l}`).join(' / ')))
        return row
      })
      $('reset-equipment').replaceChildren(...rows)
      $('reset-dialog').showModal()
    })
  })
  for (const id of ['reset-close', 'reset-back']) $(id).addEventListener('click', closeReset)
  $('reset-dialog').addEventListener('cancel', () => { resetPreview = null })
  $('reset-dialog').addEventListener('close', () => { resetPreview = null })
  $('reset-confirm').addEventListener('click', () => {
    const p = resetPreview
    const live = current?.live, selected = selectedArea()
    if (!p || busy || !token || !live?.ready || !live.loadout || live.storage?.busy || live.loadout.busy || live.chunkMove?.busy || live.quarry && !['IDLE', 'PAUSED', 'FINISHED'].includes(live.quarry.state) || p.expiresAt <= Date.now() || p.session !== live.session || p.areaKey !== areaKey(selected) || !sameProof(p, live) || !insideArea(live, selected)) return
    closeReset(); plan = null; $('plan-results').hidden = true
    act('reset', 'loadout', { command: 'resetStart', session: p.session, resetToken: p.token, area: p.area, confirm: 'REPLACE_SURFACE_CHEST_AND_CLEAR_INVENTORY' }, () => message('reset', ''))
  })
  $('reset-stop').addEventListener('click', () => act('reset', 'loadout', { command: 'resetCancel', session: current?.live?.session }, () => message('reset', '中断を要求しました。途中結果を確認してください。')))

  function closeStorage () { storagePreview = null; $('storage-dialog').close() }
  function renderStorage () {
    const live = current?.live, status = live?.storage
    if (storagePreview && live?.chunkMove?.busy) closeStorage()
    const idleJob = !live?.quarry || ['IDLE', 'PAUSED', 'FINISHED'].includes(live.quarry.state)
    const canPrepare = status?.ready ?? live?.ready
    $('storage').disabled = !!busy || !token || !status?.available || status.busy || !canPrepare || live?.loadout?.busy || live?.chunkMove?.busy || !idleJob
    if (storagePreview && (storagePreview.session !== live?.session || storagePreview.expiresAt <= Date.now())) { closeStorage(); message('storage', '確認が失効しました。', true) }
    $('storage-confirm').disabled = !!busy || !live?.ready || live?.loadout?.busy || live?.chunkMove?.busy || status?.busy || !storagePreview || storagePreview.expiresAt <= Date.now() || storagePreview.session !== live?.session
    if (storagePreview) $('storage-time').textContent = Math.max(0, Math.ceil((storagePreview.expiresAt - Date.now()) / 1000)) + 's'
    const labels = { preparing: '確認中', running: '収納中', completed: '収納完了', paused: '一時停止', failed: '収納未完了', cancelled: '中断' }
    const phase = status?.phase ?? 'idle', shown = !['idle', 'unavailable', 'ready'].includes(phase)
    $('storage-progress').hidden = !shown
    $('storage-state').textContent = labels[phase] ?? (status?.busy ? '収納中' : '')
    const moved = status?.transferredStacks ?? 0, total = moved + (status?.remainingStacks ?? 0)
    $('storage-meter').max = Math.max(1, total); $('storage-meter').value = moved
    $('storage-count').textContent = total ? `${moved} / ${total}` : ''
    $('storage-cancel').hidden = !status?.busy
    $('storage-cancel').disabled = !!busy
    $('storage-resume').hidden = !status?.operationId || status.busy || !['paused', 'failed', 'cancelled'].includes(phase)
    $('storage-resume').disabled = !!busy || !canPrepare || live?.loadout?.busy || live?.chunkMove?.busy === true
    $('storage-progress').classList.toggle('failed', phase === 'failed')
    if (status?.error?.message) message('storage', clean(status.error.message), true)
  }
  function prepareStorage (operationId) {
    if (current?.live?.chunkMove?.busy) return
    storagePreview = null
    act('storage', 'storage', { command: 'storagePreview', session: current?.live?.session, ...(operationId ? { operationId } : {}) }, result => {
      const p = result.storagePreview
      storagePreview = { ...p, session: result.state.session }
      $('storage-world').textContent = clean(p.target.realm)
      $('storage-player').textContent = clean(p.target.player || 'Bot')
      $('storage-position').textContent = `X ${p.position.x} / Y ${p.position.y} / Z ${p.position.z}`
      for (const key of ['main', 'armor', 'offhand', 'total']) $('storage-' + key).textContent = p.stacks[key]
      $('storage-target-state').textContent = p.resume ? '再開' : '空'
      $('storage-dialog').showModal()
    })
  }
  $('storage').addEventListener('click', () => prepareStorage())
  $('storage-resume').addEventListener('click', () => prepareStorage(current?.live?.storage?.operationId))
  for (const id of ['storage-close', 'storage-back']) $(id).addEventListener('click', closeStorage)
  $('storage-dialog').addEventListener('cancel', () => { storagePreview = null })
  $('storage-dialog').addEventListener('close', () => { storagePreview = null })
  $('storage-confirm').addEventListener('click', () => {
    const p = storagePreview
    if (!p || busy || !current?.live?.ready || current.live?.storage?.busy || current.live?.loadout?.busy || current.live?.chunkMove?.busy || p.expiresAt <= Date.now() || p.session !== current.live.session) return
    closeStorage()
    act('storage', 'storage', { command: 'storageStart', session: p.session, storageToken: p.token, confirm: 'STORE_ALL_IN_EMPTY_CHEST' }, () => message('storage', ''))
  })
  $('storage-cancel').addEventListener('click', () => act('storage', 'storage', { command: 'storageCancel', session: current?.live?.session, operationId: current?.live?.storage?.operationId }, () => message('storage', '')))

  request('session').then(data => { if (!data.enabled) throw new Error('管理操作は無効です。管理画面サーバーを更新してください。'); token = data.token; $('profile').value = data.profile; render(); return poll() }).catch(error => message('connection', error.message, true))
  render()
  setInterval(poll, 2000)
  setInterval(() => { if ((plan?.planToken || resetPreview || storagePreview) && !document.hidden) render() }, 1000)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void poll() })
  // The mode switch (露天掘り｜プレイヤー) lives in mode.js and uses this small surface.
  window.botControl = { act, note: message, session: () => current?.live?.session ?? null, idle: () => !busy && !!token }
  for (const [tag, attributes] of [['link', { rel: 'stylesheet', href: '/mode.css' }], ['script', { src: '/mode.js' }], ['link', { rel: 'stylesheet', href: '/debug.css' }], ['script', { src: '/debug.js' }], ['link', { rel: 'stylesheet', href: '/chests.css' }], ['script', { src: '/chests.js' }], ['link', { rel: 'stylesheet', href: '/map.css' }], ['script', { src: '/map.js' }]]) document.head.append(Object.assign(document.createElement(tag), attributes))
  // The control panel stays open: its heading is not a toggle.
  const panel = document.getElementById('control')
  panel.querySelector('summary').addEventListener('click', event => event.preventDefault())
  panel.addEventListener('toggle', () => { if (!panel.open) panel.open = true })
  panel.open = true
})()
