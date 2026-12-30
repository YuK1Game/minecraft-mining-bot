'use strict'

const { key, mineSteps } = require('./mining/mine-geometry')
const { EYES_WANTED } = require('./stronghold/eye-plan')
const { selectedLayer, supportsResource } = require('./mining/mine-layers')
const { commissioningPlan } = require('./mining/mine-commissioning')
const { bare, count, home } = require('./dragon-supply-kit')
const { reserveCounts } = require('./dragon-reserve-seen')
const { ingredient } = require('./dragon-supply-recipes')

const shortLabels = {
  wood: '木', base: '拠点', stone: '石', iron: '鉄', base_upgrade: '強化', home_reserve: '備蓄', branch_mine: 'ブランチ採掘場',
  diamond: 'ダイヤ', nether: 'ゲート', rods: 'ネザー要塞', stronghold: '地下要塞', end: 'ドラゴン', return: '帰還'
}

const diamondPieces = [
  ['pickaxe', 'ツルハシ', ingredient.diamond_pickaxe.diamond],
  ['sword', '剣', ingredient.diamond_sword.diamond],
  ['helmet', 'ヘルメット', ingredient.diamond_helmet.diamond],
  ['chestplate', 'チェストプレート', ingredient.diamond_chestplate.diamond],
  ['leggings', 'レギンス', ingredient.diamond_leggings.diamond],
  ['boots', 'ブーツ', ingredient.diamond_boots.diamond]
]

const HOME_ITEMS = [
  ['iron_pickaxe', '鉄のツルハシ', '本'],
  ['iron_sword', '鉄の剣', '本'],
  ['iron_helmet', '鉄のヘルメット', '個'],
  ['iron_chestplate', '鉄のチェストプレート', '個'],
  ['iron_leggings', '鉄のレギンス', '個'],
  ['iron_boots', '鉄のブーツ', '個'],
  ['shield', '盾', '個'],
  ['bucket', 'バケツ', '個'],
  ['food', '調理済み食料', '個']
]

const HOUSE_ITEM_LABELS = {
  oak_planks: 'オークの板材',
  oak_log: 'オークの原木',
  oak_slab: 'オークのハーフブロック',
  oak_door: 'オークのドア',
  cobblestone: '丸石',
  glass: 'ガラス',
  white_bed: 'ベッド',
  chest: 'チェスト',
  crafting_table: '作業台',
  furnace: 'かまど',
  torch: '松明'
}

function normalizeItems (items) {
  if (!Array.isArray(items)) return []
  return items
    .filter(item => item?.name && Number.isSafeInteger(item.count) && item.count > 0)
    .map(item => ({ ...item, name: 'minecraft:' + bare(item.name) }))
}

const held = (items, name) => count(name, items)

function homeCarryCount (name, items) {
  let total = held(items, name)
  if (name.startsWith('iron_')) {
    total += held(items, 'diamond_' + name.slice(5)) + held(items, 'netherite_' + name.slice(5))
  } else if (name === 'bucket') {
    total += held(items, 'water_bucket')
  }
  return total
}

function fireResistancePotions (items) {
  return items
    .filter(item => item.name === 'minecraft:potion' && [12, 13].includes(item.metadata))
    .reduce((sum, item) => sum + item.count, 0)
}

function fmtCount (known, current, target, unit = '個') {
  return known ? `${current} / ${target} ${unit}` : `必要 ${target}${unit}（受信待ち）`
}

function diamondEquipment (items) {
  const equipment = new Set(normalizeItems(items).map(item => bare(item.name)))
  return diamondPieces.map(([piece, label, cost]) => ({
    label,
    cost,
    done: equipment.has(`diamond_${piece}`) || equipment.has(`netherite_${piece}`)
  }))
}

function upperMineStatus (site, layer = 'upper', commissioned = false) {
  const plan = site?.plan
  const progress = site?.progress?.[layer]
  const validPlan = plan?.version === 1 && Array.isArray(plan.layers) && Array.isArray(plan.segments) &&
    Array.isArray(plan.storage) && plan.layers.some(entry => entry.id === layer)
  const landed = validPlan && site.shaft?.landings?.[layer] === true
  const fullRoom = validPlan ? (plan.storage.find(room => room.layer === layer)?.pairs ?? []) : []
  const pairs = commissioned && fullRoom.length && plan.schedule?.[layer] === 'progressive_v1'
    ? commissioningPlan(plan, layer, { branch: site, request: null }).pairs : fullRoom
  const plannedPairs = pairs.length
  const builtPairs = pairs.filter(pair => {
    const saved = site.storage?.pairs?.[pair.id]
    return saved?.slots === 54 && saved.positions?.length === 2 &&
      pair.positions.every((position, index) => saved.positions[index] && key(position) === key(saved.positions[index]))
  }).length
  const chestsReady = plannedPairs > 0 && builtPairs === plannedPairs

  let corridorSteps = 0
  if (validPlan && Number.isSafeInteger(progress?.cursor) && Number.isSafeInteger(progress?.confirmedSteps)) {
    const steps = mineSteps(plan, { layer })
    if (progress.cursor >= 1 && progress.cursor <= steps.length && progress.confirmedSteps <= progress.cursor) {
      // A skipped branch advances the cursor without adding a confirmed step.
      const storageSteps = steps.slice(0, progress.cursor).filter(step => step.kind === 'storage').length
      corridorSteps = Math.max(0, progress.confirmedSteps - storageSteps)
    }
  }
  const corridorReady = corridorSteps >= 1
  return {
    built: landed && chestsReady && corridorReady,
    landed,
    plannedPairs,
    totalPairs: fullRoom.length,
    builtPairs,
    chestsReady,
    corridorSteps,
    corridorReady,
    stepCount: Number.isSafeInteger(progress?.stepCount) ? progress.stepCount : null,
    cursor: Number.isSafeInteger(progress?.cursor) ? progress.cursor : 0
  }
}

// A progressive landing opens with the pairs commissioned at that level.
// Keep all three receipts on the same iron level, including archived sites.
function branchMineChecks (record) {
  const mine = record?.early?.mine
  const sites = [mine?.branch, ...(Array.isArray(mine?.sites) ? mine.sites : [])].filter(Boolean)
  let best
  for (const site of sites) {
    if (!Array.isArray(site.plan?.layers)) continue
    for (const level of site.plan.layers) {
      if (!supportsResource(level, 'raw_iron')) continue
      const status = upperMineStatus(site, level.id, true)
      const score = Number(status.landed) + Number(status.chestsReady) + Number(status.corridorReady)
      if (!best || score > best.score) best = { status, level, score }
      if (status.built) break
    }
    if (best?.status.built) break
  }
  const status = best?.status ?? upperMineStatus(null)
  const label = best?.level.id === 'upper' ? '上層' : '鉄採掘層'
  const depth = Number.isFinite(best?.level.y) ? `（Y=${best.level.y}）` : ''
  const capacity = status.totalPairs > status.plannedPairs ? `（全${status.totalPairs}組）` : ''
  return [
    {
      label: `${label}の縦坑を着底${depth}`,
      status: status.landed ? 'done' : 'pending',
      value: status.landed ? '着底済み' : '未着底'
    },
    {
      label: `${label}の収納室にラージチェストを設置`,
      status: status.chestsReady ? 'done' : 'pending',
      value: status.plannedPairs ? `${status.builtPairs} / ${status.plannedPairs} 組${capacity}` : '計画待ち'
    },
    {
      label: `${label}の坑道を 1 区間以上掘削（達成で次へ）`,
      status: status.corridorReady ? 'done' : 'pending',
      value: `${status.corridorSteps} / 1 区間`
    }
  ]
}

// The base is the Waterguard storage (house/waterguard-runtime.js, the user's design adopted 2026-11-29): its rows
// follow that build's saved progress, not the old 7×7 house (user 2026-11-29 20:38 JST: 「古い拠点の設計図になってない？」).
const WATERGUARD_STAGES = { B0: '場所と地盤', B1: '住める最小限（床・壁・屋根・入口・チェスト2組・ベッド）', B2: '設備と収納', B3: '水よけ', B4: '屋上と完成' }
function waterguardChecks (stage, wg, check) {
  const done = Boolean(wg.done || stage.reached)
  const ob = wg.observed
  // The steps are blocks placed, cells watered and doors set together: 「1375 / 2000 手」 alone did not read as the 918
  // placed and 457 watered it was (user 2026-12-03 17:06 JST: 「手数違うくない？」).
  const seen = ob && Number.isFinite(ob.total) ? `設置 ${ob.placements ?? 0}・給水 ${ob.waterlogged ?? 0}（計 ${(ob.placements ?? 0) + (ob.waterlogged ?? 0) + (ob.configured ?? 0)} / ${ob.total} 手）` : null
  const o = wg.origin
  // The two stages of #476 (house/waterguard-stages.js): an iron-free starter home first, then the same plot grown into
  // the Waterguard storage (user 2026-11-29 22:16 JST: 「目標欄は変わらずだけど」).
  const st = wg.starter
  if (st) {
    const up = st.upgrade ?? {}
    return [
      check('水守の倉庫（17×17・ラージチェスト30組・屋上）を2段階で建築（達成で次へ）', done, done ? '建築完了' : up.completed ? `2段階目: 外壁と入口は完成・いま ${wg.stage ?? ''} ${WATERGUARD_STAGES[wg.stage] ?? ''}${seen ? '・' + seen : ''}` : up.started ? '2段階目: 拡張中' : st.ready ? '1段階目完了・拡張待ち' : `1段階目: ${wg.stage ?? 'B0'} ${WATERGUARD_STAGES[wg.stage] ?? ''}`),
      check('建てる場所を決めて整地', done || !!o && (st.ready || wg.stage !== 'B0'), o ? `(${o.x}, ${o.y}, ${o.z})${wg.stage === 'B0' ? '・整地中' : ''}` : '平地を探索中'),
      check('1. 仮拠点（鉄不要：床・壁・屋根・入口・ベッド・チェスト）', done || st.ready === true || up.started === true, st.ready ? '使用中' : '施工中'),
      // upgrade.completed only means the stone shell and entrance closed (waterguard-stages.js promote); B2-B4 still
      // follow (user 2026-12-02 21:50 JST: 「2段階目: 拡張中」 beside 「拡張 = 完成」).
      check('2. 同じ場所で水守の倉庫へ拡張（設備・収納・水よけ・屋上）', done, done ? '完成' : up.completed ? `外壁と入口まで完成・いま ${wg.stage ?? ''}` : up.started ? '拡張中' : '仮拠点の完成後')
    ]
  }
  return [
    check('水守の倉庫（17×17・ラージチェスト30組・屋上）を段階建築（達成で次へ）', done, done ? '建築完了' : wg.stage ? `${wg.stage} ${WATERGUARD_STAGES[wg.stage] ?? ''}${seen ? '・' + seen : ''}` : '着工待ち'),
    check('B0 建てる場所を決める', done || !!o, o ? `(${o.x}, ${o.y}, ${o.z})` : '平地を探索中'),
    check('B1 住める最小限の拠点（床・壁・屋根・入口・チェスト2組・ベッド）', done || wg.operational === true, wg.operational ? '使用中' : '施工待ち'),
    check('B2〜B4 設備・収納・水よけ・屋上', done, done ? '完成' : wg.stage && wg.stage >= 'B2' ? `いま ${wg.stage}` : '未着手')
  ]
}

function baseChecks (stage, house, check, shared = null) {
  const wg = shared?.playerWaterguard
  if (wg?.starter && require('./house/expedition-home').starterRoute(shared.expeditionStarterOnly, wg)) {
    const seen = wg.observed, pairs = wg.verifiedPairs?.length ?? 0
    const ask = wg.materialRequest
    return [
      check('遠征拠点の整地', !!wg.origin && wg.stage !== 'B0', wg.origin ? (wg.stage === 'B0' ? '整地中' : '完了') : '場所を探索中'),
      check('床・壁・屋根・扉・生活設備', wg.starter.ready || seen?.total > 0 && seen.placements === seen.total,
        seen?.total ? `設置 ${seen.placements} / ${seen.total}` : '施工待ち'),
      ...(ask ? [check('次の建材', false, `${ask.name} ${ask.held ?? '?'} / ${ask.target}`)] : []),
      check('ラージチェストの結合と54枠の確認', pairs >= 2, `${pairs} / 2 組`),
      check('ベッドを復帰地点に登録', stage.reached, stage.reached ? '登録済み' : '確認待ち')
    ]
  }
  if (shared?.waterguardAutoBuild === true && shared.playerWaterguard) return waterguardChecks(stage, shared.playerWaterguard, check)
  const done = Boolean(house?.built || house?.done || stage.reached)
  const leftEntries = house?.left && typeof house.left === 'object'
    ? Object.entries(house.left)
      .filter(([, countLeft]) => Number.isSafeInteger(countLeft) && countLeft > 0)
      .sort((a, b) => b[1] - a[1])
    : []
  const totalLeft = leftEntries.reduce((sum, [, countLeft]) => sum + countLeft, 0)
  const rows = [
    check(
      '設計図どおりの本拠点（7×7・ベッド・チェスト2組等）を建築（達成で次へ）',
      done,
      done ? '建築完了' : totalLeft > 0 ? `残り ${totalLeft} ブロック` : '着工待ち'
    )
  ]
  if (!done && leftEntries.length) {
    for (const [item, countLeft] of leftEntries.slice(0, 6)) {
      rows.push(check(`残り設置: ${HOUSE_ITEM_LABELS[item] ?? item}`, false, `残り ${countLeft} 個`))
    }
  }
  return rows
}

function homeReserveChecks (stage, items, record, { known, shared }, check) {
  const early = record?.early
  const reserveDone = Boolean(early?.reserveReady || stage.reached)
  const chest = reserveCounts(shared)
  const batch = early?.reserveIron ?? null
  const mineReq = early?.mine?.branch?.request?.resource === 'raw_iron' ? early.mine.branch.request : null
  const rawTarget = Number.isSafeInteger(batch?.rawTarget) && batch.rawTarget > 0
    ? batch.rawTarget
    : (Number.isSafeInteger(mineReq?.targetHeld) && mineReq.targetHeld > 0 ? mineReq.targetHeld : 0)
  const ingotTarget = Number.isSafeInteger(batch?.target) && batch.target > 0 ? batch.target : 0
  const homeNeed = Object.fromEntries(home)
  const rows = [check('本拠点のベッドを復帰地点に設定', early?.spawnReady || reserveDone)]

  if (!reserveDone && rawTarget > 0) {
    const rawIron = held(items, 'raw_iron')
    rows.push(check('鉄の原石を集める（今回の精錬目標）', known && rawIron >= rawTarget, fmtCount(known, rawIron, rawTarget, '個')))
  }
  if (!reserveDone && ingotTarget > 0) {
    const ingots = held(items, 'iron_ingot')
    rows.push(check('鉄インゴットを精錬して確保（今回の目標）', known && ingots >= ingotTarget, fmtCount(known, ingots, ingotTarget, '個')))
  }

  for (const [name, label, unit] of HOME_ITEMS) {
    const need = homeNeed[name] ?? 1
    const fullLabel = `${label}（予備${need}＋携行${need}${unit}）`
    if (reserveDone) {
      rows.push(check(fullLabel, true, `箱 ${need}/${need}・持 ${need}/${need}`))
    } else if (!known) {
      rows.push(check(fullLabel, false, `計 ${need * 2}${unit}（受信待ち）`))
    } else if (chest) {
      const inChest = chest[name] ?? 0
      const carried = homeCarryCount(name, items)
      rows.push(check(fullLabel, inChest >= need && carried >= need, `箱 ${inChest}/${need}・持 ${carried}/${need}`))
    } else {
      const carried = homeCarryCount(name, items)
      rows.push(check(fullLabel, false, `持 ${carried}・箱未確認 / 計${need * 2}${unit}`))
    }
  }
  return rows
}

function stageChecks (stage, rawItems, house, record, options = {}) {
  const { early, nether, stronghold, end } = record ?? {}
  const known = options.known ?? Array.isArray(rawItems)
  const items = normalizeItems(rawItems)
  const check = (label, done, value) => ({ label, status: done ? 'done' : 'pending', ...(value == null ? {} : { value }) })
  // Stashed in the home's chests before a nether trip (valuables-bank.js): counted with the bag.
  const kept = name => options.shared ? require('./valuables-bank').stashed({ shared: options.shared, memory: { nether } }, name) : 0

  switch (stage.id) {
    case 'wood': {
      const rows = [check('木以上のツルハシを 1 本確保（達成で次へ）', stage.reached, stage.reached ? '1 / 1 本' : known ? '0 / 1 本' : '受信待ち')]
      if (!stage.reached) {
        const logs = held(items, 'log'), planks = held(items, 'planks'), sticks = held(items, 'stick')
        rows.push(check('必要素材: 板材 3・棒 2（原木 2 本分）', known && planks >= 3 && sticks >= 2, known ? `原木${logs}・板${planks}/3・棒${sticks}/2` : '受信待ち'))
      }
      return rows
    }
    case 'base': return baseChecks(stage, house, check, options.shared)
    case 'stone': {
      const rows = [check('石以上のツルハシを 1 本確保（達成で次へ）', stage.reached, stage.reached ? '1 / 1 本' : known ? '0 / 1 本' : '受信待ち')]
      if (!stage.reached) {
        const cobble = held(items, 'cobblestone'), sticks = held(items, 'stick')
        rows.push(check('必要素材: 丸石 3 個・棒 2 本', known && cobble >= 3 && sticks >= 2, known ? `丸石 ${cobble}/3・棒 ${sticks}/2` : '受信待ち'))
      }
      return rows
    }
    case 'iron': {
      const rows = [check('鉄以上のツルハシを 1 本確保（達成で次へ）', stage.reached, stage.reached ? '1 / 1 本' : known ? '0 / 1 本' : '受信待ち')]
      if (!stage.reached) {
        const ingots = held(items, 'iron_ingot'), rawIron = held(items, 'raw_iron'), sticks = held(items, 'stick')
        rows.push(check('必要素材: 鉄インゴット 3 個（原石 3）・棒 2 本', known && ingots >= 3 && sticks >= 2, known ? `鉄${ingots}/3・原石${rawIron}・棒${sticks}/2` : '受信待ち'))
        // The pickaxe comes out of the house's iron batch (dragon-home-iron.js): the raw iron for the whole batch is
        // mined first and smelted at the house in one go, so 3 ores in the bag are not smelted on their own. The
        // batch's own steps are shown with their counts, so the panel says what the Bot is waiting for.
        const batch = early?.reserveIron ?? null
        const mineReq = early?.mine?.branch?.request?.resource === 'raw_iron' ? early.mine.branch.request : null
        const rawTarget = Number.isSafeInteger(batch?.rawTarget) && batch.rawTarget > 0 ? batch.rawTarget : Number.isSafeInteger(mineReq?.targetHeld) && mineReq.targetHeld > 0 ? mineReq.targetHeld : 0
        const ingotTarget = Number.isSafeInteger(batch?.target) && batch.target > 0 ? batch.target : 0
        if (rawTarget > 0) rows.push(check('いまの作業 1: 採掘場で鉄の原石をまとめて集める（集め終えてから精錬）', known && rawIron >= rawTarget, fmtCount(known, rawIron, rawTarget, '個')))
        if (ingotTarget > 0) rows.push(check(`いまの作業 2: 本拠点のかまどでまとめて精錬（ツルハシ・防具の予備＋携行分）`, known && ingots >= ingotTarget, fmtCount(known, ingots, ingotTarget, '個')))
        if (rawTarget > 0 || ingotTarget > 0) rows.push(check('いまの作業 3: 鉄のツルハシ・防具を作り、予備を本拠点のチェストへ', false, known ? `ツルハシ ${held(items, 'iron_pickaxe')}・鉄 ${ingots}` : '受信待ち'))
      }
      return rows
    }
    case 'base_upgrade': {
      // The water-walled upgrade after iron (user 2026-11-29 22:57 JST): buckets and iron doors from the iron, then the walls.
      const wg = record?.early?.waterguard, up = wg?.starter?.upgrade ?? {}, done = Boolean(stage.reached || up.completed || wg?.done)
      const buckets = held(items, 'bucket') + held(items, 'water_bucket'), doors = held(items, 'iron_door')
      return [
        check('鉄のバケツ 3 個（水を運んで防壁に入れる）', done || (known && buckets >= 3), done ? '完了' : known ? `${buckets} / 3 個` : '受信待ち'),
        check('鉄扉 2 枚（玄関）', done || (known && doors >= 2), done ? '完了' : known ? `${doors} / 2 枚` : '受信待ち'),
        check('仮拠点を同じ場所で水入り防壁の倉庫へ拡張（達成で次へ）', done, done ? '完成' : up.started ? '拡張中' : wg?.starter?.ready ? '鉄がそろい次第' : '仮拠点の完成待ち')
      ]
    }
    case 'home_reserve': return homeReserveChecks(stage, items, record, { known, shared: options.shared }, check)
    case 'diamond': {
      const pieces = diamondEquipment(items)
      const allDone = Boolean(early?.finished || stage.reached)
      const missingDiamonds = allDone ? 0 : pieces.reduce((sum, piece) => sum + (piece.done ? 0 : piece.cost), 0)
      const heldDiamonds = held(items, 'diamond')
      // The road to the diamonds, step by step (user 2026-11-29 00:08 JST: 「細かいロードマップもダッシュボードの目標で
      // 確認できるようにして」): the carried iron kit, the house reserve, the shaft down to the lower layer, its storage
      // room, its corridors; then the diamonds and the six pieces.
      const branch = early?.mine?.branch
      const diamondLayer = selectedLayer(branch, 'diamond')
      const lower = upperMineStatus(branch, diamondLayer?.id ?? null)
      const kit = HOME_ITEMS.filter(([name]) => name !== 'food')
      const kitHeld = kit.filter(([name]) => homeCarryCount(name, items) >= 1)
      const kitMissing = kit.filter(([name]) => homeCarryCount(name, items) < 1).map(([, label]) => label.replace(/^鉄の/, ''))
      const ironPick = ['iron_pickaxe', 'diamond_pickaxe', 'netherite_pickaxe'].some(name => held(items, name) > 0)
      const shield = held(items, 'shield') > 0, food = held(items, 'food')
      const descentReady = ironPick && shield && food >= 4
      const shaft = branch?.shaft
      const shaftDown = allDone || Boolean(diamondLayer && shaft?.landings?.[diamondLayer.id] === true)
      const request = branch?.request
      const requestedLayer = branch?.plan?.layers?.find(layer => layer.id === request?.layer)
      const asked = !allDone && request?.resource ? check(`いま採掘場に頼んでいる物: ${bare(request.resource)}${Number.isFinite(requestedLayer?.y) ? `（Y${requestedLayer.y}）` : ''}`, false, fmtCount(known, held(items, bare(request.resource)), request.targetHeld, '個')) : null
      return [
        // Use the selected diamond level, never the nearby iron layer sharing a historical 'lower' ID.
        check('1. 下りる装備（鉄のツルハシ・盾・調理済み食料4）', allDone || (known && descentReady), allDone ? '揃っています' : known ? `ツルハシ ${ironPick ? '○' : '×'}・盾 ${shield ? '○' : '×'}・食料 ${food}/4` : '受信待ち'),
        check('2. 鉄の防具一式（下りる前に揃える）', allDone || (known && !kitMissing.filter(name => !/ツルハシ|剣|盾|バケツ/.test(name)).length), known ? `${kitHeld.length} / ${kit.length}${kitMissing.length ? '・不足 ' + kitMissing.join('・') : ''}` : '受信待ち'),
        check(`3. 縦坑をダイヤ用の層${Number.isFinite(diamondLayer?.y) ? `（Y${diamondLayer.y}）` : ''}まで掘って着底`, shaftDown, shaftDown ? '着底済み' : Number.isFinite(shaft?.dugDepth) ? `いま Y${shaft.dugDepth}` : '未着手'),
        // Two pairs first for diamonds (mine-commissioning.js INITIAL_PAIRS); the rest of the room comes later.
        check('4. 下層収納室のラージチェストを設置（まず2組）', allDone || lower.builtPairs >= Math.min(2, lower.plannedPairs || 2), lower.plannedPairs ? `${Math.min(lower.builtPairs, 2)} / ${Math.min(2, lower.plannedPairs)} 組` : '計画待ち'),
        check('5. 下層の坑道を掘ってダイヤを探す', allDone, lower.stepCount ? `${lower.cursor} / ${lower.stepCount} 手` : '未着手'),
        ...(asked ? [asked] : []),
        check(
          'ダイヤ必要数（全6部位で29個・達成で次へ）',
          allDone || (known && heldDiamonds >= missingDiamonds),
          allDone ? '6 / 6 部位' : known ? `所持 ${heldDiamonds} / 残り ${missingDiamonds} 個` : '受信待ち'
        ),
        // The six pieces in one row, so the stage stays within the panel's rows (player-dragon-dashboard.test.js).
        check(
          'ダイヤ装備を作る（ツルハシ・剣・ヘルメット・チェスト・レギンス・ブーツ）',
          allDone || pieces.every(piece => piece.done),
          allDone ? '6 / 6 部位' : known ? `${pieces.filter(piece => piece.done).length} / 6 部位${pieces.some(piece => !piece.done) ? '・次 ' + pieces.find(piece => !piece.done).label : ''}` : '受信待ち'
        )
      ]
    }
    case 'nether': {
      const outfitted = Boolean(early?.outfitted || stage.reached)
      const gateLit = Boolean(nether?.homeGate || stage.reached)
      const gearCount = ['golden_boots', 'shield', 'flint_and_steel', 'bow'].filter(name => held(items, name) >= 1).length
      const arrows = held(items, 'arrow'), food = held(items, 'food'), cobble = held(items, 'cobblestone'), obsidian = held(items, 'obsidian')
      return [
        check('偵察装備（金ブーツ1・盾1・火打石1・弓1）', outfitted || (known && gearCount === 4), outfitted ? '4 / 4 種' : fmtCount(known, gearCount, 4, '種')),
        check('矢を集める（32 本）', outfitted || (known && arrows >= 32), outfitted ? '32 / 32 本' : fmtCount(known, arrows, 32, '本')),
        check('調理済み食料を集める（32 個）', outfitted || (known && food >= 32), outfitted ? '32 / 32 個' : fmtCount(known, food, 32, '個')),
        check('丸石を集める（128 個）', outfitted || (known && cobble >= 128), outfitted ? '128 / 128 個' : fmtCount(known, cobble, 128, '個')),
        check('ネザーゲート用の黒曜石（10 個）', gateLit || (known && obsidian >= 10), gateLit ? '10 / 10 個' : fmtCount(known, obsidian, 10, '個')),
        check('偵察装備の装着と本拠点での出発確認', outfitted),
        check('現世のゲートを点火して記録', gateLit),
        check('ネザー側のゲートと退避場所を確認', Boolean((nether?.gate && nether?.sheltered) || stage.reached)),
        check('現世に戻り、ゲートの往復を確認（達成で次へ）', stage.reached)
      ]
    }
    case 'rods': {
      const rods = held(items, 'blaze_rod') + kept('blaze_rod')
      const budget = held(items, 'ender_eye') + kept('ender_eye') + held(items, 'blaze_powder') + kept('blaze_powder') + 2 * rods
      const wart = held(items, 'nether_wart')
      const cream = held(items, 'magma_cream') + held(items, 'slime_ball')
      const potions = fireResistancePotions(items)
      const banked = Boolean(nether?.banked || stage.reached)
      const brewed = Boolean(nether?.brewed || stage.reached)
      return [
        check('ネザー要塞またはブレイズの出現場所を発見', Boolean(nether?.fortress || nether?.blazeSite || stage.reached)),
        // The brew is made when its wart is at hand and is not waited on (dragon-nether.js): shown only once it is under way.
        ...(banked && !stage.reached ? [check('最初のブレイズロッド 2 本を本拠点へ預ける', true, '2 / 2 本')] : []),
        ...(brewed || wart >= 1 || potions >= 1 ? [check('耐火のポーション（材料が手元にある時だけ醸造）', brewed, brewed ? '確保済み' : known ? `ウォート${wart}・玉${cream}・${potions} 本` : '受信待ち')] : []),
        check(`アイ ${EYES_WANTED} 個分のブレイズ素材（ロッド ${Math.ceil(EYES_WANTED / 2)} 本分）で帰還（達成で次へ）`, stage.reached, stage.reached ? `${EYES_WANTED} / ${EYES_WANTED} 個分` : fmtCount(known, budget, EYES_WANTED, '個分'))
      ]
    }
    case 'stronghold': {
      const departed = Boolean(stronghold?.departed || stronghold?.portal || stage.reached)
      const eyes = held(items, 'ender_eye') + kept('ender_eye'), pearls = held(items, 'ender_pearl') + kept('ender_pearl'), gold = held(items, 'gold_ingot')
      const beds = held(items, 'bed'), chests = held(items, 'chest')
      const iron = held(items, 'iron_ingot'), planks = held(items, 'planks'), tables = held(items, 'crafting_table')
      const arrows = held(items, 'arrow'), food = held(items, 'food'), cobble = held(items, 'cobblestone'), water = held(items, 'water_bucket')
      const pearlSummary = gold > 0 ? `アイ ${eyes}/${EYES_WANTED}（玉${pearls}・金${gold}）` : `アイ ${eyes}/${EYES_WANTED}（玉${pearls}）`
      return [
        check(`エンダーアイを ${EYES_WANTED} 個用意（エンダーマン・手持ちの金での交易でパール収集）`, departed || (known && eyes >= EYES_WANTED), departed ? `${EYES_WANTED} / ${EYES_WANTED} 個` : known ? pearlSummary : '受信待ち'),
        check('前哨用のベッド 1 個・チェスト 2 個を用意', departed || (known && beds >= 1 && chests >= 2), departed ? '準備済み' : known ? `ベッド${beds}/1・箱${chests}/2` : '受信待ち'),
        check('前哨予備の圧縮資材（鉄27・板材12・作業台1）', departed || Boolean(stronghold?.reserve) || (known && iron >= 27 && planks >= 12 && tables >= 1), departed || stronghold?.reserve ? '準備済み' : known ? `鉄${iron}/27・板${planks}/12・台${tables}/1` : '受信待ち'),
        check('地下要塞のポータル部屋を発見', Boolean(stronghold?.portal || stage.reached)),
        check('前哨ベッドを復帰地点に設定', Boolean(stronghold?.spawnAt || stage.reached)),
        check('前哨チェストに再出撃装備を現地クラフトして備蓄', Boolean(stronghold?.reserve || stage.reached)),
        check('本戦用の消耗品（矢128・食料32・丸石128・水バケツ1）', stage.reached || (known && arrows >= 128 && food >= 32 && cobble >= 128 && water >= 1), stage.reached ? '確認済み' : known ? `矢${arrows}/128・食${food}/32・石${cobble}/128` : '受信待ち'),
        check('起動したポータル 9 マスと本戦の装備を確認（達成で次へ）', stage.reached)
      ]
    }
    case 'end': {
      const cleared = Array.from({ length: 10 }, (_, index) => end?.spikes?.[index]?.cleared).filter(Boolean).length
      if (end?.preexisting) return [
        { label: 'クリスタルのない柱を確認', status: 'skipped' },
        check('開通済みの帰還ポータルを確認', true)
      ]
      return [
        check('ドラゴンを観測', end?.dragon),
        check('クリスタルのない柱を確認', cleared === 10, `${cleared} / 10 本`),
        check('戦闘後に帰還ポータルが開通したことを確認', end?.victory)
      ]
    }
    case 'return': return [
      ...(Number.isSafeInteger(record?.deathCount) && record.deathCount >= 0 ? [check('死亡回数', true, `${record.deathCount}回`)] : []),
      check('帰還ポータルを確認', end?.victory || end?.preexisting),
      check('生存したまま現世に戻ったことを確認（遠征完了）', stage.reached)
    ]
  }
}

module.exports = { shortLabels, diamondEquipment, stageChecks, branchMineChecks }
