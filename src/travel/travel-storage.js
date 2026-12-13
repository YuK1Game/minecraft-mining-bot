'use strict'

const path = require('node:path')
const fs = require('node:fs')
const { createHash } = require('node:crypto')
const { readJsonBounded, writeDurableJson } = require('../common/durable-json')
const { activeZones } = require('./danger-zones')

// Match the expedition's received world identity, not just a Realm's mutable slot.
function travelScope (state, seed = state?.worldSeed) {
  const realm = state?.realm?.id, profile = state?.profile
  const dimension = ['overworld', 'nether', 'end'][state?.dimension] ?? state?.dimension
  if (!profile || realm == null || !String(realm) || seed == null || !String(seed) ||
      !['overworld', 'nether', 'end'].includes(dimension)) return null
  return createHash('sha256').update(JSON.stringify([profile, String(realm), String(seed), dimension])).digest('hex')
}

function resumable (doc, scope, destination = doc?.destination, now = Date.now()) {
  const d = doc?.destination, age = now - Date.parse(doc?.savedAt)
  if (!scope || doc?.scope !== scope || !(age >= 0 && age < 900000)) return false
  if (doc.phase !== 'moving' && !(doc.phase === 'cancelled' && doc.cancelReason === 'RELOAD')) return false
  if (doc.reason === 'MANUAL_STOP' || !Number.isSafeInteger(doc.legs) || doc.legs < 0 || doc.legs >= 600) return false
  return !!destination && Number.isFinite(d?.x) && Number.isFinite(d.z) && (d.y == null || Number.isFinite(d.y)) &&
    d.x === destination.x && d.z === destination.z && (d.y ?? null) === (destination.y ?? null)
}

function createTravelStorage ({ root, scope, session = () => null, read = readJsonBounded, write = writeDurableJson, warn = () => {}, now = Date.now }) {
  const file = (name, key) => path.join(root, '.local', 'long-travel', name + '-' + key + '.json')
  async function load (key, destination, handoff) {
    if (!key) return null
    try {
      const doc = handoff ?? await read(file('current', key), { maxBytes: 1024 * 1024 })
      return key === scope() && resumable(doc, key, destination, now()) ? doc : null
    } catch (error) {
      if (error.code !== 'ENOENT') warn('移動記録を読み込めません。以前の経路は再開しません。')
      return null
    }
  }
  async function save (doc, key) {
    if (!key || scope() !== key) throw Object.assign(new Error('移動先のワールドを確認できません'), { code: 'TRAVEL_SCOPE_UNKNOWN' })
    await write(file('current', key), { ...doc, scope: key })
  }
  async function stopPending () {
    const key = scope(), doc = await load(key)
    if (!doc) return
    try { await save({ ...doc, phase: 'stopped', reason: 'MANUAL_STOP', savedAt: new Date(now()).toISOString() }, key) } catch (error) {
      warn('停止した移動の記録を保存できません。再接続前に確認してください。')
      throw error
    }
  }
  // A single active scope in memory. Never import a legacy, unscoped danger.json.
  let last, lastSession, zones = [], pending = Promise.resolve()
  function danger () {
    const key = scope(), currentSession = key ? null : session()
    if (last !== key || lastSession !== currentSession) {
      last = key; lastSession = currentSession; zones = []
      if (key) {
        try {
          const doc = JSON.parse(fs.readFileSync(file('danger', key), 'utf8'))
          if (doc.scope === key && Array.isArray(doc.zones)) zones = doc.zones.filter(z => Number.isFinite(z?.x) && Number.isFinite(z.z) && Number.isFinite(z.r))
        } catch (error) { if (error.code !== 'ENOENT') warn('危険地帯の記録を読み込めません。') }
      }
    }
    return zones
  }
  function addDanger (zone) {
    const active = activeZones(danger(), null, now())
    const near = active.find(z => Math.hypot(z.x - zone.x, z.z - zone.z) < 24)
    if (near && (near.r > zone.r || (near.r === zone.r && now() - Date.parse(near.at) < 60000))) return false
    if (near) active.splice(active.indexOf(near), 1)
    active.push(zone); zones = active
    const key = last
    if (key) pending = pending.then(() => write(file('danger', key), { scope: key, zones: active })).catch(() => warn('危険地帯の記録を保存できません。'))
    return true
  }
  return { scope, load, save, stopPending, danger, addDanger, drain: () => pending }
}

module.exports = { travelScope, resumable, createTravelStorage }
