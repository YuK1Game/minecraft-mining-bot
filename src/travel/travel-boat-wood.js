'use strict'

// Whether long travel may stop between legs to cut logs for a new boat.
// In player play the trip only makes a boat from logs already held: the play
// gathers its own wood (player-supply, the house), and on a trip to sand the
// boat step tried 40 trees it could not walk beside for two minutes and the
// trip was given up 54 m short (live 2026-11-17 13:42-13:45 JST).
function gatherBoatLogs (shared) {
  return shared?.playerWanted !== true
}

// Whether a trip makes a boat at all. Nothing in the Bot rides one: the boat is part of the long-travel kit carried
// for the operator. In player play every trip that set out with logs in the bag made a new one (five planks), the
// mine's store took it, and the next trip made the next: 27 boats filled the 54 slots of the mine's large chest at
// (15279, 32, 11552) and the cargo could not be put away, while the base's expansion waited for 13 logs (live
// 2026-12-01 16:13 - 12-02 00:12 JST, owner: 「めっちゃボートあるけどなんで？」).
function makesBoat (shared) {
  return shared?.botMode !== 'player'
}

module.exports = { gatherBoatLogs, makesBoat }
