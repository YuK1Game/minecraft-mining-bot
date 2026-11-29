/* Operator tools, each where the thing it acts on is shown: the spawn point by the feet's coordinates, the clearing
   of items in the inventory's heading, the operator command as the log's own command line. */
(() => {
  'use strict'
  const control = window.botControl
  const feet = document.querySelector('.vitals-bar .feet'), bag = document.querySelector('#inventory > .panel-title'), logs = document.getElementById('logs')
  if (!control || !feet || !bag || !logs) return
  const element = (tag, cls, text) => { const el = document.createElement(tag); if (cls) el.className = cls; if (text != null) el.textContent = text; return el }
  let live = null, armed = 0, armTimer = null

  const spawn = element('button', 'icon-button debug-spawn', '⌂'), clear = element('button', 'debug-clear', '⌫')
  spawn.type = clear.type = 'button'; spawn.id = 'control-debug-spawn'; clear.id = 'control-debug-clear'
  spawn.title = '現在地をリスポーン地点にする（/spawnpoint @s ~ ~ ~）'; spawn.setAttribute('aria-label', '現在地をリスポーン地点にする'); clear.setAttribute('aria-label', '所持品リセット'); clear.title = '所持品リセット: 所持品・防具をすべて消す（/clear @s）。2回押して確定'
  const form = element('form', 'debug-command'), input = element('input'), run = element('button', '', '▶')
  input.id = 'control-debug-text'; input.placeholder = '/ 管理者コマンド'; input.maxLength = 512; input.autocomplete = 'off'; input.spellcheck = false
  input.setAttribute('aria-label', '管理者コマンド'); run.type = 'submit'; run.title = 'Botとして実行'; run.setAttribute('aria-label', 'コマンドを実行')
  form.append(input, run)
  feet.append(spawn)
  bag.append(clear)
  // The command line: under the log where the log is tall (player mode, beside the inventory), in its heading otherwise.
  const head = logs.querySelector('.logs-head')
  const seat = () => { const to = logs.parentNode?.classList?.contains('work-sidebar') || !head ? logs : head; if (form.parentNode !== to) to.append(form) }
  seat()

  const ready = () => control.idle() && live?.phase === 'spawned' && !!live?.session
  function render () {
    seat()
    const ok = ready()
    spawn.disabled = !ok
    clear.disabled = !ok || live?.loadout?.busy === true || live?.storage?.busy === true
    input.disabled = !ok
    run.disabled = !ok || !input.value.trim()
    if (clear.disabled) disarm()
  }
  function disarm () { armed = 0; clearTimeout(armTimer); clear.textContent = '⌫'; clear.removeAttribute('aria-pressed') }
  const send = (body, done) => control.act('action', 'debug', { ...body, session: control.session() }, result => { control.note('action', result.debug?.message ?? ''); done?.() })

  spawn.addEventListener('click', () => send({ command: 'debugSpawn' }))
  // Clearing loses everything, so it takes a second press within 4 seconds.
  clear.addEventListener('click', () => {
    if (!armed) { armed = Date.now(); clear.textContent = '⌫ もう一度で消去'; clear.setAttribute('aria-pressed', 'true'); armTimer = setTimeout(disarm, 4000); return }
    disarm()
    send({ command: 'debugClear' })
  })
  form.addEventListener('submit', event => {
    event.preventDefault()
    const text = input.value.trim()
    if (!text || run.disabled) return
    send({ command: 'debugCommand', text }, () => { input.value = ''; render() })
  })
  input.addEventListener('input', render)
  window.addEventListener('dashboard-control-live', event => { live = event.detail && typeof event.detail === 'object' ? event.detail : null; render() })
  render()
})()
