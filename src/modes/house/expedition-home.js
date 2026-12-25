'use strict'

// A survival expedition can use the iron-free house for its whole trip.
// A conversion or migration already in progress still owns its work.
function starterRoute (enabled, state) {
  const prior = state?.previousHouse
  return enabled === true && !state?.done && (!state?.origin || !!state.starter) &&
    !state?.starter?.upgrade?.started && !state?.starter?.upgrade?.completed &&
    !state?.migration?.started && !(prior?.origin && (prior.done || prior.built || prior.spawn))
}

function starterHome (state) {
  return !!(state?.operational && state.adopted && state.starter?.ready)
}

module.exports = { starterRoute, starterHome }
