'use strict'

// How many more than the closing bundle's count are fetched when a part of it is short.
// The bundle is ready at its count; a fetch that brings exactly the count is short again a minute later, since the
// way home spends cobblestone (a pillar, a bridge step, a stone tool): 「cobblestone 308個を受信し、採掘場から戻りました」
// was followed by 304/308, 306/308, 305/308, 306/308 and 295/308, a trip to the mine each time (live 2026-12-02
// 00:06-01:31 JST, six trips). Only cobblestone is spent that way; every other part is fetched at its count.
const SLACK = { cobblestone: 32 }

function bundleAmount (step, count) {
  const name = String(step?.nativeItem ?? step?.item ?? '').replace(/^minecraft:/, '')
  return count + (SLACK[name] ?? 0)
}

module.exports = { bundleAmount, SLACK }
