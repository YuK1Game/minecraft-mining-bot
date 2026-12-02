'use strict'

// One vocabulary for the producer and dashboard. Legacy messages have no
// metadata: only known, anchored producer/event families are recognized here.
// New producers should pass level/category explicitly, not add body keywords.
;(function (root, factory) {
  const api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.BotLogLabels = api
})(typeof globalThis === 'object' ? globalThis : this, function () {
  const LEVELS = Object.freeze(['DEBUG', 'INFO', 'WARN', 'ERROR'])
  const CATEGORIES = Object.freeze({
    system: 'システム', connection: '接続', planning: '判断', movement: '移動',
    mining: '採掘', building: '建築', storage: '収納', crafting: '製作',
    combat: '戦闘', safety: '安全', inventory: '持ち物'
  })

  // quarry-job's machine events already identify the operation. Never inspect
  // the following JSON: an error string there can describe a normal recovery.
  const quarryCategories = Object.create(null)
  for (const [category, events] of Object.entries({
    system: 'worker_failed persistence_failed stop_intent_save_failed stop_failed debug_action',
    planning: 'state auto_resume auto_resume_failed deferred layer_retry false_completion_reopened animal_clearing_configured cargo_loss_acceptance_configured spare_armor_configured dirt_supply_configured tools_configured exit_configured',
    movement: 'stance_unroutable pose_confirmed pose_returned travel_outside travel_rebound travel_rebound_failed egress_dirt_limited',
    mining: 'error earlier_layer_leftovers capacity_before_mine slow_cell_deferred slow_break slow_break_wait mine_stance_refused mine_failed work_layer_reopened terrain_request_failed terrain_requested terrain_layer_unobserved terrain_layer_requested terrain_prefetch',
    building: 'work_dirt_demand seal_placement_retry fluid_source_plugged boundary_opening_closed cave_floor_filled fluid_sources_remaining fluid_drain_progress fluid_drain_observed',
    storage: 'storage_configuration_applied final_storage_skipped four_layer_completed four_layer_intent collect_needs_room add_chest_start_unreachable storage_added storage_area_hostile storage_area_wait_timeout storage_area_clear dirt_source_rebound box_operation_rescoped supply_bindings_refreshed storage_recovery_retry storage_auto_reconcile storage_auto_reconcile_failed storage_auto_reconcile_blocked capacity_wait_resume supply_placement_not_sent storage_untouched_restart cargo_loss_auto_stopped cargo_loss_box_found cargo_loss_search supply_loss_auto_stopped supply_loss_box_found supply_loss_search supply_box_loss_accepted carried_storage_loss_accepted',
    inventory: 'pickup_unverified inventory_resynced resync_failed hand_unavailable tool_observation_replan tool_reserve_replan item_stuck collected',
    combat: 'combat_resume animal_clear_start animal_cleared animal_attack_refused animal_clear_skipped',
    safety: 'settle_timeout ate eat_failed emergency_return low_health hazard'
  })) for (const event of events.split(' ')) quarryCategories[event] = category
  const quarryErrors = new Set('worker_failed persistence_failed stop_intent_save_failed stop_failed error'.split(' '))
  const quarryWarnings = new Set(('pickup_unverified resync_failed settle_timeout eat_failed emergency_return low_health hazard travel_rebound_failed animal_attack_refused slow_break mine_failed terrain_request_failed terrain_layer_unobserved storage_area_wait_timeout storage_recovery_retry storage_auto_reconcile_failed storage_auto_reconcile_blocked auto_resume_failed cargo_loss_auto_stopped supply_loss_auto_stopped').split(' '))
  const quarryDebug = new Set('pose_confirmed terrain_requested terrain_layer_requested terrain_prefetch fluid_drain_progress debug_action'.split(' '))
  const returnStages = Object.freeze({ '状態の確認': 'planning', '出発位置の確保': 'movement', '拠点へ移動': 'movement', 'チェストへ接近': 'movement', 'チェストの確認': 'storage', '収納': 'storage', '収納の確認': 'storage', '作業の再開': 'planning' })

  // Order matters. Judgment remains judgment even if the reason mentions an
  // enemy, mining or a failed attempt. These are event prefixes, not searches.
  const categories = [
    ['planning', /^(?:判断(?:[（(:：])|作業の持ち主は|次の行動[:：]|次の目標は|モード[:：]|目的\s|再起動の前にプレイ中|止まっていたので再開|立ち止まり検知[:：]|再接続後に一時停止中のジョブ|同じワールドのジョブを復元|再起動後の確認[:：]|復元失敗\s|帰還(?:\[[^\]\r\n]{1,120}\])?\s*を(?:引き継|保留|再開|始め|あきらめ))/u],
    // Concrete active events precede broad producer families. Reusing a table
    // is storage; making one is crafting. Using a house door is movement.
    ['planning', /^拠点拡張（early\.base_finish）(?:の進捗が止まったため|で立ち止まりが重なったため)/u],
    ['storage', /^(?:チェスト\s*\(-?\d|チェストの2つ目|チェストにしまえません|(?:仮設の)?(?:作業台|かまど)(?:を回収|は回収待ち|の回収)|拠点を家のラージチェスト|予備チェストに鉄の装備)/u],
    ['building', /^(?:家(?:の(?:ベッド|ラージチェスト|かまど|作業台|入口))?(?:が(?:壊れ|直った)|の修理)|地上の湧き潰しの松明|置いた松明が残っていません|近くに(?:拠点の家を建てられる|17×17の平地がないため))/u],
    ['movement', /^(?:水守の倉庫の(?:扉の間|二重扉を通って|出口の通行|通行と扉の閉鎖)|家のドアから|拠点の家のドア(?:に(?:手|触)|を開け|\s*\()|(?:内扉|外扉)を(?:入る|出る)向きに|はしごで屋上を|本拠点(?:の入口へ|への長距離移動|の中の\s+-?\d)|帰路の床の記録|地下(?:（y=|にいるため)|マスの中央に(?:立ち直|立てません))/u],
    ['mining', /^(?:引退していた近くの採掘場|拠点に近い引退済みの採掘場|(?:入口の支持位置を使えないため|次の足場を設置できない空洞を確認したため|採掘範囲を使い終えたため)、確認済みの施工を残して次の採掘場を調べます)/u],
    ['system', /^(?:\[地図\]|診断スナップショット|処理の停止|定期処理\(|行動コード|状態API[:：]|管理画面[:：]|Bot監視ページ[:：]|コード更新を見送り|拠点記録を保存・復元|設備の所有記録|遠征の(?:次元移動|死亡地点)を保存)/u],
    ['connection', /^(?:Realms(?:参加先取得|接続バージョン)|Microsoft認証[:：]|ログイン(?:用プロフィール|成功)[:：]|接続(?:先|終了)[:：]|サーバーとの接続が|ワールドに参加しました|参加位置|Botが異常終了しました|短時間の再接続が上限|サーバーの通信警告[:：])/u],
    ['safety', /^(?:待機保護|不死のトーテム|ダメージを検知|死亡(?:しました|後の通常リスポーン)|読み込み中に近くのクリーパー|危険を検知しました|箱の作業中に被弾|食事(?:[:：]|の結果|を見送り)|待機中の食事|食べました|非常食として|食料がなく満腹度|ここに避難の穴|避難の処理|射線から外れる歩き)/u],
    ['combat', /^(?:戦闘(?:開始|終了|状態|接近|スライス)[:：]|射撃(?:中断|未確認|後の標的ダメージ)[:：]|射線(?:確保の候補なし|の通る位置へ移動)[:：]|矢(?:を発射|の誤差)[:：]|剣で攻撃[:：]|間合いの取り直し[:：]|クリーパー(?:膨張開始|後退開始|後退終了|回避|至近の打撃)[:：]|引き絞りを保ったまま標的を切替[:：])/u],
    ['inventory', /^(?:持ち物(?:が|を|に)|防具を|予備装備の取り戻し判定|拾得[:：]|食料を得ました|羊毛を得ました|歩いて届かない場所のアイテム|落ちている|狩りの(?:前に|武器に)|原木\s+\d+\s+本を持っています)/u],
    ['storage', /^(?:帰還の記録を保存|チェスト(?:の記録|にしま|を2つ|を置)|ラージチェスト|仮設チェスト|未完成チェスト|既存チェスト|送信済みチェスト|2つ目のチェスト|補給箱(?:[:：]|を再登録|の再登録)|箱の回収を優先して戦闘を保留|収納回収(?:照合|内容差分)[:：]|手動収納(?:（|[:：])|拠点のチェスト|本拠点のラージチェスト)/u],
    ['crafting', /^(?:松明用に原木から木炭|原木から板材を作|チェストを作|作業台を(?:作|置)|ベッドを作|本拠点のかまど|建設中の拠点のかまど|かまど\s*[（(]|同じ材料と燃料の調理|給水の往復を減らすため|バケツを\s*\d+\s*個にしました)/u],
    ['building', /^(?:拠点の家|水守の倉庫|家(?:の修理|が壊れ|のまわりに苗木)|保留していた家の修理|松明(?:を|の処理)|拠点の横に無限水源|給水の前に|施工の立ち位置|足場づくりの前に|拠点の材料の計画|拠点の敷地にかかる木)/u],
    ['movement', /^(?:長距離移動|チャンク移動|位置[:：]|移動の起点を照合[:：]|掘り上がり[:：]|地上へ出|帰還(?:\[|の処理|を|$)|立ち止まり対応[:：]|地形[:：]|歩く道の閉じたドア|ブロックの縁に立って|掘る・積む道|歩ける道がないため|水(?:の中で止ま|から上が)|岸(?:へ|\s*[（(])|柱(?:を|の横)|真上へ|近くの上が乾いた場所|近く（12マス以内）|横へ掘る途中|掘った坑道|坑道を|空の見える場所|段を掘って出る先|自律作業が止まり|復帰に失敗|まだ地下にいます|探していたものが見つかったため)/u],
    ['mining', /^(?:採掘(?:場|候補|層|を開始)|既設の採掘層|縦坑のみ施工中の採掘場|下層の地形|この木を最後まで|伐っていた木|木の計画|石を採るため|原木を壊|近くに届く原木|地面から届かない原木|足場(?:の処理|から原木|の片付け|のブロック)|残っていた足場|足場を片付け|柱1段NG)/u]
  ]
  const errors = /^(?:定期処理\([^\r\n)]{1,100}\)に失敗[:：]|開始に失敗\s|帰還の処理に失敗\s|復帰に失敗\s|短時間の再接続が上限)/u
  const warnings = /^(?:チャンク移動に失敗[:：]|処理の停止の内訳を記録できません[:：]|\[地図\]\s*(?:記録|保存)できませんでした[:：]|拠点記録を保存・復元できませんでした[:：]|設備の所有記録を保存できません[:：]|(?:帰還|チェスト|仮設チェスト)の?記録を保存できません|診断スナップショットの保存を見送りました[:：]|持ち物が未確定になりました[:：]|食事の結果が未確認です|処理の停止を検知[:：]|待機保護の非常停止[:：]|不死のトーテムが発動しました|ダメージを検知しました[:：]|死亡しました|危険を検知しました|箱の作業中に被弾|サーバーの通信警告[:：]|Botが異常終了しました|接続終了[:：]|サーバーとの接続が閉じられました|参加位置を確認できませんでした[:：]|射撃未確認[:：]|未完成チェストの記録を保存できないため|復元失敗\s|補給箱の再登録をせずに再開します)/u
  const diagnostics = /^(?:戦闘(?:状態|接近|スライス)[:：]|間合いの取り直し[:：]|矢の誤差[:：]|採掘候補\s+\d+\/\d+[:：]|移動の起点を照合[:：]|処理の停止の内訳|収納回収(?:照合|内容差分)[:：]|待機保護の(?:探索|体勢|体勢詳細|経路|近傍敵|敵一覧)(?:[:：（]))/u

  function classifyLegacyMessage (message) {
    let text = String(message ?? '').trimStart()
    // Only these observed wrappers carry a mode rather than an activity.
    for (let i = 0; i < 2; i++) text = text.replace(/^(?:プレイヤーモード|遠征|露天掘り)[:：]\s*/u, '')
    const quarry = /^\[quarry\]\s+([a-z_]+)(?:\s|$)/.exec(text)
    if (quarry) {
      const event = quarry[1]
      return { level: quarryErrors.has(event) ? 'ERROR' : quarryWarnings.has(event) ? 'WARN' : quarryDebug.has(event) ? 'DEBUG' : 'INFO', category: quarryCategories[event] ?? 'system' }
    }
    const returning = /^帰還(?:\[[^\]\r\n]{1,120}\])?\s+(状態の確認|出発位置の確保|拠点へ移動|チェストへ接近|チェストの確認|収納の確認|収納|作業の再開)(に失敗[:：]|を中断| → )/u.exec(text)
    if (returning) return { level: returning[2].startsWith('に失敗') ? 'WARN' : 'INFO', category: returnStages[returning[1]] }
    const category = categories.find(([, pattern]) => pattern.test(text))?.[0] ?? 'system'
    const level = errors.test(text) ? 'ERROR' : warnings.test(text) ? 'WARN' : diagnostics.test(text) ? 'DEBUG' : 'INFO'
    return { level, category }
  }

  return Object.freeze({ LEVELS, CATEGORIES, classifyLegacyMessage })
})
