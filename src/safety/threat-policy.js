'use strict'

// The fields every runtime state hands to evaluateThreats: the avoidance
// policy and whether player play is on (which caps non-creeper danger radii
// at 8 m). State builders that set only threatPolicy left playerPlay out, so
// idle protection and guarded routes still held work for a witch and a
// zombie 9-10 m away (real Realm 2026-11-17 17:44-17:52 JST).
// Armed and armoured: a sword of stone or better carried and iron (or better) on all four armour slots, by the
// received inventory. Read by the travel guard (travel/chunk-travel-threats.js): such a Bot walks on past a zombie or a
// skeleton and fights it when it comes, instead of standing where it is until the enemy is gone (owner 2026-12-01
// 02:33 JST: 「はい」). `shared.battleKit` is set by the runtime (the worn pieces and the carried items by name); the answer
// is kept for KEEP_MS, since the guard asks on every movement frame.
const KEEP_MS = 1000
const ARMOUR = /^(?:minecraft:)?(?:iron|diamond|netherite)_(?:helmet|chestplate|leggings|boots)$/, SWORD = /^(?:minecraft:)?(?:stone|iron|diamond|netherite)_sword$/
let kept = null, reading = false
function battleReady (shared, now = Date.now) {
  const read = shared?.battleKit
  if (typeof read !== 'function') return false
  if (kept && kept.read === read && now() - kept.at < KEEP_MS) return kept.ready
  // Never asked from inside its own reading: the last answer stands meanwhile.
  if (reading) return kept?.ready === true
  let ready = false
  reading = true
  try {
    const kit = read()
    ready = Array.isArray(kit?.worn) && kit.worn.length === 4 && kit.worn.every(piece => ARMOUR.test(piece?.name ?? '')) &&
      Array.isArray(kit.items) && kit.items.some(item => item?.count > 0 && SWORD.test(item.name ?? ''))
  } catch { ready = false } finally { reading = false }
  kept = { read, at: now(), ready }
  return ready
}

function threatFields (shared) {
  return { threatPolicy: shared?.autoWanted ? 'online_learning' : 'balanced_mining', playerPlay: shared?.playerWanted === true, battleReady: battleReady(shared) }
}

module.exports = { threatFields, battleReady }
