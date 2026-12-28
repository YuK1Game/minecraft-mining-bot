'use strict'

// The lid of a covered pit is opened with its pickaxe in the hand, or by hand when there is none
// (src/travel/pit-tool.js `openLid`: the long trip's morning, the ordinary shelter's `uncover` in mode-runtime.js, the
// expedition's rest pit after a climb that left the Bot under the lid).
// Real Realm 2026-12-24 16:01:28-16:10:39 JST, the new world: the long trip dug its night pit at 15:51:30 and was
// stopped under the lid; in the morning the ordinary shelter mined the cobblestone lid at (226, 116, 125) with no
// pickaxe in the hand (a stone pickaxe in the bag): 「プレイヤーモード: 避難の処理に失敗 226,116,125: 適切なツルハシの
// 装備を確認できません: cobblestone」 276 times, the whole morning under the lid, nothing else ran.
// Stand-ins: the server (the lid's cell; a mined lid is air), the mining check (rock needs a pickaxe of its tier in the
// selected slot 0, as actions/mining.js; 'hand_dig' digs plain rock by hand), the inventory's equip (the row goes into
// slot 0). Their success is not the game's.
// Before (main 1ae4535): the shelter's uncover started the mining with the hand as it was, and the refusal ended the
// tick (the first scene's `before`).
const test = require('node:test')
const assert = require('node:assert/strict')
const { openLid } = require('../src/travel/pit-tool')
const { createPlayerShelter } = require('../src/modes/player-shelter')
const { blockRule, toolOf } = require('../src/quarry/quarry-rules')

const full = name => 'minecraft:' + name
const LID = { x: 226, y: 116, z: 125 }
const HAND_ROCK = new Set(['stone', 'cobblestone', 'cobbled_deepslate', 'deepslate', 'netherrack'])
// As at 16:01 JST: cobblestone in the hand (the lid's own block), the stone pickaxe and the sword in the bag.
const BAG = () => [
  { slot: 0, name: full('cobblestone'), count: 64 },
  { slot: 3, name: full('stone_sword'), count: 1, durabilityKnown: true, durabilityRemaining: 120 },
  { slot: 7, name: full('stone_pickaxe'), count: 1, durabilityKnown: true, durabilityRemaining: 98 }
]

function lidWorld ({ bag = BAG(), lid = 'cobblestone', breaks = true, refuse = null } = {}) {
  const w = { bag, lid, starts: [], equips: [], mined: false }
  w.getBlock = (x, y, z) => x === LID.x && y === LID.y && z === LID.z ? { known: true, name: full(w.mined ? 'air' : w.lid), boundingBox: w.mined ? 'empty' : 'block' } : { known: true, name: full('stone'), boundingBox: 'block' }
  w.items = () => w.bag.filter(item => item.count > 0)
  w.hand = () => w.items().find(item => item.slot === 0) ?? null
  w.start = ([cell]) => {
    w.starts.push({ ...cell })
    if (refuse) throw new Error(refuse)
    const name = w.lid, rule = blockRule(full(name)), tool = toolOf(w.hand())
    if (cell.accessPreparation === 'hand_dig') {
      if (!HAND_ROCK.has(name)) throw new Error(`素手で掘るのは普通の石だけです: ${name}`)
    } else if (rule?.needs === 'pickaxe' && !(tool?.kind === 'pickaxe' && tool.tier >= rule.tier)) throw new Error(`適切なツルハシの装備を確認できません: ${name}`)
    if (breaks) w.mined = true
  }
  // Through the inventory into the selected slot: the two rows change places.
  w.equip = async slot => {
    const row = w.bag.find(item => item.slot === slot && item.count > 0), was = w.hand()
    if (!row) throw new Error('持ち替える物がありません。')
    w.equips.push(row.name.replace('minecraft:', ''))
    if (was && was !== row) was.slot = slot
    row.slot = 0
    return { phase: 'completed', slot: 0, sourceSlot: slot, selectedSlotChanged: false }
  }
  w.ports = (extra = {}) => ({ getBlock: w.getBlock, items: w.items, hand: w.hand, equip: w.equip, start: w.start, sleep: async () => {}, ...extra })
  return w
}

test('as at 16:01:28 JST: a cobblestone lid with cobblestone in the hand: the stone pickaxe is held first and the lid is mined', async () => {
  const before = lidWorld()
  assert.throws(() => before.start([LID]), /適切なツルハシの装備を確認できません: cobblestone/, 'the old uncover: the hand as it was')
  const w = lidWorld()
  assert.deepEqual(await openLid(LID, w.ports()), { ok: true })
  assert.deepEqual(w.equips, ['stone_pickaxe'])
  assert.deepEqual(w.starts, [LID], 'one start, with the pickaxe in the hand')
  assert.equal(w.getBlock(LID.x, LID.y, LID.z).name, full('air'))
})

test('a full pack still opens the travel lid and waits for a received air block', async () => {
  const w = lidWorld({ lid: 'dirt', bag: Array.from({ length: 36 }, (_, slot) => ({ slot, name: full('dirt'), count: 64 })) })
  assert.equal((await openLid(LID, w.ports())).ok, true)
  assert.equal(w.starts[0].travelStep, true)
})

test('with no pickaxe at all the cobblestone lid is dug by hand; a lid no tool is needed for leaves the hand alone', async () => {
  const bare = lidWorld({ bag: [{ slot: 0, name: full('cobblestone'), count: 64 }] })
  assert.deepEqual(await openLid(LID, bare.ports()), { ok: true })
  assert.deepEqual(bare.equips, [])
  assert.deepEqual(bare.starts, [LID, { ...LID, accessPreparation: 'hand_dig' }])
  const dirt = lidWorld({ lid: 'dirt' })
  assert.deepEqual(await openLid(LID, dirt.ports()), { ok: true })
  assert.deepEqual(dirt.equips, [], 'dirt needs no pickaxe')
  assert.deepEqual(dirt.starts, [LID])
})

test('a lid already open starts nothing; another refusal is not tried by hand; a mining that never opens it is said so', async () => {
  const open = lidWorld()
  open.mined = true
  assert.deepEqual(await openLid(LID, open.ports()), { ok: true })
  assert.deepEqual(open.starts, [])
  const busy = lidWorld({ refuse: '前の採掘を待っています。' })
  assert.deepEqual(await openLid(LID, busy.ports()), { ok: false, reason: 'LID_REFUSED', refused: '前の採掘を待っています。' })
  assert.equal(busy.starts.length, 1)
  const stuck = lidWorld({ breaks: false })
  assert.deepEqual(await openLid(LID, stuck.ports({ polls: 3 })), { ok: false, reason: 'LID_UNCONFIRMED' })
  const gone = lidWorld()
  assert.deepEqual(await openLid(LID, gone.ports({ cancelled: () => true })), { ok: false, reason: 'CANCELLED' })
  assert.deepEqual(gone.starts, [])
})

test("the ordinary shelter leaves the long trip's pit in the morning through the lid", async () => {
  const w = lidWorld()
  const lines = [], starts = []
  const shared = { playerWanted: true, travelNight: { cover: { ...LID }, reason: 'night', pitTried: 0 } }
  const shelter = createPlayerShelter({
    getMode: () => 'player', shared, log: line => lines.push(line),
    agent: { objective: {}, start: async options => { starts.push(options) }, stop: () => {}, running: () => false },
    getClock: () => ({ time: 1000, source: 'server_sync_world_clocks' }), getVitals: () => ({ health: 19.5, hunger: 20 }),
    dig: async () => ({ ok: false }), uncover: async cover => (await openLid(cover, w.ports())).ok
  })
  assert.equal(shelter.status().active, true)
  assert.deepEqual(await shelter.tick(), { action: 'leave' })
  assert.deepEqual(lines, ['プレイヤーモード: 朝になったので穴を出て続けます'])
  assert.equal(shared.travelNight.cover, null)
  assert.equal(shelter.status().active, false)
  assert.equal(starts.length, 1, 'the play starts again')
})
