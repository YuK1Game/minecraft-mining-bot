'use strict'

const { placements, matches } = require('./house-blueprint')
const { createOpenStand } = require('../open-stand')
const waterguard = require('./waterguard-blueprint')

const same = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.z === b.z
const standing = (step, getBlock) => step.expectedCells ? waterguard.standing(step, getBlock) : step.cells.every(at => matches('chest', getBlock(at.x, at.y, at.z)))

// These are blueprint pairs only. Actual joining is proved by opening them.
function chestPairs (origin) {
  if (origin?.constructionStage === 'starter' && waterguard.isWaterguardOrigin(origin)) return require('./waterguard-starter-blueprint').plan(origin).chestPairs
  if (waterguard.isWaterguardOrigin(origin)) return waterguard.chestPairs(origin)
  const chests = placements(origin).filter(step => step.item === 'chest')
  const used = new Set(), pairs = []
  for (const step of chests) {
    if (used.has(step.id)) continue
    const mate = chests.find(other => !used.has(other.id) && other.id !== step.id && other.look === step.look && other.position.y === step.position.y && Math.abs(other.position.x - step.position.x) + Math.abs(other.position.z - step.position.z) === 1)
    if (!mate) continue
    used.add(step.id); used.add(mate.id); pairs.push([step, mate])
  }
  return pairs
}

function neededChests (step, origin, getBlock) {
  const pair = chestPairs(origin).find(pair => pair.some(other => other.id === step.id))
  return pair ? pair.filter(other => !standing(other, getBlock)).length : 2
}

// Receive each complete container before closing the doorway or calling the
// house finished. A received 27-slot window is a failed pair, not success.
// `report` hears why a pair was not proved (the open's code, the slots seen, the partner each half names), so a pair that
// never proves is said in the log rather than inspected again in silence (live 2026-11-30 02:01-02:07 JST).
async function verifyHouseChests ({ origin, getBlock, getFeet, hands, ports, aborted, build = null, confirmed = [], complete = async () => true, maxPairs = Infinity, maxInspections = Infinity, report = null }) {
  if (![maxPairs, maxInspections].every(n => n === Infinity || Number.isSafeInteger(n) && n >= 0)) throw new Error('Invalid chest inspection budget')
  const dense = waterguard.isWaterguardOrigin(origin)
  const pairs = chestPairs(origin).slice(0, maxPairs)
  // The partner each half names comes from its received block entity; with none received (a reconnect, a chunk sent
  // without it) both answer null, and a 54-slot pair stood unproved without end (live 2026-11-30 02:01-02:12 JST,
  // slotCount 54, partners [null, null]). Then the 54 slots prove the join when each half's only neighbouring chest is
  // its mate: nothing else it could have joined.
  const chestAt = p => /^minecraft:(?:chest|trapped_chest)$/.test(getBlock(p.x, p.y, p.z)?.name ?? '')
  // One half is enough, the one that was opened: a chest whose only neighbouring chest is its mate and which opens with
  // 54 slots is joined to that mate, whatever stands beside the mate. Asking it of both halves never proved a row of
  // four (15333..15336, 79, 11513): the inner halves each have the other pair beside them, and the Bot opened the same
  // 54 slots for eighty minutes (live 2026-11-30 02:01-03:21 JST). The chests of pairs already proved are not candidates,
  // so the pairs of a longer row prove one after another from its end.
  const proved = []
  const settled = p => proved.some(pair => pair.some(step => same(step.position, p)))
  // Two chests join along the row they stand in, so the only other candidate is the chest on the far side from the mate.
  const onlyMate = (a, b) => { const far = { x: 2 * a.x - b.x, y: a.y, z: 2 * a.z - b.z }; return !chestAt(far) || settled(far) }
  const named = at => { try { return ports.chestPair?.(at) ?? null } catch { return null } }
  const mateOf = (pair, at) => same(pair[0].position, at) ? pair[1].position : pair[0].position
  const endHalf = pair => pair.map(step => step.position).find(at => onlyMate(at, mateOf(pair, at))) ?? null
  // opened: the half whose window showed `slots`. A pair handed in as proved (the caller's own record of this
  // connection) stays proved while both halves stand and no received name says otherwise: asked again of an inner pair
  // it could not be answered, the first pair of a row was opened on every look and the second was never reached (the
  // dress rehearsal, test/waterguard-rehearsal.test.js, on the day this rule was written).
  const paired = (pair, slots = null, opened = null) => {
    if (!dense) return true
    const a = named(pair[0].position), b = named(pair[1].position)
    if (a || b) return same(a, pair[1].position) && same(b, pair[0].position)
    return slots === 54 && (!opened || onlyMate(opened, mateOf(pair, opened)))
  }
  const out = []
  for (const at of confirmed) {
    const pair = pairs.find(pair => same(at, pair[0].position) && pair.every(step => standing(step, getBlock)) && paired(pair, 54))
    if (pair) { out.push(at); proved.push(pair) }
  }
  const access = createOpenStand({ getBlock, getFeet, walk: at => hands.walk(at) })
  const planned = chestPairs(origin), chestCell = p => planned.some(pair => pair.some(step => same(step.position, p)))
  const LEFTOVER = /^minecraft:(?:dirt|coarse_dirt|grass_block|cobblestone|cobbled_deepslate|gravel|sand|netherrack)$/
  async function clearAbove (above) {
    const block = getBlock(above.x, above.y, above.z)
    if (block?.known !== true || !LEFTOVER.test(block.name ?? '') || block.protected || !chestCell(above)) return false
    if (typeof hands?.mine !== 'function' || typeof hands.canMine !== 'function') return false
    if (!hands.canMine(above) && !(await access.go(above, aborted) && !aborted() && hands.canMine(above))) return false
    try { return await hands.mine(above) === true && !aborted() } catch { return false }
  }
  const outOfReach = receipt => ['CONTAINER_NOT_IN_REACH', 'CONTAINER_NOT_VISIBLE'].includes(receipt?.code)
  let inspected = 0
  for (const pair of pairs) {
    if (aborted()) break
    const first = pair[0].position
    if (out.some(at => same(at, first)) || !pair.every(step => standing(step, getBlock))) continue
    if (inspected >= maxInspections) break
    inspected++
    let verified = false
    // The end half first: its 54 slots are the proof, the inner half's are not.
    const end = endHalf(pair)
    for (const step of end ? [...pair].sort((a, b) => Number(same(b.position, end)) - Number(same(a.position, end))) : pair) {
      const position = step.position
      let receipt = await ports.inspectChest?.(position, { aborted })
      if (aborted()) break
      if (outOfReach(receipt) && await access.go(position, aborted) && !aborted()) {
        receipt = await ports.inspectChest?.(position, { aborted })
      }
      // A chest opens only with air (or another chest) above it. A scaffold block left where the upper row's chest goes
      // refused it on every look: 「CONTAINER_OPEN_REFUSED」 under dirt at (15331, 80, 11507), the build held seven
      // minutes before its next chest (live 2026-12-03 17:14-17:21 JST). Such a block is dug, then the chest opened again.
      if (receipt?.code === 'CONTAINER_OPEN_REFUSED' && !aborted()) {
        // Either half covered keeps the pair shut.
        let cleared = false
        for (const half of pair) if (!aborted() && await clearAbove({ x: half.position.x, y: half.position.y + 1, z: half.position.z })) cleared = true
        if (cleared && !aborted()) receipt = await ports.inspectChest?.(position, { aborted })
      }
      if (build && !aborted() && outOfReach(receipt)) {
        const route = await build(position, { done: cell => access.opens(cell, position), aborted })
        if (route?.ok && !aborted()) receipt = await ports.inspectChest?.(position, { aborted })
      }
      if (aborted()) break
      if (receipt?.status === 'completed') { verified = receipt.evidence?.slotCount === 54 && paired(pair, receipt.evidence?.slotCount, position); if (verified || !dense) break }
      if (!verified && typeof report === 'function') {
        const partner = at => { try { return ports.chestPair?.(at) ?? null } catch { return null } }
        report({ pair: first, position, status: receipt?.status ?? null, code: receipt?.code ?? null, slotCount: receipt?.evidence?.slotCount ?? null, partners: pair.map(s => partner(s.position)) })
      }
    }
    if (verified && !aborted() && await complete(first) && !aborted()) { out.push({ ...first }); proved.push(pair) }
  }
  return out
}

module.exports = { chestPairs, neededChests, verifyHouseChests }
