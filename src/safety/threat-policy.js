'use strict'

// The fields every runtime state hands to evaluateThreats: the avoidance
// policy and whether player play is on (which caps non-creeper danger radii
// at 8 m). State builders that set only threatPolicy left playerPlay out, so
// idle protection and guarded routes still held work for a witch and a
// zombie 9-10 m away (real Realm 2026-11-17 17:44-17:52 JST).
// Armed and armoured: a sword of stone or better carried and iron (or better) on all four armour slots, by the
// received inventory. Read by the travel guard (travel/chunk-travel-threats.js): such a Bot walks on past a zombie or a
// skeleton and fights it when it comes, instead of standing where it is until the enemy is gone (owner 2026-12-01
// 02:33 JST: 「はい」). Kept per store revision: the guard asks on every movement frame.
let kept = null
function battleReady (shared) {
  const store = shared?.inventoryStore
  if (typeof store?.slotInfo !== 'function') return false
  const revision = store.revision?.()
  if (kept && kept.store === store && kept.revision === revision && revision != null) return kept.ready
  let ready = false
  try {
    const armoured = [0, 1, 2, 3].every(slot => /^minecraft:(?:iron|diamond|netherite)_(?:helmet|chestplate|leggings|boots)$/.test(store.slotInfo('armor', slot)?.name ?? ''))
    if (armoured) for (let slot = 0; slot < 36 && !ready; slot++) ready = /^minecraft:(?:stone|iron|diamond|netherite)_sword$/.test(store.slotInfo('main', slot)?.name ?? '')
  } catch { ready = false }
  kept = { store, revision, ready }
  return ready
}

function threatFields (shared) {
  return { threatPolicy: shared?.autoWanted ? 'online_learning' : 'balanced_mining', playerPlay: shared?.playerWanted === true, battleReady: battleReady(shared) }
}

module.exports = { threatFields, battleReady }
