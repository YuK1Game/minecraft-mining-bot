'use strict'

// The fight's turn, given to a walk for a few seconds in the nether and given back when the walk does not go.
//
// `shared.gateRetreat = { until }` makes the fight stand down (combat-coordinator.js `yieldToGate`): made for the walk
// back through the gate's magma cubes, then used by the tunnel's refuge and the pit by the blazes' spawner. Each
// writer set it before its walk and none took it back: a walk the hands refused left the Bot with no walk and no
// sword for the rest of the yield. Three deaths in half an hour had that shape (live 2026-12-10 JST): 05:22:37 the
// refuge walk refused (「Settling exceeds the bounded horizontal displacement」), a skeleton at 1.8 m, dead at
// 05:22:43; 05:42:10 and 05:49:22 the gate walk refused (「No safe route found」), a wither skeleton at 1.0 m and a
// blaze at 1.1 m, dead three seconds later, no swing in either.
//
// `give` before a walk that leads away from the enemy; `back` when that walk, or the dig it was for, was refused.
const give = (shared, ms, now = Date.now()) => { if (shared) shared.gateRetreat = { until: now + ms } }
const back = shared => { if (shared?.gateRetreat) delete shared.gateRetreat }

module.exports = { give, back }
