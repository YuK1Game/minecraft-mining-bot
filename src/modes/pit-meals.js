'use strict'

const { pocket, solid } = require('./pit-tools')
const { inPit, SHELTER_AT } = require('../travel/night-stop')
const { away } = require('./field-kitchen')
const { cookFuel } = require('./cook-fuel')
const { matches, count } = require('./dragon-supply-kit')

const rawFood = /^minecraft:(beef|porkchop|chicken|rabbit|mutton|salmon|cod)$/
const air = block => block?.known && block.name === 'minecraft:air' && !block.extra?.length

// Hand the trip back to the ordinary shelter after the lid is received.
// The shelter waits for the travel operation to drain before any work.
function mealStop (trip, pit, { feet, origin, inventory, getBlock, time }) {
  if (!trip?.busy || trip.phase !== 'night' || !pit?.cover || pit.owner === 'dragon' ||
      pit.reason !== 'night' || pit.mealsAt === pit.cover || !(time >= SHELTER_AT && time <= 21000)) return false
  const here = feet(), lid = pit.cover
  if (!away(here, origin) || !inPit(lid, here) || Math.abs(here.y - lid.y + 2) >= 0.15 ||
      !solid(getBlock(lid.x, lid.y, lid.z))) return false
  const bag = inventory()
  return !!bag?.known && !bag.uncertain && Array.isArray(bag.items) && !!plan(bag.items, getBlock, lid)
}

function plan (bag, getBlock, lid) {
  const have = name => count(name, bag)
  const raw = bag.filter(i => i.count > 0 && rawFood.test(i.name)).sort((a, b) => b.count - a.count)
  if (!raw.length || bag.length > 30 || !cookFuel(bag, 1) ||
      !bag.some(i => i.count > 0 && /_pickaxe$/.test(i.name)) ||
      !have('furnace') && (!have('crafting_table') || have('cobblestone') < 64 + 8 + 3)) return null
  const at = pocket(getBlock, lid)
  return at && { at, raw }
}

// A single, closed recess at eye level. No walking, opening the lid,
// withdrawing supplies or borrowing a furnace of unknown ownership.
async function prepareMeals (pit, { origin, time, getBlock, inventory, feet, cancelled, mine, craft, place, recover, smelt, activity = () => {}, log = () => {} }) {
  const lid = pit.cover
  if (!lid || pit.reason !== 'night' || !away(feet(), origin) ||
      !(time >= SHELTER_AT && time <= 23200)) return
  const rows = () => {
    const bag = inventory()
    return bag?.known && !bag.uncertain && Array.isArray(bag.items) ? bag.items : null
  }
  const read = p => getBlock(p.x, p.y, p.z)
  const live = () => !cancelled() && pit.cover === lid && pit.reason === 'night' &&
    inPit(lid, feet()) && Math.abs(feet().y - lid.y + 2) < 0.15 && solid(read(lid)) && !!rows()
  if (!live()) return
  if (pit.mealsAt === lid) {
    // The last meal may arrive while the fuel is still burning. Only
    // recoverAt can authorize a recorded station after checking its slots.
    if (pit.coldCheck === lid) return
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const at = { x: lid.x + dx, y: lid.y - 1, z: lid.z + dz }
      const b = read(at)
      if (b?.known && b.name === 'minecraft:furnace' && live()) {
        pit.coldCheck = lid
        activity('避難穴のかまどが空か確認して回収しています。')
        await recover(at)
        break
      }
    }
    return
  }
  if (time > 21000) return
  const next = plan(rows(), getBlock, lid)
  if (!next) return
  const { at, raw } = next, have = name => count(name, rows() ?? [])
  pit.mealsAt = lid
  activity('避難穴のふたを閉じたまま、壁にかまどを用意しています。')
  if (!await mine(at) || !live() || !air(read(at))) return
  const set = async item => {
    const before = have(item), name = 'minecraft:' + item
    return live() && before > 0 && air(read(at)) && await place(at, name) && live() &&
      read(at)?.known && read(at).name === name && have(item) === before - 1
  }
  if (!have('furnace')) {
    const before = have('crafting_table')
    if (!await set('crafting_table')) return
    try {
      if (!await craft('minecraft:furnace', 1, at) || !live() || !have('furnace')) return
    } finally {
      if (live() && read(at)?.name === 'minecraft:crafting_table') await recover(at)
    }
    if (!live() || !air(read(at)) || have('crafting_table') < before) return
  }
  if (!await set('furnace')) return
  try {
    const timber = rows().find(i => matches('log', i))
    if (timber && !have('planks') && !have('coal') && !have('charcoal')) {
      await craft(timber.name.replace(/_(?:log|wood|stem|hyphae)$/, '_planks'), 1)
    }
    let left = 6
    for (const meat of raw) {
      if (!live() || !left || !/^minecraft:(?:lit_)?furnace$/.test(read(at)?.name)) break
      const n = Math.min(meat.count, left), fuel = cookFuel(rows(), n)
      if (!fuel) break
      const output = meat.name.replace('minecraft:', 'minecraft:cooked_')
      const before = have(output.slice(10))
      activity(`避難穴のかまどで食料を${n}個焼いています。`)
      log(`避難穴: ふたを閉じたまま、壁のかまどで食料を${n}個焼きます。`)
      const amount = await smelt(at, meat.name, n, fuel.name, fuel.count, output)
      if (!live() || !(amount > 0) || have(output.slice(10)) - before < amount) return
      log(`避難穴: 焼いた食料を${amount}個受け取りました。`)
      if (amount < n) break
      left -= n
    }
  } finally {
    if (live() && read(at)?.name === 'minecraft:furnace') await recover(at)
  }
}

module.exports = { prepareMeals, mealStop }
