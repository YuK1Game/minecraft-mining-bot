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
  const onlyMate = (a, b) => [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => ({ x: a.x + dx, y: a.y, z: a.z + dz })).filter(chestAt).every(p => same(p, b))
  const named = at => { try { return ports.chestPair?.(at) ?? null } catch { return null } }
  const paired = (pair, slots = null) => {
    if (!dense) return true
    const a = named(pair[0].position), b = named(pair[1].position)
    if (a || b) return same(a, pair[1].position) && same(b, pair[0].position)
    return slots === 54 && onlyMate(pair[0].position, pair[1].position) && onlyMate(pair[1].position, pair[0].position)
  }
  const out = confirmed.filter(at => pairs.some(pair => same(at, pair[0].position) && pair.every(step => standing(step, getBlock)) && paired(pair, 54)))
  const access = createOpenStand({ getBlock, getFeet, walk: at => hands.walk(at) })
  const outOfReach = receipt => ['CONTAINER_NOT_IN_REACH', 'CONTAINER_NOT_VISIBLE'].includes(receipt?.code)
  let inspected = 0
  for (const pair of pairs) {
    if (aborted()) break
    const first = pair[0].position
    if (out.some(at => same(at, first)) || !pair.every(step => standing(step, getBlock))) continue
    if (inspected >= maxInspections) break
    inspected++
    let verified = false
    for (const step of pair) {
      const position = step.position
      let receipt = await ports.inspectChest?.(position, { aborted })
      if (aborted()) break
      if (outOfReach(receipt) && await access.go(position, aborted) && !aborted()) {
        receipt = await ports.inspectChest?.(position, { aborted })
      }
      if (build && !aborted() && outOfReach(receipt)) {
        const route = await build(position, { done: cell => access.opens(cell, position), aborted })
        if (route?.ok && !aborted()) receipt = await ports.inspectChest?.(position, { aborted })
      }
      if (aborted()) break
      if (receipt?.status === 'completed') { verified = receipt.evidence?.slotCount === 54 && paired(pair, receipt.evidence?.slotCount); if (verified || !dense) break }
      if (!verified && typeof report === 'function') {
        const partner = at => { try { return ports.chestPair?.(at) ?? null } catch { return null } }
        report({ pair: first, position, status: receipt?.status ?? null, code: receipt?.code ?? null, slotCount: receipt?.evidence?.slotCount ?? null, partners: pair.map(s => partner(s.position)) })
      }
    }
    if (verified && !aborted() && await complete(first) && !aborted()) out.push({ ...first })
  }
  return out
}

module.exports = { chestPairs, neededChests, verifyHouseChests }
