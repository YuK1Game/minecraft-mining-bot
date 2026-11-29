'use strict'

// The house a Waterguard dig-and-build walk must not dig through (player-build-walk.js `getHouse`): the registered
// house, and always the origin being built. The house is registered only once the starter is finished, so during the
// build the walk had no house at all and dug the starter's own wall to get in and out, then the wall was placed again
// and dug again until the cobblestone ran out (the dress rehearsal 2026-11-30: 「掘る 2 個」 on every look at local
// (12, 2, 10), then 「supply.withdraw」 for more stone).
function walkHouse (ctx, origin) {
  return () => {
    const house = ctx.shared?.playerHouse ?? null
    if (!origin) return house
    return { ...(house ?? {}), origin, protectedOrigins: [house?.origin, ...(house?.protectedOrigins ?? [])].filter(Boolean) }
  }
}

module.exports = { walkHouse }
