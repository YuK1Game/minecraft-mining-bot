'use strict'
// Live 2026-12-11 18:17:53-18:25 JST: 「bed 0/1 ← wool 0/3」 with white 7, brown 9, black 2, gray 1 in the home's large
// chest; no chest was read as holding 'wool' and the Bot looked for sheep it could not walk to.
const test = require('node:test')
const assert = require('node:assert/strict')
const { woolColour } = require('../src/modes/wool-stock')
const { storedItems } = require('../src/modes/dragon-stored-items')

const slots = rows => { const out = Array.from({ length: 54 }, () => ({ name: 'minecraft:air', count: 0 })); rows.forEach(([name, count], i) => { out[i] = { name: `minecraft:${name}`, count } }); return out }
const shared = rows => ({ playerChestMemory: { seen: new Map([['2,64,0', slots(rows)], ['3,64,0', slots(rows)]]) } })
const feet = { x: 0.5, y: 64, z: 0.5 }

test('a chest holding coloured wool gives the colour for a bed; the kind name alone finds nothing', () => {
  const s = shared([['white_wool', 7], ['brown_wool', 9], ['black_wool', 2], ['gray_wool', 1]])
  assert.equal(storedItems(s, 'wool', feet, 3).length, 0, 'the bare kind matches no slot')
  assert.equal(woolColour(s, feet, 3, []), 'brown_wool', 'the most stored when none is carried')
  assert.equal(woolColour(s, feet, 3, [{ name: 'minecraft:black_wool', count: 1 }]), 'black_wool', 'the colour carried, when the chest makes up the rest')
  assert.equal(woolColour(s, feet, 3, [{ name: 'minecraft:white_wool', count: 3 }]), 'white_wool')
})

test('two colours that only make three together, or the two halves of one chest, are not enough', () => {
  assert.equal(woolColour(shared([['black_wool', 2], ['gray_wool', 1]]), feet, 3, []), null)
  assert.equal(woolColour(shared([['red_wool', 2]]), feet, 3, []), null, 'both halves list 2; one chest gives 2')
})
