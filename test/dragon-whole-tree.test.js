'use strict'

// The expedition cuts a tree it has begun down to its last log (src/modes/dragon-tree.js; `collect` in
// dragon-supply-gather.js records the tree, the runtime's step in dragon-runtime.js finishes it before other work).
// The user's rule, 2026-11-15: 「木は１本ずつ採取してください（上の方の原木もすべて）、じゃないと中途半端に木がなく
// なって見栄えが悪いです」. The expedition took single logs (fuel, the sticks of a stone pickaxe: the test of that in
// dragon-dig-tool.test.js ends with one log of four mined) and left the rest of the trunk standing.
// The ground is the forest floor received on the real Realm 2026-11-20 14:42 JST (test/fixtures/tree-top-stuck.json).
// Real here: the expedition's runtime (dragon-runtime.js: the step's order, the goal's ledger, the saved record),
// the gathering (`collect`), dragon-tree.js, player-scaffold.js, the scaffold's hands, the navigation's planner and
// physics. Stand-ins: the early step (it asks for one log, then says it does its next work), the server
// (helpers/dig-world.js: no pillar step is answered, so the scaffold stacks nothing). Its success is not the game's.
// Before (main 493f401, the first scene): the next work begins at the second look with three of the oak's four logs
// standing.
const test = require('node:test')
const assert = require('node:assert/strict')
const { collect } = require('../src/modes/dragon-supply-gather')
const { treeAt, finishTree, MAX } = require('../src/modes/dragon-tree')
const { createDigWorld } = require('./helpers/dig-world')
const { createWorld } = require('./helpers/dragon-goal-world')
const { createReturnSim } = require('./helpers/player-return-sim')
const { inside } = require('../src/modes/house/house-exit')
const forest = require('./fixtures/tree-top-stuck.json')

const full = name => 'minecraft:' + name
const within = (x, z) => x >= forest.x0 && x <= forest.x0 + 14 && z >= forest.z0 && z <= forest.z0 + 14
const OAK = [66, 67, 68, 69].map(y => ({ x: 9884, y, z: 10158 }))
const BEGUN = /この木を最後まで伐ります（原木 (\d+) 個）/, DOWN = /木を1本伐り終えました（原木 (\d+) 個）/, LEFT = /届かない原木が (\d+) 個残りました/

test('a request for logs walks through the received open door before searching outdoors', async () => {
  const origin = { x: 0, y: 64, z: 0 }
  const sim = createReturnSim({ feet: { x: 3.5, y: 65, z: 4.5 } })
  const house = sim.buildHouse(origin)
  const { hands } = sim.mount()
  const lines = []
  await collect({
    shared: { playerHouse: house },
    runtime: { raw: () => ({ dimension: 'overworld' }) },
    operations: sim.operations, getBlock: sim.getBlock, getFeet: sim.getFeet, hands, sleep: sim.sleep, now: sim.now,
    cancelled: () => !inside(origin, sim.getFeet()),
    log: line => lines.push(line)
  }, 'log')
  assert.equal(inside(origin, sim.getFeet()), false)
  assert.equal(sim.events.filter(event => event.kind === 'door').length, 1)
  assert.ok(lines.some(line => line.includes('家のドアから外へ出ました')))
})

// The expedition over the forest: its step asks for `want` logs, then does "its next work". `banked`: logs a
// remembered chest holds; with a dozen the wood reserve is met and one tree is the whole work (wood-reserve.js).
async function expedition (t, { scene = forest, feet = { x: 9887.5, y: 65, z: 10158.5 }, want = 1, banked = 12 } = {}) {
  const items = [{ slot: 0, name: full('stone_sword'), count: 1, durabilityKnown: true, durabilityRemaining: 89 }, { slot: 1, name: full('stone_pickaxe'), count: 1, durabilityKnown: true, durabilityRemaining: 100 }]
  const dig = createDigWorld({ ...scene, feet }, { items, logs: true, outside: (x, y, z) => within(x, z) ? (y < 63 ? 'stone' : 'air') : null })
  const standing = cells => cells.filter(cell => /_log$/.test(dig.getBlock(cell.x, cell.y, cell.z).name ?? '')).length
  const w = await createWorld(t, {
    getBlock: dig.getBlock,
    live: () => ({ position: dig.ctx.getFeet(), inventory: dig.ctx.runtime.inventory(), heldItem: dig.ctx.runtime.raw().heldItem }),
    ports: (signal, shared) => {
      // In a chest of the home: the rooms of the mines do not count as wood at hand.
      const home = shared.playerHouse?.origin ?? { x: 9000, y: 64, z: 9000 }
      if (banked > 0) (shared.playerChestMemory ??= { seen: new Map() }).seen.set(`${home.x + 3},${home.y},${home.z + 3}`, [{ slot: 0, name: full('oak_log'), count: banked }])
      return { ...dig.ctx, shared, cancelled: () => signal.aborted, log: line => w.lines.push(line), goal: undefined }
    },
    step: async ctx => {
      if (dig.count('oak_log') + dig.count('birch_log') < want) { await collect(ctx, 'log'); return { done: false, reason: '原木を集めています。' } }
      w.next ??= { looks: 0, standing: w.tree ? standing(w.tree) : null }
      w.next.looks++
      return { done: false, reason: '次の作業をしています。' }
    }
  })
  Object.assign(w, { dig, standing })
  return w
}

test('rearming after a nether death still finishes the tree begun for the workshop before resuming the iron request', async t => {
  const w = await expedition(t)
  const first = w.step
  w.step = async ctx => {
    const out = await first(ctx)
    if (ctx.shared.playerTree?.by === 'expedition') {
      ctx.memory.stage = 'nether'
      ctx.memory.recovery = { rearm: true, dimension: 'nether', lootChecked: true, gather: { name: 'iron_helmet', count: 1 } }
      ctx.memory.lootRecovery = { dimension: 'nether', at: w.at }
    }
    return out
  }
  await w.pass(10000, { tickMs: 2000 })
  const log = w.lines.slice(-8).join('\n')
  assert.equal(w.said(BEGUN).length, 1, log)
  assert.equal(w.standing(OAK), 0, log)
  assert.equal(w.dig.count('oak_log'), 4)
  assert.equal(w.shared.playerTree, undefined)
})

test('a log taken for the expedition is the first of its tree: the tree is down before the next work begins', async t => {
  const w = await expedition(t)
  w.tree = OAK
  assert.equal(w.standing(OAK), 4)
  await w.pass(60000, { tickMs: 2000 })
  const log = w.lines.join('\n')
  assert.ok(w.next, `the next work was reached\n${log}`)
  assert.equal(w.next.standing, 0, `logs of the oak standing when the next work began\n${log}`)
  assert.deepEqual(w.dig.minedNames.filter(name => /_log$/.test(name)), ['oak_log', 'oak_log', 'oak_log', 'oak_log'], log)
  assert.ok(w.dig.minedNames.filter(name => !/_log$/.test(name)).every(name => /_leaves$/.test(name)), w.dig.minedNames.join(' '))
  assert.equal(w.dig.count('oak_log'), 4)
  assert.equal(w.said(BEGUN).length, 1, log)
  assert.equal(BEGUN.exec(w.said(BEGUN)[0])[1], '4')
  assert.equal(w.said(DOWN).length, 1, log)
  assert.equal(w.shared.playerTree, undefined)
  // No other tree was touched.
  assert.equal(w.said(LEFT).length, 0)
  // Blocking leaves are cleared via tree_access without digging ground around the trunk (user spec 2026-11-27).
  assert.equal(w.dig.getBlock(9884, 65, 10158).boundingBox, 'block', 'the ground under the trunk')
  assert.ok(w.dig.cell().y <= 66, `not on the leaves: ${JSON.stringify(w.dig.cell())}`)
})

// Live 2026-12-09 19:34-19:47 JST: no log, plank or stick carried or banked, 「stone_pickaxe 2/3 ← stick 0/2 ← planks
// 0/2 ← log 0/1」, the fourth search for one log that day. With no wood at hand the trees next to the first one are
// felled on the same trip until a dozen logs are carried (wood-reserve.js); each one whole.
test('with no wood carried or banked the trip fells the trees next to the first until a dozen logs are carried', async t => {
  const MORE = /木材の蓄えが原木 (\d+) 個分（目安 12 個）のため、近くの木をもう 1 本伐ります（原木 (\d+) 個・/
  const w = await expedition(t, { banked: 0 })
  w.tree = OAK
  await w.pass(240000, { tickMs: 2000 })
  const log = w.lines.join('\n')
  assert.ok(w.next, `the next work was reached\n${log}`)
  assert.equal(w.next.standing, 0, log)
  const more = w.said(MORE).map(line => MORE.exec(line).slice(1).map(Number))
  assert.ok(more.length >= 1 && more.length <= 3, log)
  assert.equal(more[0][0], 4, 'the oak\'s four logs were the wood at hand')
  const logs = w.dig.minedNames.filter(name => /_log$/.test(name)).length
  assert.ok(logs >= 12, `logs carried: ${logs}\n${log}`)
  assert.equal(w.said(DOWN).length, more.length + 1, log)
  assert.equal(w.said(LEFT).length, 0, log)
  assert.equal(w.shared.playerTree, undefined)
  assert.equal(w.shared.woodReserve, undefined)
  // Every tree that was begun is down: no log of the trees named in the lines is left standing.
  assert.ok(w.dig.minedNames.filter(name => !/_log$/.test(name)).every(name => /_leaves$/.test(name)), w.dig.minedNames.join(' '))
})

// The birch at (9880, 66..72, 10164): seven logs, its leaves from the fifth up. Nothing is dug for it.
test('a tree with room under its crown is cut from where its trunk stood, and no ground is touched', async t => {
  const birch = Array.from({ length: 7 }, (_, i) => ({ x: 9880, y: 66 + i, z: 10164 }))
  const w = await expedition(t, { feet: { x: 9880.5, y: 66, z: 10162.5 } })
  w.tree = birch
  assert.equal(w.standing(birch), 7)
  await w.pass(90000, { tickMs: 2000 })
  const log = w.lines.join('\n')
  assert.ok(w.next, `the next work was reached\n${log}`)
  assert.equal(w.next.standing, 0, log)
  assert.deepEqual(w.dig.minedNames, Array(7).fill('birch_log'), log)
  assert.deepEqual(w.dig.placed, [])
  assert.equal(BEGUN.exec(w.said(BEGUN)[0])[1], '7')
  assert.equal(w.said(DOWN).length, 1, log)
})

test('while an enemy is near the tree waits; it is finished afterwards', async t => {
  const w = await expedition(t)
  w.tree = OAK
  let cut = null
  await w.pass(60000, { tickMs: 2000, each: () => {
    const n = 4 - w.standing(OAK)
    if (n >= 1 && cut === null) { cut = n; w.threatened = true }
  } })
  assert.equal(4 - w.standing(OAK), cut, 'nothing more of it is cut with an enemy near')
  assert.ok(w.shared.playerTree, 'the tree is still recorded')
  w.threatened = false
  await w.pass(60000, { tickMs: 2000 })
  assert.equal(w.standing(OAK), 0, w.lines.join('\n'))
  assert.equal(w.said(DOWN).length, 1)
})

// A trunk taller than the hand reaches from the ground, with no way to stack under it here (the stand-in answers
// no pillar step): what is in reach is cut, the scaffold is tried once, and the rest is left with one line.
test('logs out of reach end the tree after one try of the scaffold, and the next work goes on', async t => {
  const tall = { ...forest, rows: { ...forest.rows } }
  for (let y = 70; y <= 78; y++) {
    const rows = [...(tall.rows[y] ?? Array(15).fill('.'.repeat(15)))]
    rows[7] = rows[7].slice(0, 7) + 'O' + rows[7].slice(8)
    tall.rows[y] = rows
  }
  const trunk = Array.from({ length: 13 }, (_, i) => ({ x: 9884, y: 66 + i, z: 10158 }))
  const w = await expedition(t, { scene: tall })
  w.tree = trunk
  await w.pass(240000, { tickMs: 2000 })
  const log = w.lines.join('\n')
  assert.ok(w.next, `the next work was reached\n${log}`)
  assert.equal(BEGUN.exec(w.said(BEGUN)[0])?.[1], '13', log)
  assert.equal(w.said(/地面から届かない原木のために足場を積みます/).length, 1, log)
  assert.equal(w.said(LEFT).length, 1, log)
  const left = w.standing(trunk)
  assert.ok(left >= 1 && left <= 8, `${left} logs left\n${log}`)
  assert.equal(Number(LEFT.exec(w.said(LEFT)[0])[1]), left)
  assert.equal(w.shared.playerTree, undefined)
  assert.ok(w.next.looks >= 10, 'the next work has the looks after it')
})

test('a tree the ordinary work began is finished by the expedition from the same record', async t => {
  const w = await expedition(t, { want: 0 })
  w.shared.playerTree = { logs: OAK.map(cell => ({ ...cell })), left: 4, misses: 0, progressAt: 0 }
  await w.pass(40000, { tickMs: 2000 })
  assert.equal(w.standing(OAK), 0, w.lines.join('\n'))
  assert.equal(w.said(DOWN).length, 1)
  assert.equal(w.said(BEGUN).length, 0)
})

test('the tree of a log: the logs joined to it, not protected ones, and nothing for a mass of logs', () => {
  const dig = createDigWorld({ ...forest, feet: { x: 9887.5, y: 65, z: 10158.5 } }, { logs: true, outside: () => 'air' })
  assert.deepEqual(treeAt(dig.getBlock, OAK[2]), OAK)
  assert.equal(treeAt(dig.getBlock, { x: 9887, y: 65, z: 10158 }), null, 'not a log')
  assert.deepEqual(treeAt(dig.getBlock, OAK[0], (block, cell) => cell.y === 68), OAK.slice(0, 2), 'a protected log is not part of it, nor what hangs on it')
  const mass = (x, y, z) => ({ known: true, name: full('oak_log'), boundingBox: 'block' })
  assert.equal(treeAt(mass, { x: 0, y: 0, z: 0 }), null)
  assert.ok(MAX >= 64)
})

test('with no tree recorded the step is nothing', async () => {
  const dig = createDigWorld({ ...forest, feet: { x: 9887.5, y: 65, z: 10158.5 } }, { logs: true, outside: () => 'air' })
  assert.equal(await finishTree(dig.ctx), null)
  assert.deepEqual(dig.minedNames, [])
})

test('a trunk wrapped on all four sides by vines clears the blocking vine before cutting the log (live 2026-11-27 11:55 JST)', async t => {
  const scene = { ...forest, legend: { ...forest.legend, v: 'vine' }, rows: { ...forest.rows } }
  for (const y of [66, 67]) {
    const rows = [...scene.rows[y]]
    const put = (col, row, ch) => { rows[row] = rows[row].slice(0, col) + ch + rows[row].slice(col + 1) }
    put(6, 7, 'v'); put(8, 7, 'v'); put(7, 6, 'v'); put(7, 8, 'v')
    scene.rows[y] = rows
  }
  const w = await expedition(t, { scene })
  await w.pass(60000, { tickMs: 2000 })
  assert.equal(w.standing(OAK), 0, `vine-wrapped oak was cut down\n${w.lines.join('\n')}`)
  assert.equal(w.said(DOWN).length, 1, w.lines.join('\n'))
  assert.ok(w.dig.minedNames.includes('vine'), `vine was cleared: ${w.dig.minedNames.join(',')}`)
})

test('a log buried on all six sides by solid ground is excluded from inView, while a log behind leaves stays reachable (user spec 2026-11-27)', () => {
  const { inView } = require('../src/modes/dragon-supply-gather')
  const cells = new Map([
    ['0,69,0', { known: true, name: full('dirt'), boundingBox: 'block', extra: [] }],
    ['0,70,0', { known: true, name: full('oak_log'), boundingBox: 'block', extra: [] }],
    ['0,71,0', { known: true, name: full('grass_block'), boundingBox: 'block', extra: [] }],
    ['1,70,0', { known: true, name: full('dirt'), boundingBox: 'block', extra: [] }],
    ['-1,70,0', { known: true, name: full('dirt'), boundingBox: 'block', extra: [] }],
    ['0,70,1', { known: true, name: full('dirt'), boundingBox: 'block', extra: [] }],
    ['0,70,-1', { known: true, name: full('grass_block'), boundingBox: 'block', extra: [] }],
    ['3,70,0', { known: true, name: full('oak_log'), boundingBox: 'block', extra: [] }]
  ])
  const ctx = {
    shared: {},
    runtime: { raw: () => ({ dimension: 'overworld' }) },
    getFeet: () => ({ x: 2.5, y: 70, z: 0.5 }),
    getBlock: (x, y, z) => cells.get(`${x},${y},${z}`) ?? { known: true, name: full('air'), boundingBox: 'empty', extra: [] }
  }
  const visible = inView(ctx, 'log')
  assert.deepEqual(visible.map(p => `${p.x},${p.y},${p.z}`), ['3,70,0'])
})

test('a log wrapped on all four sides by leaves clears only the blocking leaf before cutting the log (user spec 2026-11-27)', async t => {
  const scene = { ...forest, legend: { ...forest.legend, L: 'oak_leaves' }, rows: { ...forest.rows } }
  for (const y of [66, 67]) {
    const rows = [...scene.rows[y]]
    const put = (col, row, ch) => { rows[row] = rows[row].slice(0, col) + ch + rows[row].slice(col + 1) }
    put(6, 7, 'L'); put(8, 7, 'L'); put(7, 6, 'L'); put(7, 8, 'L')
    scene.rows[y] = rows
  }
  const w = await expedition(t, { scene })
  await w.pass(60000, { tickMs: 2000 })
  assert.equal(w.standing(OAK), 0, `leaf-wrapped oak was cut down\n${w.lines.join('\n')}`)
  assert.equal(w.said(DOWN).length, 1, w.lines.join('\n'))
  assert.ok(w.dig.minedNames.includes('oak_leaves'), `blocking leaf was cleared: ${w.dig.minedNames.join(',')}`)
})

// Live 2026-12-09 20:43-20:45 JST by the overworld gate (15462, 72, 11654): the Bot stood at Y72 with an oak's trunk
// from Y63 up one block away and nine below, no walk down; each log answered 「射程内の採掘面への視線が遮られているか、
// 未取得です」 and the tree was passed over, as two more were, with the tunnel's pickaxes waiting on a stick.
test('a tree with no walk to its foot is reached by the dig-and-stack road, and felled from the foot', async t => {
  // A stone shelf six high along the west side, the Bot on its edge; grass below with an oak six cells east.
  const X = forest.x0, Z = forest.z0
  const row = fill => Array.from({ length: 15 }, (_, z) => Array.from({ length: 15 }, (_, x) => fill(x, z)).join(''))
  const shelf = x => x <= 4
  const trunk = (x, z) => x === 10 && z === 7
  const crown = (x, z, r) => Math.abs(x - 10) <= r && Math.abs(z - 7) <= r && !trunk(x, z)
  const rows = {
    63: row(() => 'd'),
    64: row(() => 'g'),
    65: row((x, z) => shelf(x) ? 's' : trunk(x, z) ? 'O' : '.'),
    66: row((x, z) => shelf(x) ? 's' : trunk(x, z) ? 'O' : '.'),
    67: row((x, z) => shelf(x) ? 's' : trunk(x, z) ? 'O' : crown(x, z, 2) ? 'o' : '.'),
    68: row((x, z) => shelf(x) ? 's' : trunk(x, z) ? 'O' : crown(x, z, 2) ? 'o' : '.'),
    69: row((x, z) => shelf(x) ? 's' : trunk(x, z) || crown(x, z, 1) ? 'o' : '.'),
    70: row(x => shelf(x) ? 's' : '.'),
    71: row(() => '.'), 72: row(() => '.'), 73: row(() => '.')
  }
  const scene = { x0: X, z0: Z, legend: { '.': 'air', d: 'dirt', g: 'grass_block', s: 'stone', O: 'oak_log', o: 'oak_leaves' }, rows }
  const oak = [65, 66, 67, 68].map(y => ({ x: X + 10, y, z: Z + 7 }))
  const w = await expedition(t, { scene, feet: { x: X + 4.5, y: 71, z: Z + 7.5 } })
  w.tree = oak
  assert.equal(w.standing(oak), 4)
  await w.pass(120000, { tickMs: 2000 })
  const log = w.lines.join('\n')
  assert.match(log, /原木 \(\d+, 65, \d+\) の根元へ歩く道がないため、掘る・積む道で幹の横へ向かいます/)
  assert.ok(w.next, `the next work was reached\n${log}`)
  assert.equal(w.next.standing, 0, log)
  assert.equal(w.dig.count('oak_log'), 4, log)
  assert.equal(w.said(DOWN).length, 1, log)
  assert.equal(w.said(LEFT).length, 0, log)
})
