'use strict'

// Live 2026-12-02 04:27-05:25 JST: animals a block or two down a bank were never hit, hunger 12 -> 9.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { huntAimHeight } = require('../src/combat/hunt-aim')

const EYE = 1.62
const reach = (flat, eyeAbove, aim) => Math.hypot(flat, eyeAbove - aim)

test('a level or higher animal is aimed at as before', () => {
  assert.equal(huntAimHeight('minecraft:cow', EYE, 0.3), 0.3)
  assert.equal(huntAimHeight('minecraft:sheep', EYE + 0.5, 0.3), 0.3, 'half a block down is still level ground')
  assert.equal(huntAimHeight('minecraft:pig', EYE - 1, 0.3), 0.3, 'an animal above')
  assert.equal(huntAimHeight('minecraft:zombie', EYE + 2, 0.9), 0.9, 'nothing but food animals')
  assert.equal(huntAimHeight('minecraft:cow', NaN, 0.3), 0.3)
})

test('an animal down a bank is aimed at near its back, and the received misses come into reach', () => {
  const sheep = huntAimHeight('minecraft:sheep', EYE + 2, 0.3)
  assert.ok(sheep > 1 && sheep < 1.3, String(sheep))
  // sheep#25180: 1.1 m off, 2 below.
  assert.ok(reach(1.1, EYE + 2, 0.3) > 2.8, 'at the feet: out of reach')
  assert.ok(reach(1.1, EYE + 2, sheep) <= 2.8, 'at the back: in reach')
  // pig#25288: 2.6 m in all, 1 below (about 2.4 m flat).
  const pig = huntAimHeight('minecraft:pig', EYE + 1, 0.3)
  assert.ok(reach(1.5, EYE + 1, pig) <= 2.8)
  assert.ok(pig <= 0.9 - 0.1, 'inside the body')
})

test('the hunt uses it: the plan\'s aim for a hunt, and the forager\'s reach by the preview\'s distance', () => {
  const combat = fs.readFileSync(path.join(__dirname, '../src/combat/combat.js'), 'utf8')
  assert.match(combat, /purpose === 'hunt' \? require\('\.\/hunt-aim'\)\.huntAimHeight\(entity\.entityType, state\.position\.y - entity\.position\.y, usualAim\) : usualAim/)
  const foraging = fs.readFileSync(path.join(__dirname, '../src/survival/foraging.js'), 'utf8')
  assert.match(foraging, /preview\?\.ready && \(Number\.isFinite\(preview\.distance\) \? preview\.distance : spatial\(observation\.state\.position, target\.position\)\) <= 2\.8/)
})
