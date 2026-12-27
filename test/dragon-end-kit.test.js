'use strict'

// The End's kit while the server keeps the inventory over a death (src/modes/keep-inventory.js): working iron or
// better is enough, half the arrows, food and cobblestone lets the Bot go, and no kit waits for ever on a count that
// does not rise. The diamond kit asks for twenty-nine diamonds and 128 arrows; the Bot was in iron after the kit lost
// on 2026-12-06, and the rules that let the nether go in stood only in the nether's kit.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createDragonSupplies } = require('../src/modes/dragon-supplies')
const { countOrBetter } = require('../src/modes/dragon-supply-kit')

const full = name => 'minecraft:' + name
function supplies (bag, { keep = true, wornNames = ['iron_helmet', 'diamond_chestplate', 'iron_leggings', 'iron_boots'], now = null, shared = null } = {}) {
  const items = bag.map(([name, count], slot) => ({ slot, name: full(name), count }))
  const lines = [], asked = []
  const ctx = { operations: { perception: { entities: () => [] } },
    runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => ({ known: true, items: items.map(i => ({ ...i })) }),
      host: () => ({ meta: { startGame: { gamerules: keep ? [{ name: 'keepinventory', value: true }] : [] } } }),
      armor: () => ({ known: true, worn: wornNames.map(n => ({ name: full(n), count: 1 })) }) },
    getBlock: () => null, cancelled: () => false, getFeet: () => ({ x: 0, y: 64, z: 0 }), shared: shared ?? { playerChestMemory: { seen: new Map() } }, ...(now ? { now } : {}),
    memory: { early: {} }, log: line => lines.push(line), judge: { need: (name, have, target) => { asked.push([name, target]) } } }
  return { s: createDragonSupplies(ctx), lines, asked }
}
const base = [['diamond_pickaxe', 1], ['iron_sword', 1], ['shield', 1], ['water_bucket', 1], ['bow', 1]]

test('a better piece counts as the iron one', () => {
  assert.equal(countOrBetter('iron_helmet', [{ name: full('diamond_helmet'), count: 1 }]), 1)
  assert.equal(countOrBetter('shield', [{ name: full('diamond_helmet'), count: 1 }]), 0)
})

test('under keepInventory the End kit is done in iron with half the arrows, food and cobblestone', async () => {
  const { s } = supplies([...base, ['cooked_beef', 16], ['arrow', 64], ['cobblestone', 64]])
  const out = await s.prepare('end')
  assert.equal(out.done, true, out.reason)
})

test('before the stronghold trip, rebuild the diamond pick first without reducing the full end kit', async () => {
  const { end, orderForMine, endLight } = require('../src/modes/dragon-supply-kit')
  const ctx = { memory: { stage: 'stronghold', stronghold: {} }, shared: { expeditionStarterOnly: true } }
  const kit = orderForMine(ctx, end)
  assert.deepEqual(kit.slice(0, 2), [['diamond_pickaxe', 1], ['diamond_sword', 1]])
  assert.deepEqual(Object.fromEntries(kit), Object.fromEntries(end))
  assert.equal(orderForMine(ctx, endLight), endLight)
  ctx.memory.stronghold.departed = true
  assert.equal(orderForMine(ctx, end), end)
})

test('without the rule the End kit still asks for the diamond pieces', async () => {
  const { s, asked } = supplies([...base, ['cooked_beef', 32], ['arrow', 128], ['cobblestone', 128]], { keep: false })
  const out = await s.prepare('end').catch(error => ({ error }))
  assert.notEqual(out.done, true)
  assert.ok(asked.some(([name]) => /^diamond/.test(name)), JSON.stringify(asked))
})

test('arrows of the End kit that do not rise for ten minutes are not waited for above thirty-two, and are below', async () => {
  let clock = 1000
  const shared = { playerChestMemory: { seen: new Map() } }
  const at = arrows => supplies([...base, ['cooked_beef', 32], ['arrow', arrows], ['cobblestone', 128]], { now: () => clock, shared })
  assert.notEqual((await at(40).s.prepare('end').catch(error => ({ error }))).done, true, 'first look: arrows are made')
  // Ten minutes of the kit's own looks (supply-stall-watch.js counts a look at a time).
  let late = null, out = null
  for (let i = 0; i < 22 && !out?.done; i++) { clock += 30000; late = at(40); out = await late.s.prepare('end').catch(error => ({ error })) }
  assert.equal(out.done, true, out.reason)
  assert.ok(late.lines.some(line => /遠征用の arrow が 10 分増えない/.test(line)), late.lines.join('\n'))
  const few = { playerChestMemory: { seen: new Map() } }
  const low = arrows => supplies([...base, ['cooked_beef', 32], ['arrow', arrows], ['cobblestone', 128]], { now: () => clock, shared: few })
  await low(10).s.prepare('end').catch(() => null)
  for (let i = 0; i < 22; i++) { clock += 30000; await low(10).s.prepare('end').catch(() => null) }
  assert.notEqual((await low(10).s.prepare('end').catch(error => ({ error }))).done, true, 'ten arrows are not a fight')
})

// Live 2026-12-11 20:34 JST: 38 m short of the mine with three cooked fish and hunger 20, the food-first rule turned
// the Bot 100 m back to the waterside. At home it asks four; away it asks only with nothing to eat.
test('a branch below the home does not restart the surface food errand when the player eats underground', async () => {
  for (const kind of ['nether', 'end']) {
    const shared = { playerChestMemory: { seen: new Map() }, playerHouse: { origin: { x: -8, y: 111, z: -8 } } }
    const check = async count => {
      const { s, lines } = supplies([...base, ['cooked_cod', count]], { shared })
      await s.prepare(kind).catch(() => null)
      return lines.some(line => /装備を集めに出る前に/.test(line))
    }
    assert.equal(await check(3), false, 'three meals below home after reconnect')
    assert.equal(await check(4), false)
    assert.equal(await check(3), false)
    assert.equal(shared.dragonFoodFirstMet, true)
    assert.equal(await check(0), true, 'empty still requires food')
    shared.playerHouse.origin.y = 64
    assert.equal(await check(3), true, 'back in the house')
  }
})

test('food first is asked at home, or away with nothing to eat; not away with some carried', async () => {
  const kit = [...base, ['arrow', 64], ['cobblestone', 64]]
  const said = async (bag, origin) => {
    const shared = { playerChestMemory: { seen: new Map() }, ...(origin ? { playerHouse: { origin } } : {}) }
    const { s, lines } = supplies(bag, { shared })
    await s.prepare('end').catch(() => null)
    return lines.some(line => /装備を集めに出る前に/.test(line))
  }
  assert.equal(await said([...kit, ['cooked_cod', 3]], { x: -3, y: 64, z: -3 }), true, 'at home')
  assert.equal(await said([...kit, ['cooked_cod', 3]], { x: 200, y: 64, z: 200 }), false, 'away, three carried')
  assert.equal(await said(kit, { x: 200, y: 64, z: 200 }), true, 'away, nothing to eat')
})

// Live 2026-12-11 20:54:55 JST: 49 m out with one fish eaten on the way (4 → 3), the rule turned the Bot back again.
test('a walk that set out with four food is not turned back at three until nothing is left or it is in the house', async () => {
  const kit = [...base, ['arrow', 64], ['cobblestone', 64]]
  const shared = { playerChestMemory: { seen: new Map() }, playerHouse: { origin: { x: -30, y: 64, z: -30 } } }
  const said = async bag => {
    const { s, lines } = supplies(bag, { shared })
    await s.prepare('end').catch(() => null)
    return lines.some(line => /装備を集めに出る前に/.test(line))
  }
  assert.equal(await said([...kit, ['cooked_cod', 4]]), false)
  assert.equal(await said([...kit, ['cooked_cod', 3]]), false, 'set out with four, one eaten')
  assert.equal(await said(kit), true, 'nothing left')
  shared.playerHouse.origin = { x: -8, y: 64, z: -8 }
  assert.equal(await said([...kit, ['cooked_cod', 3]]), true, 'back in the house')
})

// Live 2026-12-11 23:19:43 JST: one meal took the End kit's food 16 → 15 and the arrows at 59/64 were dropped for
// fishing again.
test('a count of the kit once at its half stays passed down to three eighths', async () => {
  const shared = { playerChestMemory: { seen: new Map() } }
  const kit = [...base, ['arrow', 64], ['cobblestone', 64]]
  const asks = async food => {
    const { s, asked } = supplies([...kit, ['cooked_cod', food]], { shared })
    await s.prepare('end').catch(() => null)
    return asked.map(([name]) => name)
  }
  assert.equal((await asks(16)).includes('food'), false, 'at its half')
  assert.equal((await asks(15)).includes('food'), false, 'one eaten: still passed')
  assert.equal((await asks(11)).includes('food'), true, 'under three eighths it is asked again')
})
