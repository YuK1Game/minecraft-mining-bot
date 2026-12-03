'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { stageChecks } = require('../src/modes/player-stage-checks')

test('the iron stage shows the house batch it is waiting on: ores to mine, ingots to smelt, then the kit', () => {
  const items = [{ name: 'minecraft:raw_iron', count: 24 }, { name: 'minecraft:stick', count: 4 }]
  const rows = stageChecks({ id: 'iron', reached: false }, items, null, { early: { reserveIron: { target: 63, rawTarget: 30 } } })
  const value = label => rows.find(row => row.label.startsWith(label))?.value
  assert.equal(value('いまの作業 1'), '24 / 30 個')
  assert.equal(value('いまの作業 2'), '0 / 63 個')
  assert.ok(value('いまの作業 3'))
})

test('without a house batch the iron stage shows only the pickaxe and its parts', () => {
  const rows = stageChecks({ id: 'iron', reached: false }, [{ name: 'minecraft:raw_iron', count: 3 }], null, {})
  assert.equal(rows.length, 2)
})

test('diamond progress follows its actual layer and never counts the shallow iron landing or storage', () => {
  const { createMineGeometry } = require('../src/modes/mining/mine-geometry')
  const plan = createMineGeometry({ scope: { profile: 'test', realmId: '1', dimension: 'overworld' }, anchor: { x: 0, z: 0 }, surfaceY: 64, upperY: 48, lowerY: 36 })
  plan.layers.find(layer => layer.id === 'lower').stacked = true
  const ironPairs = plan.storage.find(room => room.layer === 'lower').pairs
  const branch = { plan, shaft: { landings: { upper: true, lower: true }, dugDepth: 36 },
    storage: { pairs: Object.fromEntries(ironPairs.map(pair => [pair.id, { positions: pair.positions, slots: 54 }])) } }
  const record = { early: { mine: { branch } } }
  const rows = () => stageChecks({ id: 'diamond', reached: false }, [], null, record)
  assert.equal(rows().find(row => row.label.startsWith('3.')).status, 'pending')
  assert.equal(rows().find(row => row.label.startsWith('4.')).status, 'pending')
  assert.equal(rows().find(row => row.label.startsWith('4.')).value, '計画待ち')
  plan.layers.push({ id: 'layer-2', y: -55, resources: ['diamond'] })
  branch.request = { layer: 'layer-2', resource: 'diamond', targetHeld: 3 }
  assert.match(rows().find(row => row.label.startsWith('3.')).label, /Y-55/)
  assert.equal(rows().find(row => row.label.startsWith('3.')).status, 'pending')
  branch.shaft.landings['layer-2'] = true
  assert.equal(rows().find(row => row.label.startsWith('3.')).status, 'done')
  assert.match(rows().find(row => row.label.startsWith('いま採掘場')).label, /Y-55/)
})

test('a closed Waterguard shell is not shown as the finished second stage while B2-B4 remain', () => {
  const playerWaterguard = { stage: 'B2', origin: { x: 1, y: 2, z: 3 }, observed: { placements: 906, total: 2000 }, starter: { ready: true, upgrade: { started: true, completed: true } } }
  const rows = stageChecks({ id: 'base', reached: false }, [], null, {}, { shared: { waterguardAutoBuild: true, playerWaterguard } })
  const row = label => rows.find(entry => entry.label.startsWith(label))
  assert.equal(row('2. 同じ場所').status, 'pending')
  assert.match(row('2. 同じ場所').value, /外壁と入口まで完成・いま B2/)
  assert.match(row('水守の倉庫').value, /^2段階目: 外壁と入口は完成・いま B2 設備と収納・設置 906・給水 0（計 906 \/ 2000 手）$/)
})
