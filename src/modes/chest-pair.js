'use strict'

const CHEST = 'minecraft:chest'
const OFFSETS = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const facing = block => {
  const props = block?.properties ?? {}, value = entry => entry?.value ?? entry
  return value(props['minecraft:cardinal_direction'] ?? props.cardinal_direction) ?? ({ 2: 'north', 3: 'south', 4: 'west', 5: 'east' }[value(props.facing_direction)]) ?? null
}

// Dense storage needs reciprocal received block-entity pairing as well as a
// 54-slot window. Without that source the older, unambiguous neighbour rule
// remains in force; adjacency never chooses a pair from a row of chests.
function pairedChest (getBlock, at, contents, pairAt = null) {
  const block = cell => getBlock(cell.x, cell.y, cell.z)
  const isChest = cell => { const seen = block(cell); return seen?.known === true && seen.name === CHEST }
  if (!at || !isChest(at)) return null
  const beside = cell => OFFSETS.map(([dx, dz]) => ({ x: cell.x + dx, y: cell.y, z: cell.z + dz })).filter(isChest)
  let other
  // No block entity received for this chest or any chest beside it (a restart, a chunk sent without it): there is
  // nothing to contradict, and the neighbour rule below decides as it does with no source at all. Asking for a name
  // that never comes held the mine's first chest pair unproved for twenty-eight minutes, its 54 slots read on every
  // look (live 2026-11-30 08:23-08:51 JST, 「採掘層のラージチェストの結合と54枠を確認します」, MINE_CHEST_NOT_DOUBLE).
  const named = cell => { try { return pairAt(cell) ?? null } catch { return undefined } }
  const unnamed = typeof pairAt === 'function' && named(at) === null && beside(at).every(cell => named(cell) === null)
  if (typeof pairAt === 'function' && !unnamed) {
    const point = p => p && ['x', 'y', 'z'].every(axis => Number.isSafeInteger(p[axis]))
    try {
      other = pairAt(at)
      const reciprocal = point(other) && pairAt(other)
      if (!point(other) || !point(reciprocal) || other.y !== at.y || Math.abs(other.x - at.x) + Math.abs(other.z - at.z) !== 1 ||
        !['x', 'y', 'z'].every(axis => reciprocal[axis] === at[axis]) || !isChest(other)) return null
    } catch { return null }
  } else {
    const near = beside(at)
    if (near.length !== 1 || beside(near[0]).length !== 1) return null
    other = near[0]
  }
  const front = facing(block(at)), otherFront = facing(block(other))
  if (front != null && otherFront != null && front !== otherFront) return null
  const direction = front ?? otherFront
  if (['north', 'south'].includes(direction) && at.z !== other.z || ['east', 'west'].includes(direction) && at.x !== other.x) return null
  const own = contents?.(at), theirs = contents?.(other)
  if (own?.length === 27 || theirs?.length === 27) return null
  return own?.length === 54 || theirs?.length === 54 ? other : null
}

module.exports = { pairedChest }
