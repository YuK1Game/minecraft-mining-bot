'use strict'

// A block of the Bot's own left in a cell of the blueprint is cleared before that cell is built
// (src/modes/house/waterguard-place.js `place`, `stray`).
// Live 2026-12-02 08:37-08:42 JST: only two steps were in turn and neither could be done. stairs-2-3-0 had the scaffold
// dirt of the way up in its cell (15327, 81, 11505): mined from the first stand only, the floor two below, 「射程内の
// 採掘面への視線が遮られているか、未取得です」 79 times. torch-9 had the Bot's crafting table in its cell
// (15339, 80, 11511): WATERGUARD_TARGET_OCCUPIED, a table being nothing the build would clear.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const place = fs.readFileSync(path.join(__dirname, '../src/modes/house/waterguard-place.js'), 'utf8')
const mining = fs.readFileSync(path.join(__dirname, '../src/actions/mining.js'), 'utf8')

test('every stand is tried for a stray block, then the levelling\'s own way to it', () => {
  const loop = place.slice(place.indexOf('cleared = await house.mine(mineTarget(cell.position, named))'), place.indexOf("if (!cleared) return answer('blocked', 'WATERGUARD_PLANT_UNCLEARED')"))
  assert.match(loop, /if \(cleared\) break/)
  assert.doesNotMatch(loop, /\n\s+break\r?\n/, 'no unconditional break after the first stand')
  assert.match(loop, /kind: 'cut', position: cell\.position/)
})

test('the Bot\'s crafting table in a cell of the blueprint is cleared; a furnace or a chest is not', () => {
  const stray = /const stray = block => .*\/\^minecraft:\(\?:([a-z_|]+)\)\$\//.exec(place)
  assert.ok(stray, 'the stray rule is found')
  const names = stray[1].split('|')
  assert.ok(names.includes('crafting_table') && names.includes('dirt') && names.includes('torch'))
  assert.ok(!names.includes('furnace') && !names.includes('chest'))
  // Only by the build's own request for a cell of its blueprint (`clearOwn`): an ordinary levelling request leaves a table.
  assert.match(mining, /const ownTable = name === 'crafting_table' && target\.clearOwn === true/)
  assert.equal(mining.split("plotTree || name === 'torch' || ownTable").length, 3)
  assert.match(mining, /expectedName: position\.expectedName, \.\.\.\(position\.clearOwn === true \? \{ clearOwn: true \} : \{\}\)/, 'the request keeps its mark')
  assert.match(place, /expectedName: named, \.\.\.\(STATION\.test\(named\) \? \{ clearOwn: true \} : \{\}\)/)
})

// Live 2026-12-02 08:57-09:02 JST: from between the base's two iron doors the way to the block was 「NO_BUILD_ROUTE・
// 調べたマス 18」: the dig-and-stack way opens no door.
test('the dig-and-stack way to a block is begun from a stand near it, reached by the build\'s own approach', () => {
  const cut = place.slice(place.indexOf('async function cut ()'), place.indexOf('async function place ()'))
  const near = cut.indexOf('await approach.go(feet)) break'), walk = cut.lastIndexOf("out = await walk({ x: position.x + 0.5, y: position.y - 2")
  assert.ok(near > 0 && walk > near, 'the approach comes before the walk')
  assert.match(cut, /Math\.hypot\(here\.x - position\.x - 0\.5, here\.z - position\.z - 0\.5\) > 6/)
})

// Live 2026-12-02 09:31-09:35 JST: the dirt in the cell had the scaffold's dirt on it and beside it; no face was in sight.
test('the scaffold\'s dirt over and beside a stray block is taken first, the one over it before the others', () => {
  const start = place.indexOf('let uncovered = false'), end = place.indexOf("if (!cleared) return answer('blocked', 'WATERGUARD_PLANT_UNCLEARED')")
  assert.ok(start > 0 && end > start)
  const part = place.slice(start, end)
  assert.match(part, /\[\[0, 1, 0\], \[0, 0, 1\], \[0, 0, -1\], \[1, 0, 0\], \[-1, 0, 0\]\]/)
  assert.match(part, /SCAFFOLD\.test\(read\(getBlock, at\)\?\.name \?\? ''\)/)
  assert.match(place, /const SCAFFOLD = \/\^minecraft:\(\?:dirt\|coarse_dirt\)\$\//, 'only what the scaffold is made of: never cobblestone, which the walls are')
})
