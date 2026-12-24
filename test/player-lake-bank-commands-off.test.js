'use strict'

// The new world's lake bank (live 2026-12-24 08:36-09:29 JST): the Bot stood dry on the bank at (206.6, 65, 161.5), the
// last position the server had sent lay in the lake 3 m off, and the server refused every command
// (commands.generic.disabled). Each try of the long trip ended 「水から上がれないため、長距離移動を始めません」 for 53
// minutes. Here the same pieces the player mode wires together: the position witness, the water exit's origin check and
// shore proof, and the departure.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createServerPositionVerifier, observedScope } = require('../src/movement/server-position-verifier')
const { reconcileCrossingOrigin } = require('../src/modes/house/crossing-origin')
const { createPlayerWater } = require('../src/modes/player-water')
const { departPlayer, confirmDeparture } = require('../src/modes/player-departure')
const { dryStart } = require('../src/modes/travel-dry-start')

const EYE = 1.62
// The lake east of x 207 (water y61-64 over a stone bed), the bank west of it (stone up to y64, air above).
function getBlock (x, y, z) {
  if (y >= 65) return { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  if (x >= 207 && y >= 61) return { known: true, name: 'minecraft:water', boundingBox: 'empty' }
  return { known: true, name: 'minecraft:stone', boundingBox: 'block' }
}

function scene () {
  let clock = 50000, sent = 0
  const lines = []
  const state = {
    profile: 'bot', realm: { id: 'r' }, connectionId: 'c1', startedAt: 's1', dimension: 'overworld', runtimeEntityId: '41', playerName: 'Bot',
    lifecycle: { deathId: 1 }, phase: 'spawned', health: 20,
    // The working pose: predicted on the bank, uncorrected since. The received one: the lake, three metres off.
    position: { x: 206.6, y: 65 + EYE, z: 161.5 }, positionSource: 'client_prediction', positionServerConfirmed: false,
    rawServerPosition: { x: 207.6, y: 63 + EYE, z: 159.5 }, rawServerPositionUpdatedAt: '2026-12-23T23:34:50.000Z'
  }
  const now = () => clock
  const sleep = ms => { clock += ms; return new Promise(resolve => setImmediate(resolve)) }
  let verifier = null
  // Cheats off: every command is answered with commands.generic.disabled.
  const client = {
    queue: (name, packet) => {
      sent++
      setImmediate(() => verifier.applyPacket('command_output', { origin: structuredClone(packet.origin), output_type: 'all_output', success_count: 0, output: [{ message_id: 'commands.generic.disabled', success: false, parameters: [] }], has_data: false }))
    }
  }
  verifier = createServerPositionVerifier({ client, getState: () => structuredClone(state), now, sleep, log: line => lines.push(line) })
  const runtime = {
    raw: () => ({ dimension: 'overworld', positionUpdatedAt: state.rawServerPositionUpdatedAt }),
    motion: () => ({ phase: 'idle' }),
    mineState: () => structuredClone(state),
    mineConfirmPosition: (at, options) => verifier.confirm(at, options),
    discardPrediction: () => false
  }
  const feet = p => ({ x: p.x, y: p.y - EYE, z: p.z })
  const water = createPlayerWater({
    getMode: () => 'player', shared: { playerWanted: true }, agent: {}, scope: () => 'life1', getBlock,
    getPosition: () => feet(state.position), getConfirmedPosition: () => feet(state.rawServerPosition), getConfirmedStamp: () => state.rawServerPositionUpdatedAt,
    // As mode-runtime.js wires them.
    proveDryExit: async (at, { radius, current }) => {
      if (!current()) return null
      const value = observedScope(runtime.mineState())
      const proof = await runtime.mineConfirmPosition(at, { radius, operationId: 'player_water_dry_shore' })
      return current() && observedScope(runtime.mineState()) === value && proof?.scope === value ? proof : null
    },
    reconcileExitOrigin: current => reconcileCrossingOrigin({
      mineState: runtime.mineState, mineConfirmPosition: (at, options) => current() ? runtime.mineConfirmPosition(at, options) : null,
      discardPrediction: () => false
    }, { log: line => lines.push(line) }),
    moving: () => false, start: async () => {}, blocked: () => false,
    log: line => lines.push(line), now, sleep
  })
  let trips = 0
  const landing = { scope: () => 'life1', confirmedDry: () => water.confirmedDry(), confirmStand: cancelled => confirmDeparture({ runtime, getBlock, getFeet: () => feet(state.position), cancelled }) }
  const depart = () => departPlayer({
    input: { destination: { x: -462, z: 143 } }, aborted: () => false, landing, canPack: () => false, pack: async () => {}, leave: async () => {},
    stillInside: () => false, dry: () => dryStart({ needed: () => water.needed(), exit: () => water.exit(() => false), ready: () => true, log: line => lines.push(line), sleep }),
    waterNeeded: () => water.needed(), travel: async () => { trips++; return { ok: true } }
  })
  return { state, water, depart, lines, trips: () => trips, sent: () => sent, advance: ms => { clock += ms } }
}

test('commands off: on the dry bank with the last received position in the lake, the trip starts and the bank is not called wet again', async () => {
  const f = scene()
  assert.equal(f.water.needed(), true, 'the stale received position in the lake says "in the water" at first')
  await f.depart()
  assert.equal(f.trips(), 1, 'the long trip starts from the bank')
  assert.ok(f.lines.some(line => /移動の起点を照合: working=true received=false/.test(line)), f.lines.join('\n'))
  assert.ok(f.lines.some(line => /岸の安全な足場と現在位置をサーバーの応答で確認しました/.test(line)))
  assert.ok(f.lines.some(line => /水から上がりました/.test(line)))
  assert.equal(f.lines.filter(line => /コマンドが無効/.test(line)).length, 1)
  assert.equal(f.sent(), 1, 'one command, refused; the rest is answered without commands')
  // Minutes later on the same bank, with nothing new received: no new exit, the next trip starts at once.
  f.advance(5 * 60000)
  assert.equal(f.water.needed(), false)
  const before = f.lines.length
  await f.depart()
  assert.equal(f.trips(), 2)
  assert.equal(f.lines.slice(before).some(line => /水から上がります/.test(line)), false)
  // A newly received position in the lake counts again.
  f.state.rawServerPositionUpdatedAt = '2026-12-23T23:40:00.000Z'
  assert.equal(f.water.needed(), true)
})

test('commands off: in the lake itself the bank is never proved from the working pose', async () => {
  const f = scene()
  // The working pose in the water as well.
  f.state.position = { x: 208.5, y: 63 + EYE, z: 160.5 }
  assert.equal(f.water.needed(), true)
  await assert.rejects(f.depart(), error => error.code === 'WATER_EXIT_FAILED')
  assert.equal(f.trips(), 0)
  assert.equal(f.water.needed(), true)
})
