'use strict'

const { RETAIN, GROUPS, constructionKeep } = require('../mining/mine-carry')
const { matches: kitMatches, bare, full } = require('../dragon-supply-kit')
const { nativeName } = require('./waterguard-state')
const { waterguardKeep } = require('./waterguard-carry')
const { serviceHomeFurnaces, homeFurnaces } = require('./house-furnace-work')

// Recipe counts are outputs per craft, never per placed cell. In particular
// the two doors share one three-door craft and a filled bucket is reused.
const RECIPES = {
  cobblestone_slab: { output: 6, parts: { cobblestone: 3 }, table: true },
  stone_stairs: { output: 4, parts: { cobblestone: 6 }, table: true },
  cobblestone_wall: { output: 6, parts: { cobblestone: 6 }, table: true },
  iron_door: { output: 3, parts: { iron_ingot: 6 }, table: true },
  ladder: { output: 3, parts: { stick: 7 }, table: true },
  stick: { output: 4, parts: { planks: 2 } },
  torch: { output: 4, parts: { stick: 1, fuel: 1 } },
  chest: { output: 1, parts: { planks: 8 }, table: true },
  furnace: { output: 1, parts: { cobblestone: 8 }, table: true },
  crafting_table: { output: 1, parts: { planks: 4 } },
  bed: { output: 1, parts: { wool: 3, planks: 3 }, table: true },
  bucket: { output: 1, parts: { iron_ingot: 3 }, table: true },
  stone_button: { output: 1, parts: { stone: 1 } }
}
const BATCH = { cobblestone: 64, cobblestone_slab: 48, stone_stairs: 32, cobblestone_wall: 18, iron_door: 2, wooden_trapdoor: 11, ladder: 5, torch: 16, chest: 2, furnace: 3, stone_button: 4 }
// A blueprint step carries its native item: the wooden trapdoor's is `minecraft:trapdoor` (oak). Read as `trapdoor` it
// had no recipe here and was asked of the expedition's gathering, which has none either: 「minecraft:trapdoor の回収を
// 待っています」 without end, the closing materials all carried but this (live 2026-11-30 14:34 JST).
const normalize = name => /^(?:wooden_)?trapdoor$/.test(bare(name)) ? 'wooden_trapdoor' : bare(nativeName(name))
const stopped = ctx => (typeof ctx.cancelled === 'function' && ctx.cancelled()) || (typeof ctx.aborted === 'function' && ctx.aborted()) || ctx.signal?.aborted === true
const match = (name, row) => ['wooden_trapdoor', 'wooden_door'].includes(name) ? require('./waterguard-state').itemMatches(name, row.name) : name === 'wool' ? /_wool$/.test(row.name) : kitMatches(name, row)
const count = (name, rows) => {
  if (name === 'wool') {
    const colors = new Map()
    for (const row of rows.filter(row => match(name, row))) colors.set(row.name, (colors.get(row.name) ?? 0) + row.count)
    return Math.max(0, ...colors.values())
  }
  return rows.filter(row => match(name, row)).reduce((n, row) => n + row.count, 0)
}

function inventoryOf (ctx) {
  const inventory = typeof ctx.getInventory === 'function' ? ctx.getInventory() : ctx.runtime?.inventory?.()
  if (ctx.shared?.inventoryUncertain || inventory?.known !== true || inventory.uncertain === true || !Array.isArray(inventory.items)) return null
  return { ...inventory, items: inventory.items.filter(row => Number.isInteger(row?.slot) && row.slot >= 0 && row.slot < 36 && Number.isSafeInteger(row.count) && row.count > 0 && typeof row.name === 'string') }
}

// What the expansion's closing bundle counts from everything carried, the mine's reserve included.
const BUNDLE_OWN = ['log', 'planks', 'stick', 'torch', 'ladder']
function reservation (ctx, inventory, options = {}) {
  // The wood for the expansion's closing materials is counted from everything carried: the mine's travelling reserve
  // of wood (logs 8, planks 32, sticks 16) is the mine's while it is being mined, and the expansion is the objective
  // when its bundle is prepared. Held back, eight logs and thirteen planks in the bag were "none", and the trapdoors, the
  // torches and the chests each asked for more logs: 「log を準備しています（9/16）」 for an hour, round a base whose trees
  // were felled (live 2026-12-01 01:46-02:50 JST; user: 「全然進んでないように感じます」).
  // Its torches and ladders too (BUNDLE_OWN): with 18 torches carried and 32 the mine's, the bundle's 16 were "none",
  // two logs were asked for charcoal, the surface lighting spent the torches made, and 「log 0/2」 came round for 55
  // minutes with every stone part of the bundle in the bag (live 2026-12-02 00:00-00:58 JST; owner: 「アイテム欄みたけど
  // 全部持ってるよ」). The stone and slabs of the reserve stay the mine's, as before.
  const keep = { ...RETAIN, ...Object.fromEntries(GROUPS) }
  const ironTarget = ctx.memory?.early?.reserveIron?.target
  if (Number.isSafeInteger(ironTarget) && ironTarget > 0) keep.iron_ingot = ironTarget
  // The iron the expedition's diamond kit still lacks: the iron pickaxe, the shield and the iron armour (kit-iron.js). The
  // open build and the starter not yet standing below still hold nothing back: closing the walls comes first.
  const kit = require('./kit-iron').kitIron(inventory, { worn: ctx.runtime?.armor?.() ?? null, diamondFirst: ctx.shared?.playerDiamondFirst === true })
  for (const [name, n] of Object.entries(kit)) keep[name] = Math.max(keep[name] ?? 0, n)
  // …and when the build itself is the work in hand and gathers for its step (`allowGather`): the mend of the starter's
  // own door asked for logs over a reserve of 8 logs and 32 planks, crafted them into planks and asked again, while 8
  // logs and 33 planks were carried (live 2026-12-01 04:21-04:24 JST, 「log 15/17」 then 「log 8/14」).
  if (options.enclosureBundle === true || options.allowGather === true) for (const wood of ['log', 'planks', 'stick']) keep[wood] = 0
  const branch = ctx.memory?.early?.mine?.branch
  if (branch?.plan?.layers?.length && branch.plan.storage?.length && typeof ctx.getBlock === 'function') {
    const layer = options.layer ?? branch.request?.layer ?? require('../mining/mine-controller').layerFor(branch.request?.resource ?? 'raw_iron')
    const additional = constructionKeep({ ...ctx, runtime: { ...ctx.runtime, inventory: () => inventory } }, branch, layer, { waterguard: false })
    for (const [name, n] of Object.entries(additional)) keep[name] = Math.max(keep[name] ?? 0, n)
  }
  if (options.enclosureBundle === true) for (const own of BUNDLE_OWN) keep[own] = 0
  // While the build is open (the upgrade begun, its walls not yet closed) nothing is held back for the mine: the Bot does
  // not mine until it is closed, and what it carries is what closes it. With 20 torches carried and 32 the mine's, the
  // one step whose turn it was, torch-12, had "none"; the open build cannot go out for more, and stood on 「外壁を閉じる
  // 建材の所持状態を再確認しています」 (live 2026-12-02 07:45-07:50 JST). The ladders (6 carried, 32 the mine's) were next.
  const upgrade = ctx.memory?.early?.waterguard?.starter?.upgrade
  // Nor before the starter home first stands: no mine is dug until it does (dragon-early.js: the build owns the work,
  // and the mine's turn needs no build duty), and starter.ready is set once and never taken back. Held back for a mine
  // not yet begun, the reserve (cobblestone 64, slabs 128, torches 32, coal 16...) came before every starter step: in a
  // new world the slab steps had "none" with 60 slabs carried, the cobblestone was crafted into slabs that were still the
  // mine's, and 「cobblestone を準備しています（66/94）」 (64 of it the mine's) sent the Bot to surface stone and on
  // stone searches 700 blocks off for half of each day; 40 of the starter's 233 cells stood after eleven hours (live
  // 2026-12-24 04:25-16:00 JST). The mine's own needs are asked for by the mine when its turn comes (dragon-runtime.js,
  // mining/mine-needs.js).
  const starter = ctx.memory?.early?.waterguard?.starter
  if (starter?.ready && require('./expedition-home').starterRoute(ctx.shared?.expeditionStarterOnly, ctx.memory.early.waterguard)) {
    // The sealed dry house only needs replacement lights. Keep the
    // ordinary carried minimum, not a full unopened mine refill.
    keep.torch = Math.min(keep.torch ?? 0, 8)
  }
  if (upgrade?.started === true && upgrade.completed !== true || starter && starter.ready !== true) for (const name of Object.keys(keep)) keep[name] = 0
  for (const [name, n] of Object.entries(options.keep ?? {})) {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error('Waterguard material reservation must be a non-negative integer')
    keep[bare(name)] = Math.max(keep[bare(name)] ?? 0, n)
  }
  return waterguardKeep({ migration: ctx.memory?.early?.waterguard?.migration }, keep)
}

// Use the same fuller-stack/group rule as mine-carry, so crafting cannot
// quietly take reserved oak/coal while a different variant was budgeted.
function materialBudget (inventory, keep) {
  const remaining = { ...keep }, limits = {}
  for (const row of [...inventory.items].sort((a, b) => b.count - a.count || a.slot - b.slot)) {
    const name = bare(row.name), group = GROUPS.find(([group]) => kitMatches(group, row))?.[0]
    const reserve = name in remaining ? name : group
    const held = Math.min(row.count, remaining[reserve] ?? 0)
    if (reserve) remaining[reserve] = Math.max(0, (remaining[reserve] ?? 0) - held)
    limits[row.name] = (limits[row.name] ?? 0) + row.count - held
  }
  return limits
}

function supplyView (ctx, options = {}) {
  const inventory = inventoryOf(ctx)
  if (!inventory) return null
  const keep = reservation(ctx, inventory, options), materialLimits = materialBudget(inventory, keep)
  const available = Object.entries(materialLimits).map(([name, count]) => ({ name, count }))
  const have = name => count(name, inventory.items), free = name => count(name, available)
  const target = (name, usable) => {
    const row = { name: full(name), count: 1 }, group = GROUPS.find(([group]) => kitMatches(group, row))?.[0]
    const reserved = keep[name] ?? (group ? have(name) - free(name) + Math.max(0, (keep[group] ?? 0) - have(group)) : 0)
    return Math.max(have(name), reserved + usable)
  }
  return { inventory, keep, materialLimits, available, have, free, target }
}

function stockHint (ctx, name, wanted, view, step, settings) {
  const memory = ctx.shared?.playerChestMemory, origin = step.origin ?? ctx.shared?.playerHouse?.origin ?? ctx.getFeet?.()
  if (!origin) return null
  try { memory?.ensure?.() } catch { return null }
  const options = [], sources = new Map(memory?.seen ?? []), explicit = new Set()
  for (const source of settings.stockPositions ?? []) {
    const p = source.position ?? source, key = `${p.x},${p.y},${p.z}`
    explicit.add(key)
    if (!sources.has(key)) sources.set(key, null)
  }
  for (const [key, slots] of sources) {
    const [x, y, z] = String(key).split(',').map(Number), position = { x, y, z }
    if (![x, y, z].every(Number.isSafeInteger) || !explicit.has(key) && (Math.hypot(x - origin.x, z - origin.z) > 48 || Math.abs(y - origin.y) > 8)) continue
    const block = ctx.getBlock?.(x, y, z)
    if (block?.known !== true || block.name !== 'minecraft:chest') continue
    const row = slots?.find(row => row?.count > 0 && match(name, row))
    if (!row && Array.isArray(slots)) continue
    if (!row) {
      const signature = `${key}:${name}:unread`
      if (ctx.shared?.waterguardSupplyMisses?.includes(signature)) continue
      options.push({ kind: 'withdraw', position, name, target: view.target(name, wanted), large: true, signature, distance: Math.hypot(x - origin.x, z - origin.z) })
      continue
    }
    const signature = `${key}:${row.name}:${JSON.stringify(slots)}`
    if (ctx.shared?.waterguardSupplyMisses?.includes(signature)) continue
    const item = bare(row.name), amount = Math.min(row.count, Math.max(1, view.target(name, wanted) - view.have(name)))
    options.push({ kind: 'withdraw', position, name: item, amount, target: view.have(item) + amount, large: slots.length === 54, signature, distance: Math.hypot(x - origin.x, z - origin.z) })
  }
  return options.sort((a, b) => a.distance - b.distance)[0] ?? null
}

function nextOperation (ctx, name, wanted, view, step, options, depth = 0) {
  if (depth > 8) return { kind: 'blocked', reason: '資材の加工経路を確認します。' }
  if (view.free(name) >= wanted) return null
  const stock = stockHint(ctx, name, wanted, view, step, options)
  if (stock) return stock
  const target = view.target(name, wanted), missing = target - view.have(name)
  const acquire = (item, needed) => {
    const bulk = item === 'cobblestone' && Number.isSafeInteger(options.bulkCobblestone) ? Math.max(needed, options.bulkCobblestone) : needed
    return { kind: 'acquire', name: item, target: view.target(item, bulk) }
  }
  const recurse = (part, amount) => nextOperation(ctx, part, amount, view, step, options, depth + 1)
  if (name === 'planks' || /_planks$/.test(name)) {
    const exact = name === 'planks' ? null : full(name)
    const logs = view.available.filter(row => row.count > 0 && /_(?:log|stem)$/.test(row.name) && !/stripped_/.test(row.name) && (!exact || row.name.replace(/_(?:log|stem)$/, '_planks') === exact)).sort((a, b) => b.count - a.count)
    if (logs.length) {
      const log = logs[0], times = Math.min(16, log.count, Math.max(1, Math.ceil(missing / 4)))
      return { kind: 'craft', output: log.name.replace(/_(?:log|stem)$/, '_planks'), times, yield: 4, table: false }
    }
    return acquire('log', Math.max(1, Math.ceil(missing / 4)))
  }
  if (['stone', 'iron_ingot', 'charcoal'].includes(name)) {
    const log = view.available.filter(row => row.count > 0 && /_log$/.test(row.name) && !/stripped_/.test(row.name)).sort((a, b) => b.count - a.count)[0]
    const heldLog = view.inventory.items.find(row => /_log$/.test(row.name) && !/stripped_/.test(row.name))
    const input = name === 'stone' ? 'cobblestone' : name === 'iron_ingot' ? 'raw_iron' : bare(log?.name ?? heldLog?.name ?? 'oak_log')
    let fuel = ['coal', 'charcoal'].find(item => view.free(item) > 0) ?? bare(view.available.find(row => row.count > 0 && /_planks$/.test(row.name))?.name ?? '')
    let amount = Math.min(8, Math.max(1, missing))
    // The shared coordinator must inspect pending work before any decision to
    // gather inputs/fuel. Deposited ore/logs are not absent just because the
    // player's bag no longer contains them.
    if (typeof ctx.house?.visitFurnace === 'function') {
      if (name !== 'charcoal' && !/coal$/.test(fuel)) fuel = null
      return { kind: 'smelt', output: full(name), input: full(input), amount: Math.min(24, Math.max(1, missing)), targetHeld: target,
        fuel: fuel ? full(fuel) : null, fuelCount: /coal$/.test(fuel ?? '') ? Math.ceil(amount / 8) : Math.ceil(amount / 1.5), inputNeed: name === 'charcoal' ? 'log' : input }
    }
    // No fuel the build may burn (no coal or charcoal, the planks all kept for the trapdoors): the smelt was planned
    // with none, the furnace took nothing, the input it "needed" was in the bag, and no next step followed:
    // 「建築資材の準備を次の作業へ引き継ぎます」 for ten minutes with 5 raw iron and 11 logs carried (live 2026-11-30
    // 22:41-22:53 JST). Fuel is made first: charcoal from logs (the owner's rule for smelting), one log burnt for the
    // others; with fewer than two free logs, logs are asked for.
    if (!fuel) {
      if (name !== 'charcoal') return recurse('charcoal', Math.max(1, Math.ceil(amount / 8)))
      // Another kind of log as the fuel where one is carried, so the furnace's two slots never draw on one stack.
      const other = view.available.find(row => row.count > 0 && /_log$/.test(row.name) && !/stripped_/.test(row.name) && row.name !== log?.name)
      if (!log || !other && log.count < 2) return acquire('log', 2)
      fuel = bare((other ?? log).name)
      amount = Math.min(amount, other ? log.count : log.count - 1)
    }
    return { kind: 'smelt', output: full(name), input: full(input), amount, fuel: fuel ? full(fuel) : null, fuelCount: /coal$/.test(fuel) ? Math.ceil(amount / 8) : Math.ceil(amount / 1.5), inputNeed: name === 'charcoal' ? 'log' : input }
  }
  let recipe = RECIPES[name], output = full(name)
  if (name === 'wooden_trapdoor' || name === 'wooden_door') {
    const kinds = new Map()
    for (const row of view.available) {
      if (!/_(?:planks|log|stem)$/.test(row.name) || /stripped_/.test(row.name)) continue
      const plank = row.name.replace(/_(?:log|stem)$/, '_planks')
      kinds.set(plank, (kinds.get(plank) ?? 0) + row.count * (/_planks$/.test(row.name) ? 1 : 4))
    }
    const plank = bare([...kinds].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'minecraft:oak_planks')
    const door = name === 'wooden_door', suffix = door ? '_door' : '_trapdoor'
    output = full(plank === 'oak_planks' ? door ? 'wooden_door' : 'trapdoor' : plank.replace(/_planks$/, suffix))
    recipe = { output: door ? 3 : 2, parts: { [plank]: 6 }, table: true }
  }
  if (!recipe) return acquire(name, wanted)
  const parts = Object.entries(recipe.parts).map(([part, count]) => [part === 'fuel' ? view.free('coal') > 0 ? 'coal' : 'charcoal' : part, count])
  const times = Math.min(16, Math.floor(64 / recipe.output), Math.max(1, Math.ceil(missing / recipe.output)))
  const possible = Math.min(times, ...parts.map(([part, n]) => Math.floor(view.free(part) / n)))
  if (possible > 0) return { kind: 'craft', output, times: possible, yield: recipe.output, table: recipe.table === true }
  const [part, each] = parts.find(([part, n]) => view.free(part) < n)
  return recurse(part, each * times)
}

// Protect only the next batch that actually exists in the received main
// inventory. Crafting may use it; mining cargo and pack relief may not bank
// or discard it between the ingredient and output acknowledgements.
function batchHold (view, name, amount, operation) {
  const hold = {}
  const keep = (part, needed) => {
    let left = Math.max(0, Math.min(64, needed))
    for (const row of [...view.available].filter(row => row.count > 0 && match(part, row)).sort((a, b) => b.count - a.count)) {
      const used = Math.min(left, row.count), item = bare(row.name)
      if (used) hold[item] = Math.max(hold[item] ?? 0, view.have(item) - view.free(item) + used)
      left -= used
      if (!left) break
    }
  }
  keep(name, amount)
  if (view.free(name) >= amount) return hold
  const partsFor = output => {
    const key = bare(output)
    if (key === 'wooden_trapdoor' || key === 'wooden_door') return { planks: 6 }
    if (/^(?:trapdoor|[a-z_]+_trapdoor)$/.test(key) && key !== 'iron_trapdoor') return { [key === 'trapdoor' ? 'oak_planks' : key.replace(/_trapdoor$/, '_planks')]: 6 }
    if (/_door$/.test(key) && key !== 'iron_door') return { [key.replace(/_door$/, '_planks')]: 6 }
    if (/_planks$/.test(key)) return { [key.replace(/_planks$/, '_log')]: 1 }
    return RECIPES[key]?.parts ?? {}
  }
  const takeParts = (output, times) => {
    for (const [part, each] of Object.entries(partsFor(output))) keep(part === 'fuel' ? view.free('coal') > 0 ? 'coal' : 'charcoal' : part, each * times)
  }
  const yields = RECIPES[name]?.output ?? (name === 'wooden_trapdoor' ? 2 : name === 'wooden_door' ? 3 : 1)
  takeParts(name, Math.max(1, Math.ceil(amount / yields)))
  if (operation?.kind === 'craft') takeParts(operation.output, operation.times)
  if (operation?.kind === 'smelt') {
    keep(bare(operation.input), operation.amount)
    if (operation.fuel) keep(bare(operation.fuel), operation.fuelCount)
  }
  return hold
}

function planWaterguardSupply (ctx, step, options = {}) {
  if (step.kind === 'toggle' || step.kind === 'remove') return { ready: true, item: null, reason: '操作する部材を確認しました。' }
  const view = supplyView(ctx, options)
  if (!view) return { ready: false, reason: '建築資材の受信済み所持品を確認します。', code: 'WATERGUARD_INVENTORY_UNKNOWN' }
  const name = step.kind === 'waterlog' ? 'water_bucket' : normalize(step.nativeItem ?? step.item)
  if (name === 'water_bucket') {
    const filled = view.have('water_bucket') > 0, empty = view.have('bucket') > 0
    if (filled || empty) return { ready: true, item: full(filled ? 'water_bucket' : 'bucket'), needsRefill: !filled, reason: filled ? '受信済みの水バケツを使います。' : '空バケツを水源で補充して再利用します。', reserve: view.keep, hold: { bucket: 1, water_bucket: 1 } }
  }
  const targetName = name === 'water_bucket' ? 'bucket' : name
  const available = view.available.find(row => row.count > 0 && match(targetName, row))
  // The enclosure upgrade preflights its entire remaining unit before the
  // first partition is removed. Actual craft/acquire operations remain bounded.
  const maximum = options.enclosureBundle === true ? 36 * 64 : 64
  const minimum = Math.min(maximum, Math.max(1, Number.isSafeInteger(options.minimum) ? options.minimum : 1))
  const amount = Math.min(maximum, Math.max(minimum, Number.isSafeInteger(options.amount) ? options.amount : BATCH[targetName] ?? 1))
  if (available && view.free(targetName) >= minimum) return { ready: true, item: available.name, usable: view.free(targetName), reason: '採掘用の保持量を残した建築資材を確認しました。', reserve: view.keep, hold: batchHold(view, targetName, amount, null) }
  const operation = nextOperation(ctx, targetName, amount, view, step, options)
  return { ready: false, item: full(targetName), amount, reserve: view.keep, materialLimits: view.materialLimits, operation, hold: batchHold(view, targetName, amount, operation),
    ...(operation?.kind === 'acquire' ? { request: { name: operation.name, target: operation.target } } : {}),
    reason: `${targetName} の建築用バッチを準備します。` }
}

async function ensureWaterguardMaterial (ctx, step, options = {}) {
  const initial = planWaterguardSupply(ctx, step, options)
  if (initial.ready || !initial.operation || stopped(ctx)) return stopped(ctx) ? { ...initial, ready: false, deferred: true, reason: '建築の資材準備を中断しました。' } : initial
  const house = ctx.house, supply = ctx.supplies
  const limits = () => supplyView(ctx, options)?.materialLimits ?? {}
  const after = (previous, result, reason, extra = {}) => {
    const current = planWaterguardSupply(ctx, step, options)
    return { ...current, result, progressed: !!previous && JSON.stringify(inventoryOf(ctx)?.items) !== previous, ...extra, reason: current.ready ? current.reason : reason }
  }
  async function station (name, depth) {
    const indoor = await require('./waterguard-home-access').starterStation(ctx, name)
    if (indoor && !stopped(ctx)) return { position: indoor }
    if (stopped(ctx)) return { outcome: { ready: false, deferred: true, reason: '設備への移動を中断しました。' } }
    const existing = await supply.station(name, { existingOnly: true })
    if (stopped(ctx)) return { outcome: { ready: false, deferred: true, reason: '設備への移動を中断しました。' } }
    if (existing) return { position: existing }
    if (supplyView(ctx, options)?.have(name) > 0) {
      const placed = await supply.station(name)
      return placed ? { position: placed } : { outcome: { ready: false, reason: '加工用の設備の設置受信を確認します。' } }
    }
    const preparation = planWaterguardSupply(ctx, { item: name, origin: step.origin }, { ...options, amount: 1, minimum: 1 })
    return { outcome: await perform(preparation.operation, depth + 1, `${name} を用意する手順`) }
  }
  // `note`: what led here, said with the hand-over (it stood as a bare 「建築資材の準備を次の作業へ引き継ぎます。」 for
  // seven minutes with nothing in the log to tell which material or why: live 2026-11-30 22:41-22:51 JST).
  async function perform (operation, depth = 0, note = null) {
    if (!operation || depth > 4 || stopped(ctx)) return { ready: false, deferred: true, reason: `建築資材の準備を次の作業へ引き継ぎます。${note || depth > 4 ? `（${[note, !operation ? '次の手順なし' : null, depth > 4 ? '手順が深すぎます' : null].filter(Boolean).join('・')}）` : ''}` }
    const before = JSON.stringify(inventoryOf(ctx)?.items)
    if (!inventoryOf(ctx)) return { ready: false, reason: '資材操作前の所持品を再受信します。' }
    if (operation.kind === 'withdraw') {
      const result = operation.large ? await supply.withdraw(operation.position, operation.name, operation.target) : await supply.takeAny?.(operation.position, operation.name, operation.amount)
      const changed = before !== JSON.stringify(inventoryOf(ctx)?.items)
      if (!changed && ctx.shared) ctx.shared.waterguardSupplyMisses = [...(ctx.shared.waterguardSupplyMisses ?? []), operation.signature].slice(-32)
      return after(before, result, '拠点の箱から取り出した資材の受信数を確認します。')
    }
    if (operation.kind === 'acquire') {
      const request = { name: operation.name, target: operation.target }, branch = ctx.memory?.early?.mine?.branch, active = branch?.request
      const unfinished = branch?.segmentTask || branch?.vein || branch?.pendingAction || require('../mining/mine-location').insideMine(ctx, branch)
      const activeMissing = active && active.delivered !== true && (unfinished || (supplyView(ctx, options)?.have(active.resource) ?? 0) < active.targetHeld)
      if (options.allowGather !== true || activeMissing && (active.resource !== request.name || active.targetHeld !== request.target)) return { ready: false, deferred: true, request, reason: '採掘中の資材予約と現在の依頼を保ち、次の通常帰還で建材を補充します。' }
      const result = await supply.acquire(request.name, request.target)
      return after(before, result, result?.reason ?? '不足する建材の回収を続けます。', { request })
    }
    if (operation.kind === 'craft') {
      let table = null
      if (operation.table) {
        const at = await station('crafting_table', depth)
        if (!at.position) return at.outcome
        table = at.position
      }
      if (stopped(ctx)) return { ready: false, deferred: true, reason: 'クラフト前に作業を中断しました。' }
      const result = await house.craft(operation.output, operation.times, table, { fitMaterials: true, materialLimits: limits })
      return after(before, result, house.why?.() ?? 'クラフト後の資材の受信数を確認します。')
    }
    if (operation.kind === 'smelt') {
      const at = await station('furnace', depth)
      if (!at.position) return at.outcome
      if (stopped(ctx)) return { ready: false, deferred: true, reason: '精錬前に作業を中断しました。' }
      const origin = step.origin ?? ctx.shared?.playerHouse?.origin ?? ctx.memory?.early?.waterguard?.origin
      const stations = homeFurnaces(ctx, origin)
      if (typeof house.visitFurnace === 'function' && stations.some(p => /^minecraft:(?:lit_)?furnace$/.test(ctx.getBlock?.(p.x, p.y, p.z)?.name ?? ''))) {
        const registered = ctx.shared?.playerHouse?.origin
        const approach = registered && registered.x === origin.x && registered.y === origin.y && registered.z === origin.z ? undefined
          : async position => {
              if (!await require('../dragon-supply-gather').approach(ctx, position) || stopped(ctx)) return false
              return require('../open-stand').createOpenStand({ getBlock: ctx.getBlock, getFeet: ctx.getFeet, walk: ctx.hands.walk }).go(position, () => stopped(ctx))
            }
        const result = await serviceHomeFurnaces(ctx, { input: operation.input, output: operation.output, targetHeld: operation.targetHeld,
          fuel: () => {
            const available = supplyView(ctx, options)?.available ?? []
            return ['minecraft:coal', 'minecraft:charcoal'].find(name => available.some(row => row.name === name && row.count > 0)) ??
              (operation.output === 'minecraft:charcoal' ? available.find(row => row.count > 0 && /_planks$/.test(row.name))?.name : null)
          }, materialLimits: limits }, { house, stations, ...(approach ? { approach } : {}) })
        const view = supplyView(ctx, options), current = planWaterguardSupply(ctx, step, options)
        if (current.ready || !result.checked || !view || stopped(ctx)) return after(before, result, result.reason, { cooking: result.cooking })
        if (result.cooking && !result.needsFuel || result.inserted > 0) return after(before, result, result.reason, { cooking: true, request: undefined })
        if (result.missingInput > 0) {
          const part = operation.inputNeed, wanted = view.free(part) + result.missingInput
          return perform(nextOperation(ctx, part, wanted, view, step, options), depth + 1, `${bare(operation.output)} の原料を予約分以外で補います`)
        }
        if (!operation.fuel || result.needsFuel) {
          const part = operation.output === 'minecraft:charcoal' ? 'planks' : 'charcoal'
          const wanted = Math.max(1, operation.output === 'minecraft:charcoal' ? Math.ceil(Math.min(8, operation.amount) / 1.5) : Math.ceil(operation.amount / 8))
          return perform(nextOperation(ctx, part, wanted, view, step, options), depth + 1, `${bare(operation.output)} の燃料を準備します`)
        }
        return after(before, result, result.reason, { cooking: true, request: undefined })
      }
      const result = await house.smelt(at.position, operation.input, operation.amount, operation.fuel, operation.fuelCount, operation.output, { waitBatch: 2, materialLimits: limits })
      if (before !== JSON.stringify(inventoryOf(ctx)?.items) || stopped(ctx)) return after(before, result, house.why?.() ?? '精錬済み資材の受信数を確認します。')
      const need = house.smeltNeed?.(), view = supplyView(ctx, options)
      if (!need || !view) return after(before, result, house.why?.() ?? 'かまどの材料・燃料・出力を受信します。')
      const part = need.input > 0 ? operation.inputNeed : need.fuel ? 'planks' : null
      if (!part) return after(before, result, '受信済みの材料と燃料で精錬を進めています。')
      const wanted = need.input > 0 ? Math.max(1, need.input) : Math.max(1, operation.fuelCount)
      return perform(nextOperation(ctx, part, wanted, view, step, options), depth + 1, `${bare(operation.output)} の精錬: ${part} があと ${wanted} 要ると読みました（入力 ${need.input}・燃料 ${need.fuel ? '要' : '不要'}・燃料に選んだ物 ${operation.fuel ? bare(operation.fuel) : 'なし'}・使える ${part} ${view.free(part)}・${house.why?.() ?? ''}）`)
    }
    return { ready: false, deferred: true, reason: operation.reason ?? '利用できる資材の加工経路を確認します。' }
  }
  try {
    const result = await perform(initial.operation)
    return { ...result, hold: planWaterguardSupply(ctx, step, options).hold }
  } catch (error) { return { ready: false, hold: initial.hold, reason: `建築資材を準備できません（${String(error?.message ?? error).slice(0, 160)}）。` } }
}

module.exports = { planWaterguardSupply, ensureWaterguardMaterial, supplyView, RECIPES }
