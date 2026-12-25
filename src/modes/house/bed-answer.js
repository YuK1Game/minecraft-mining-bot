'use strict'

// What the server answered to a use of the house bed (dragon-night.js): its words, whether it holds the Bot asleep, and
// how many of the world's players sleep. Only what the server sent counts.
// Live 2026-12-24 17:51:21-18:01:21 JST, the first night in the starter house (bed 229, 118, 130): the bed was used
// every 30 s and the night never passed (「本拠点のベッドを使いましたが、朝になりません。家の中で朝を待ちます」 each
// time), and nothing said why: a use of the bed ends when its click is sent (actions/interactions.js `useBed`), and
// no packet that could tell was read.
// Bedrock's words are translation keys in a text packet: tile.bed.noSleep (not night yet), tile.bed.notSafe (monsters
// near), tile.bed.tooFar, tile.bed.obstructed, tile.bed.occupied, tile.bed.notValid, tile.bed.respawnSet (the spawn
// point is set) and chat.type.sleeping (a player lies in a bed: everybody must, for the night to pass). A level event
// sleeping_players carries (players << 16) | sleeping players. The Bot's own sleep is bit 1 of its player_flags
// (actions/portable-bed.js), ended by an animate wake_up. Player chat is never read.
const SAYS = {
  'tile.bed.noSleep': 'まだ眠れる時刻ではない',
  'tile.bed.notSafe': '近くに敵がいる',
  'tile.bed.tooFar': 'ベッドが遠い',
  'tile.bed.obstructed': 'ベッドがふさがっている',
  'tile.bed.occupied': 'ベッドが使われている',
  'tile.bed.notValid': 'ベッドが見つからない',
  'tile.bed.respawnSet': 'リスポーン地点を設定した',
  'chat.type.sleeping': 'ほかのプレイヤーも眠らないと朝にならない'
}
// Packets that only this reads: registered with the host by runtime.js (runtime/packet-observers.js).
const NAMES = ['text', 'level_event']
const KEY = /(tile\.bed\.[A-Za-z]+|chat\.type\.sleeping)/
const SERVER_TEXT = new Set(['translation', 'raw', 'system', 'tip', 'popup', 'json'])
const KEEP = 8
const PLAYER_FLAGS = new Set(['player_flags', 26])

const record = shared => (shared.bedAnswer ??= { said: [], sleepers: null, own: null })
const ownId = host => { try { return host.getServerFields?.(['runtimeEntityId'])?.runtimeEntityId ?? host.getState?.()?.runtimeEntityId ?? null } catch { return null } }

function observe (host, name, packet, now = Date.now) {
  const shared = host?.shared
  if (!shared || !packet) return false
  if (name === 'text') {
    if (!SERVER_TEXT.has(packet.type)) return false
    const key = KEY.exec(String(packet.message ?? ''))?.[1]
    if (!key) return false
    const said = record(shared).said
    said.push({ key, at: now() })
    if (said.length > KEEP) said.splice(0, said.length - KEEP)
    return true
  }
  if (name === 'level_event') {
    if (packet.event !== 'sleeping_players' && packet.event !== 9801) return false
    const data = Number(packet.data)
    if (!Number.isSafeInteger(data) || data < 0) return false
    record(shared).sleepers = { sleeping: data & 0xffff, players: Math.floor(data / 65536) & 0xffff, at: now() }
    return true
  }
  if (name === 'respawn' || name === 'change_dimension' || name === 'start_game') {
    if (shared.bedAnswer?.own?.sleeping !== true) return false
    record(shared).own = { sleeping: false, at: now(), by: name }
    return true
  }
  if (name === 'set_entity_data') {
    const entry = Array.isArray(packet.metadata) ? packet.metadata.find(item => PLAYER_FLAGS.has(item?.key) && Number.isInteger(item.value)) : null
    if (!entry) return false
    const id = ownId(host)
    if (id == null || String(packet.runtime_entity_id) !== String(id)) return false
    const sleeping = (entry.value & 2) !== 0, r = record(shared)
    // Only a change: the flags of an awake Bot come with other metadata too, and are no waking.
    if (r.own?.sleeping === sleeping || !sleeping && r.own?.sleeping !== true) return false
    r.own = { sleeping, at: now(), by: 'player_flags' }
    return true
  }
  if (name === 'animate') {
    if (packet.action_id !== 'wake_up' && packet.action_id !== 3) return false
    const id = ownId(host)
    if (id == null || String(packet.runtime_entity_id) !== String(id)) return false
    record(shared).own = { sleeping: false, at: now(), by: 'wake_up' }
    return true
  }
  return false
}

// The answer to a use of the bed made at `since`: the server's words since then, whether it holds the Bot asleep (put
// to sleep since then), whether it woke the Bot since then, and the count of sleeping players sent since then.
function answerSince (shared, since) {
  const r = shared?.bedAnswer ?? {}, own = r.own
  const said = (r.said ?? []).filter(item => item.at >= since).map(item => item.key)
  return {
    said,
    refused: said.some(key => key.startsWith('tile.bed.') && key !== 'tile.bed.respawnSet'),
    asleep: own?.sleeping === true && own.at >= since,
    woke: own?.sleeping === false && own.at >= since,
    sleepers: r.sleepers && r.sleepers.at >= since ? { sleeping: r.sleepers.sleeping, players: r.sleepers.players } : null
  }
}

// One part of a log line: 「サーバーの返事: 近くに敵がいる（tile.bed.notSafe）・眠っている人 1/2」.
function describe (answer) {
  const parts = [...new Set(answer.said)].map(key => `${SAYS[key] ?? key}（${key}）`)
  if (answer.sleepers) parts.push(`眠っている人 ${answer.sleepers.sleeping}/${answer.sleepers.players}`)
  if (answer.asleep) parts.push('眠った')
  else if (answer.woke) parts.push('起こされた')
  return parts.length ? `サーバーの返事: ${parts.join('・')}` : 'サーバーの返事なし'
}

// The received monsters that keep the bed from the night. The game counts a monster within 8 blocks across (x and z) and
// 5 up or down of the bed, walls or not (minecraft.wiki Bed); one block more here, for a position a tick old. Nearest
// first. Live 2026-12-25 08:55-09:05, 10:14 and 11:53-12:04 JST: the bed at (229, 118, 130) was refused
// 「近くに敵がいる（tile.bed.notSafe）」 up to 19 times a night and the Bot waited in the house, and nothing said where the
// monsters were.
const NEAR_ACROSS = 9, NEAR_UP = 6
function blockers (hostiles, bed) {
  if (!bed || !Array.isArray(hostiles)) return []
  const across = b => Math.hypot(b.x - bed.x, b.z - bed.z)
  return hostiles.filter(actor => actor?.alive !== false && ['x', 'y', 'z'].every(k => Number.isFinite(actor?.position?.[k])))
    .map(actor => ({ type: String(actor.entityType ?? actor.name ?? '?').replace(/^minecraft:/, ''), x: Math.floor(actor.position.x), y: Math.floor(actor.position.y), z: Math.floor(actor.position.z) }))
    .filter(b => Math.abs(b.x - bed.x) <= NEAR_ACROSS && Math.abs(b.z - bed.z) <= NEAR_ACROSS && Math.abs(b.y - bed.y) <= NEAR_UP)
    .sort((a, b) => across(a) - across(b))
}
// 「ベッドの近くの敵: zombie (233, 117, 126)・skeleton (225, 113, 131)」, or that none was received there.
function describeBlockers (list) {
  if (!list?.length) return 'ベッドの近くに受信した敵はいない'
  const shown = list.slice(0, 4).map(b => `${b.type} (${b.x}, ${b.y}, ${b.z})`).join('・')
  return `ベッドの近くの敵: ${shown}${list.length > 4 ? ` ほか ${list.length - 4}` : ''}`
}

module.exports = { observe, answerSince, describe, blockers, describeBlockers, NAMES, SAYS }
