'use strict'

const http = require('node:http')
const net = require('node:net')
const path = require('node:path')
const { fork } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { CHANNEL, QUARRY_COMPLETE_EXIT, realmId, publicRealms } = require('../../src/host/dashboard-session')
const { VERSION_MISMATCH_EXIT } = require('../../src/host/connection-diagnostic')
const failure = (code, message, status = 409) => Object.assign(new Error(message), { code, status })
const profileName = value => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value)) throw failure('INVALID_PROFILE', 'プロフィールは半角英数字・ハイフン・アンダースコアで指定してください。', 400)
  return value
}
function inputKeys (value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !keys.includes(k))) throw failure('INVALID_INPUT', '入力項目が不正です。', 400)
}
// Fixed loopback destination and fixed paths, not a general HTTP proxy.
function requestControl ({ apiPort, payload, timeoutMs = 1000 }) {
  return new Promise((resolve, reject) => {
    const body = payload === undefined ? null : Buffer.from(JSON.stringify(payload))
    const headers = { Host: `127.0.0.1:${apiPort}`, Accept: 'application/json' }
    if (body) Object.assign(headers, { 'Content-Type': 'application/json', 'Content-Length': body.length })
    let timer, settled = false
    const finish = (err, value) => { if (settled) return; settled = true; clearTimeout(timer); err ? reject(err) : resolve(value) }
    const req = http.request({ hostname: '127.0.0.1', port: apiPort, path: body ? '/dashboard/action' : '/dashboard/status', method: body ? 'POST' : 'GET', headers, agent: false }, response => {
      let size = 0; const chunks = []
      response.on('data', chunk => { size += chunk.length; if (size > 256 * 1024) { req.destroy(failure('RESPONSE_TOO_LARGE', 'Botの応答が上限を超えました。')); return } chunks.push(chunk) })
      response.once('error', err => finish(err))
      response.once('aborted', () => finish(failure('RESULT_UNKNOWN', 'Botの応答が中断されました。状態を再確認してください。')))
      response.once('end', () => {
        if (!/^application\/json(?:;|$)/i.test(response.headers['content-type'] ?? '')) return finish(failure('INCOMPATIBLE_BOT', 'Bot本体を更新・再起動してください。'))
        let value
        try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return finish(failure('INVALID_RESPONSE', 'Botの応答を確認できませんでした。')) }
        if (response.statusCode !== 200) return finish(failure(value.code ?? 'BOT_REFUSED', typeof value.error === 'string' ? value.error.slice(0, 500) : 'Botが操作を拒否しました。', response.statusCode === 400 ? 400 : 409))
        if (!body && value.protocol !== 1) return finish(failure('INCOMPATIBLE_BOT', 'Bot本体を更新・再起動してください。'))
        finish(null, value)
      })
    })
    req.once('error', err => finish(err))
    timer = setTimeout(() => req.destroy(failure('RESULT_UNKNOWN', '応答が時間内に届きません。操作を繰り返さず現在の状態を確認してください。', 504)), timeoutMs)
    req.end(body)
  })
}
function portOccupied (port) {
  return new Promise(resolve => {
    let finished = false
    const socket = net.createConnection({ host: '127.0.0.1', port })
    const done = value => { if (finished) return; finished = true; socket.destroy(); resolve(value) }
    socket.once('connect', () => done(true))
    socket.once('error', err => done(err.code !== 'ECONNREFUSED'))
    socket.setTimeout(800, () => done(true)) // Unknown is occupied, never a reason to start twice.
  })
}
function createDashboardManager ({ workspaceRoot, apiPort, defaultProfile = 'main', spawnBot = fork, requestBot = requestControl, occupied = portOccupied, now = Date.now, stopGraceMs = 12000, setTimer = setTimeout, clearTimer = clearTimeout, reconnectBaseMs = 2000, reconnectMaxMs = 60000, reconnectWindowMs = 600000, reconnectLimit = 5 } = {}) {
  profileName(defaultProfile)
  if (!Number.isSafeInteger(apiPort) || apiPort < 1 || apiPort > 65535 || apiPort === 3001) throw new Error('Bot APIポートを管理画面と異なる1〜65535で指定してください。')
  let child = null, childId = null, profile = defaultProfile, phase = 'offline', auth = null, realms = [], message = null
  let launching = false, closing = null, stopped = false, observing = null
  // Even a zero exit can mean a lost connection. Owner stops and completed
  // quarry logouts are terminal; unexpected exits have bounded backoff.
  let lastRealm = null, reconnectTimer = null, reconnectAt = null, reconnectTimes = [], reconnectStreak = 0, autoConnect = null, restoreNext = false, joinedAt = null
  const reconnectState = () => lastRealm && (reconnectTimer || autoConnect) ? { pending: true, attempt: reconnectTimes.length, max: reconnectLimit, nextAt: reconnectAt } : null
  function cancelReconnect (forget = false) { clearTimer(reconnectTimer); reconnectTimer = null; reconnectAt = null; autoConnect = null; restoreNext = false; if (forget) { lastRealm = null; reconnectStreak = 0 } }
  function scheduleReconnect (code) {
    const at = now()
    reconnectTimes = reconnectTimes.filter(t => at - t < reconnectWindowMs)
    if (joinedAt != null && at - joinedAt >= reconnectWindowMs) reconnectStreak = 0
    if (reconnectLimit <= 0) { cancelReconnect(true); return }
    const limited = reconnectTimes.length >= reconnectLimit
    reconnectStreak++
    const backoff = Math.min(reconnectMaxMs, reconnectBaseMs * (2 ** Math.min(30, reconnectStreak - 1)))
    const delay = limited ? Math.max(backoff, reconnectTimes[0] + reconnectWindowMs - at) : backoff
    reconnectAt = at + delay; phase = 'reconnecting'; message = `サーバーから切断されました（終了コード ${code}）。${Math.round(delay / 1000)}秒後に再接続します。`
    if (limited) message = `短時間の再接続が上限に達しました。${Math.ceil(delay / 1000)}秒後に同じRealmへの再接続を試みます。`
    reconnectTimer = setTimer(() => {
      reconnectTimer = null; reconnectAt = null
      if (stopped || child || closing || !lastRealm) return
      const started = now()
      reconnectTimes = reconnectTimes.filter(t => started - t < reconnectWindowMs)
      reconnectTimes.push(started); autoConnect = lastRealm; restoreNext = true
      list({ profile }).catch(error => { autoConnect = null; restoreNext = false; message = `自動再接続に失敗しました: ${String(error.message).slice(0, 160)}`; scheduleReconnect(1) })
    }, delay)
    reconnectTimer?.unref?.()
  }
  let connecting = null
  function clearAttempt () {
    if (connecting) clearTimer(connecting.timer)
    connecting = null
  }
  function refuseAttempt (attempt, reason) {
    if (connecting !== attempt || child !== attempt.owner) return
    clearAttempt()
    cancelReconnect(true)
    phase = 'selecting_realm'; message = reason
  }
  function join (target, automatic = false) {
    const attempt = connecting = { owner: child, id: randomUUID(), target }
    phase = 'connecting'; message = null; lastRealm = target; joinedAt = now()
    attempt.timer = setTimer(() => {
      if (connecting !== attempt || child !== attempt.owner) return
      // No receipt is not a refusal. Never send a second join until a fresh
      // selection list proves the child is still waiting for a choice.
      phase = 'connect_unconfirmed'
      message = '接続指示の受領を確認できません。一覧が戻らない場合は切断してからやり直してください。'
      try { send({ type: 'refresh', requestId: attempt.id }) } catch {}
    }, 10000)
    attempt.timer?.unref?.()
    const failed = () => refuseAttempt(attempt, '接続指示を送信できませんでした。ワールドを選び直してください。')
    try {
      if (!child.connected) return failed()
      child.send({ channel: CHANNEL, type: 'connect', realmId: target, requestId: attempt.id, automatic }, err => { if (err) failed() })
    } catch { failed() }
  }
  const publicState = live => ({ processId: childId, managed: !!child, phase: connecting && !live?.realm ? phase : live?.phase || phase, profile, auth: auth && auth.expiresAt > now() ? auth : null, realms,
    message, live: live ?? null, canLaunch: !child && !launching && !live, reconnect: reconnectState() })
  const LATE_MS = 15000
  let lastLive = null, lastLiveAt = 0
  function snapshot () {
    if (observing) return observing
    const shown = live => { const s = publicState(live); if (live.realm) { s.auth = null; s.realms = [] } return s }
    const attempt = connecting
    const task = requestBot({ apiPort }).then(live => {
      if (attempt && connecting === attempt && live.realm?.id === attempt.target && live.profile === profile) {
        clearAttempt(); phase = 'connecting'; message = null; realms = []
      }
      lastLive = live; lastLiveAt = now(); return shown(live)
    }, err => {
      // One status answer that is late (the Bot's own work held its loop for a second, or it is restarting) is not an
      // old Bot: it was shown as 「Botの操作APIが利用できません。旧版のBotは更新・再起動してください。」 and the whole panel
      // went offline for that look (user 2026-11-30 23:35 JST: 「たびたび…エラー出るのなに？」). The last received state
      // stays for LATE_MS; after that the message says the answer is late. Only a Bot that answers in another form is
      // asked to be updated.
      const refused = err.code === 'ECONNREFUSED', old = err.code === 'INCOMPATIBLE_BOT'
      if (!refused && !old && lastLive && now() - lastLiveAt < LATE_MS) return { ...shown(lastLive), delayed: true }
      return { ...publicState(null), incompatible: old, message: message ?? (refused ? null : old ? 'Botの操作APIが利用できません。旧版のBotは更新・再起動してください。' : 'Botの応答が届きません（処理中か再起動中です）。しばらくすると戻ります。') }
    })
    observing = task.finally(() => { observing = null })
    return observing
  }
  function send (data) {
    if (!child?.connected) throw failure('NOT_CONNECTED', '管理プロセスが終了しています。')
    const owner = child
    owner.send({ channel: CHANNEL, ...data }, err => {
      if (err && child === owner && (!data.requestId || connecting?.id === data.requestId)) message = 'Botへの操作送信に失敗しました。状態を確認してください。'
    })
  }
  async function list (input) {
    inputKeys(input, ['profile'])
    const selected = profileName(input.profile ?? defaultProfile)
    if (stopped || launching || closing) throw failure('CONTROL_BUSY', '起動・停止処理中です。')
    // A manual launch takes over from a pending automatic reconnect.
    const automatic = autoConnect != null && restoreNext
    if (!automatic && !child) cancelReconnect(true)
    if (child) {
      if (selected !== profile) throw failure('PROFILE_BUSY', 'プロフィールを変更する前にBotを切断してください。')
      if (phase === 'connect_unconfirmed' && connecting) { send({ type: 'refresh', requestId: connecting.id }); return publicState() }
      if (phase === 'selecting_realm') { send({ type: 'refresh' }); return publicState() }
      if (['starting', 'authenticating'].includes(phase)) return publicState()
      throw failure('ALREADY_RUNNING', '接続中です。ワールドを変更する前に切断してください。')
    }
    launching = true
    try {
      if (await occupied(apiPort)) throw failure('PORT_IN_USE', '既にBotまたは別のプロセスが起動しています。二重起動を防ぐため開始しません。接続状態を確認してください。')
      if (stopped) throw failure('CLOSED', '管理画面サーバーは終了しています。')
      profile = selected; phase = 'starting'; auth = null; realms = []; message = null; childId = randomUUID()
      const spawned = spawnBot(path.join(workspaceRoot, 'src/main.js'), ['--dashboard'], { cwd: workspaceRoot, execPath: process.execPath, execArgv: ['--env-file-if-exists=.env'],
        env: { ...process.env, BOT_PROFILE: selected, REALM_ID: '', API_PORT: String(apiPort), DASHBOARD_RESTORE_QUARRY: automatic ? '1' : '' }, stdio: ['ignore', 'inherit', 'inherit', 'ipc'], windowsHide: true })
      restoreNext = false
      child = spawned
      spawned.on('message', value => {
        if (child !== spawned || value?.channel !== CHANNEL || closing) return
        if (value.type === 'auth' && value.auth && /^[A-Za-z0-9 -]{4,32}$/.test(value.auth.code) && Number.isFinite(value.auth.expiresAt)) {
          phase = 'authenticating'; auth = { code: value.auth.code, url: 'https://www.microsoft.com/link', expiresAt: Math.min(value.auth.expiresAt, now() + 900000) }
        } else if (value.type === 'realms') {
          let notice = null
          if (value.requestId && value.requestId !== connecting?.id) return
          if (connecting) {
            if (value.requestId !== connecting.id) return
            refuseAttempt(connecting, '接続指示が届きませんでした。もう一度ワールドを選択してください。')
            notice = message
          }
          phase = 'selecting_realm'; realms = publicRealms(value.realms); auth = null; message = realms.length ? notice : '参加可能なRealmがありません。招待とアカウントを確認してください。'
          // The automatic reconnect joins the same world again, only if it is still listed.
          if (autoConnect) {
            const target = autoConnect; autoConnect = null
            if (realms.some(r => r.id === target && r.available)) join(target, true)
            else { message = '再接続先のワールドが一覧にありません。手動で接続してください。'; lastRealm = null }
          }
        } else if (value.type === 'connect_refused' && connecting && value.requestId === connecting.id) {
          refuseAttempt(connecting, 'ワールド一覧の更新後、もう一度接続してください。')
        } else if (value.type === 'connecting') {
          if (!connecting || value.requestId !== connecting.id || value.realm?.id !== connecting.target) return
          clearAttempt(); phase = 'connecting'; auth = null; realms = []; message = null
        } else if (value.type === 'error') message = String(value.message ?? 'Botの操作に失敗しました。').slice(0, 300)
      })
      spawned.once('error', () => { if (child === spawned) message = 'Botを起動できませんでした。Node.jsと依存パッケージを確認してください。' })
      spawned.once('close', code => {
        if (child !== spawned) return
        clearAttempt(); lastLive = null
        child = null; childId = null; phase = 'offline'; auth = null; realms = []
        if (code === VERSION_MISMATCH_EXIT) {
          cancelReconnect(true)
          message = 'Bedrockの接続バージョンが一致しないため、自動再接続を停止しました。BotとRealmのバージョンを確認してください。'
          return
        }
        if (code === QUARRY_COMPLETE_EXIT) {
          cancelReconnect(true)
          message = '露天掘りが完了したため、ログアウトしました。'
          return
        }
        // Live 2026-11-15 08:29: the server closed the connection and the bot
        // process ended with code 0 (the host never saw the close), so nothing
        // reconnected. Any exit the dashboard did not ask for reconnects, within
        // the same limits, except an explicitly completed quarry or owner stop.
        if (!closing && !stopped && lastRealm) { autoConnect = null; scheduleReconnect(code ?? 0); return }
        if (code && !closing) message ??= 'Botが終了しました。ターミナルのエラーを確認してください。'
        if (!code) { lastRealm = null; reconnectStreak = 0 }
      })
      return publicState()
    } catch (err) { if (!child) { childId = null; phase = 'offline' } throw err } finally { launching = false }
  }
  function connect (input) {
    inputKeys(input, ['processId', 'realmId'])
    if (!child || input.processId !== childId || phase !== 'selecting_realm' || closing) throw failure('STALE_PROCESS', 'ワールド一覧を再取得してください。')
    if (!realmId(input.realmId) || !realms.some(r => r.id === input.realmId && r.available)) throw failure('INVALID_REALM', '参加可能なワールドを選択してください。', 400)
    join(input.realmId)
    return publicState()
  }
  function stopChild () {
    clearAttempt(); cancelReconnect(true)
    if (closing) return closing
    if (!child) return Promise.resolve({ disconnected: true })
    const owner = child
    let timer, force, rejectTimer
    const task = new Promise((resolve, reject) => {
      owner.once('close', () => { clearTimeout(timer); clearTimeout(force); clearTimeout(rejectTimer); resolve({ disconnected: true }) })
      try { send({ type: 'stop' }) } catch { /* A closed IPC channel still needs the child close event. */ }
      timer = setTimeout(() => { message = '通常停止が完了せず、プロセスを終了します。再開時にチェックポイントを確認してください。'; try { owner.kill('SIGTERM') } catch {} }, stopGraceMs)
      force = setTimeout(() => { try { owner.kill('SIGKILL') } catch {} }, stopGraceMs + 3000)
      rejectTimer = setTimeout(() => reject(failure('STOP_UNCONFIRMED', 'Botプロセスの終了を確認できません。ターミナルを確認してください。')), stopGraceMs + 5000)
    })
    phase = 'stopping'; auth = null
    closing = task.finally(() => { closing = null })
    return closing
  }
  async function execute (route, input) {
    if (stopped) throw failure('CLOSED', '管理画面は終了しています。')
    if (route === 'realms') return list(input)
    if (route === 'connect') return connect(input)
    if (route === 'disconnect') {
      inputKeys(input, ['processId', 'session', 'jobId'])
      if (child) {
        if (input.processId !== childId) throw failure('STALE_PROCESS', '起動中のBotが変わりました。状態を更新してください。')
        return stopChild()
      }
      if (reconnectTimer || autoConnect) { cancelReconnect(true); phase = 'offline'; message = '自動再接続を取り消しました。'; return publicState() }
      return requestBot({ apiPort, payload: { command: 'disconnect', session: input.session, jobId: input.jobId }, timeoutMs: 30000 })
    }
    if (route === 'loadout') {
      inputKeys(input, input?.command === 'resetPreview' ? ['command', 'session', 'area'] : input?.command === 'resetStart' ? ['command', 'session', 'resetToken', 'confirm', 'area'] : ['command', 'session'])
      if (!['resetPreview', 'resetStart', 'resetCancel'].includes(input.command)) throw failure('INVALID_COMMAND', 'この操作は公開されていません。', 400)
      return requestBot({ apiPort, payload: input, timeoutMs: 30000 })
    }
    if (route === 'storage') {
      inputKeys(input, ['command', 'session', 'operationId', 'storageToken', 'confirm'])
      if (!['storagePreview', 'storageStart', 'storageCancel'].includes(input.command)) throw failure('INVALID_COMMAND', 'この操作は公開されていません。', 400)
      return requestBot({ apiPort, payload: input, timeoutMs: 30000 })
    }
    if (route === 'mode') {
      inputKeys(input, input?.command === 'setMode' ? ['command', 'session', 'mode'] : ['command', 'session'])
      if (!['setMode', 'playerStart', 'playerStop'].includes(input.command)) throw failure('INVALID_COMMAND', 'この操作は公開されていません。', 400)
      return requestBot({ apiPort, payload: input, timeoutMs: 30000 })
    }
    if (route === 'debug') {
      inputKeys(input, input?.command === 'debugCommand' ? ['command', 'session', 'text'] : ['command', 'session'])
      if (!['debugSpawn', 'debugClear', 'debugCommand'].includes(input.command)) throw failure('INVALID_COMMAND', 'この操作は公開されていません。', 400)
      return requestBot({ apiPort, payload: input, timeoutMs: 15000 })
    }
    if (route === 'quarry') {
      inputKeys(input, input?.command === 'moveToChunk' ? ['command', 'session', 'area'] : input?.command === 'cancelChunkMove' ? ['command', 'session', 'operationId'] : ['command', 'session', 'config', 'planToken', 'jobId'])
      if (!['plan', 'start', 'pause', 'resume', 'emergencyStop', 'cancel', 'moveToChunk', 'cancelChunkMove'].includes(input.command)) throw failure('INVALID_COMMAND', 'この操作は公開されていません。', 400)
      return requestBot({ apiPort, payload: input, timeoutMs: 30000 })
    }
    throw failure('NOT_FOUND', '操作が見つかりません。', 404)
  }
  async function stop () { stopped = true; await stopChild() }
  return { snapshot, execute, stop }
}
module.exports = { createDashboardManager, requestControl, portOccupied, profileName }
