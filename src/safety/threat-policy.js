'use strict'

// The fields every runtime state hands to evaluateThreats: the avoidance
// policy and whether player play is on (which caps non-creeper danger radii
// at 8 m). State builders that set only threatPolicy left playerPlay out, so
// idle protection and guarded routes still held work for a witch and a
// zombie 9-10 m away (real Realm 2026-11-17 17:44-17:52 JST).
// Armed and armoured: a sword of stone or better carried and iron, gold or better on three armour slots, by the
// received inventory. Read by the travel guard (travel/chunk-travel-threats.js): such a Bot walks on past a zombie or a
// skeleton and fights it when it comes, instead of standing where it is until the enemy is gone (owner 2026-12-01
// 02:33 JST: 「はい」). `shared.battleKit` is set by the runtime (the worn pieces and the carried items by name); the answer
// is kept for KEEP_MS, since the guard asks on every movement frame.
// Three of the four slots are enough, and gold counts: the nether stage wears golden boots by rule, so the guard never
// let the Bot walk on again from then; without its chestplate (lost to a death) it stood over three minutes for two
// zombies 11 m off and 4 m below, unharmed (live 2026-12-09 02:36-02:39 JST, (15332, 81, 11501); also 00:59-01:03).
// Leather and chainmail count too: the nether kit fills an empty slot with leather from the home chests
// (nether/armor-at-hand.js), and with an iron helmet, an iron chestplate and leather leggings and boots every step
// past a zombie and a drowned near the house was refused 「Movement frame guard rejected the proposed input [threat]」
// while the fight let both go as NOT_A_CURRENT_THREAT (live 2026-12-10 09:04 JST, (15350, 75, 11531)).
const KEEP_MS = 1000, PIECES = 3
const ARMOUR = /^(?:minecraft:)?(?:leather|chainmail|iron|golden|diamond|netherite)_(?:helmet|chestplate|leggings|boots)$/, SWORD = /^(?:minecraft:)?(?:stone|iron|diamond|netherite)_sword$/
// The reader closes over its entire movement runtime. Its cached verdict
// must expire with that reader, even when an old module remains reachable.
const byReader = new WeakMap()
let reading = false
function battleReady (shared, now = Date.now) {
  const read = shared?.battleKit
  if (typeof read !== 'function') return false
  const kept = byReader.get(read)
  if (kept && now() - kept.at < KEEP_MS) return kept.ready
  // Never asked from inside its own reading: the last answer stands meanwhile.
  if (reading) return kept?.ready === true
  let ready = false
  reading = true
  try {
    const kit = read()
    ready = Array.isArray(kit?.worn) && kit.worn.filter(piece => ARMOUR.test(piece?.name ?? '')).length >= PIECES &&
      Array.isArray(kit.items) && kit.items.some(item => item?.count > 0 && SWORD.test(item.name ?? ''))
  } catch { ready = false } finally { reading = false }
  byReader.set(read, { at: now(), ready })
  return ready
}

function threatFields (shared) {
  return { threatPolicy: shared?.autoWanted ? 'online_learning' : 'balanced_mining', playerPlay: shared?.playerWanted === true, battleReady: battleReady(shared) }
}

module.exports = { threatFields, battleReady }
