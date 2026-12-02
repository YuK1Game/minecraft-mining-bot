'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { LEVELS, CATEGORIES, classifyLegacyMessage } = require('../src/common/log-labels')

test('legacy producer families distinguish work from player/quarry modes and severity', () => {
  const rows = [
    ['Realms参加先取得: HTTP 200、1回目、経過1秒', 'INFO', 'connection'],
    ['行動コードを反映しました。Minecraftへの接続は保持しています。', 'INFO', 'system'],
    ['判断: 遠征［iron］ クリーパーがいるため採掘を見送りします｜理由: 前の移動に失敗', 'INFO', 'planning'],
    ['判断（3 分前から同じ方針）: 収納用チェストを探します', 'INFO', 'planning'],
    ['作業の持ち主は遠征｜いまの目的: iron', 'INFO', 'planning'],
    ['プレイヤーモード: 採掘場: 地下ルートを確認します', 'INFO', 'mining'],
    ['採掘候補 1/31: {"reason":"failed","source":"combat"}', 'DEBUG', 'mining'],
    ['長距離移動: ベッドを回収しました（受信した持ち物で確認）', 'INFO', 'movement'],
    ['長距離移動: リスポーン地点を (1, 64, 2) に設定しました（サーバーの通知で確認）', 'INFO', 'movement'],
    ['遠征: 長距離移動が 3 分進まないため、取り消して次の判断へ進みます', 'INFO', 'movement'],
    ['プレイヤーモード: 拠点の家が完成しました (1, 64, 2)', 'INFO', 'building'],
    ['水守の倉庫: 第2段階の施工を始めます', 'INFO', 'building'],
    ['プレイヤーモード: ラージチェストを置きました (1, 64, 2)', 'INFO', 'storage'],
    ['プレイヤーモード: 松明用に原木から木炭を焼きました（目標 16 本）', 'INFO', 'crafting'],
    ['戦闘開始: target=drowned mode=approach context={"previous":"error","source":"quarry"}', 'INFO', 'combat'],
    ['戦闘接近: target=drowned distance=3.9m mode=- preview=OUT_OF_REACH', 'DEBUG', 'combat'],
    ['プレイヤーモード: 防具を装着できません（操作は中断されました）', 'INFO', 'inventory'],
    ['待機保護の退避開始: op=123 reason=hostile', 'INFO', 'safety'],
    ['不死のトーテムが発動しました: オフハンドを未受信として扱います', 'WARN', 'safety']
  ]
  for (const [message, level, category] of rows) assert.deepEqual(classifyLegacyMessage(message), { level, category }, message)
})

test('known failures and diagnostic events keep their own severity, not words in their details', () => {
  const rows = [
    ['[地図] 保存できませんでした: ENOSPC', 'WARN', 'system'],
    ['プレイヤーモード: 帰還の記録を保存できません（再起動すると引き継げません） disk full', 'WARN', 'storage'],
    ['仮設チェスト記録を保存できません disk full', 'WARN', 'storage'],
    ['持ち物が未確定になりました: {"reason":"timeout"}', 'WARN', 'inventory'],
    ['定期処理(player)に失敗: connection closed', 'ERROR', 'system'],
    ['処理の停止を検知: 350ms 作業={"mining":true}', 'WARN', 'system'],
    ['処理の停止の内訳（計測区間）: combat=200ms error=0', 'DEBUG', 'system'],
    ['待機保護の探索: visited=200 reason=ERROR', 'DEBUG', 'safety'],
    ['[quarry] state {"from":"DEPOSIT","to":"RECOVER","error":"none"}', 'INFO', 'planning'],
    ['[quarry] persistence_failed {"why":"mined","error":"ENOSPC"}', 'ERROR', 'system'],
    ['[quarry] mine_failed {"error":"not confirmed"}', 'WARN', 'mining'],
    ['[quarry] storage_added {"chests":2,"lastError":"failed"}', 'INFO', 'storage'],
    ['[quarry] terrain_prefetch {"y":-55}', 'DEBUG', 'mining'],
    ['[quarry] inventory_resynced {"for":"eat"}', 'INFO', 'inventory'],
    ['[quarry] combat_resume {"to":"MINING"}', 'INFO', 'combat'],
    ['露天掘り: [quarry] storage_added {"chests":2}', 'INFO', 'storage'],
    ['露天掘り: [quarry] persistence_failed {"error":"ENOSPC"}', 'ERROR', 'system'],
    ['露天掘り: 箱の回収を優先して戦闘を保留: target=creeper', 'INFO', 'storage'],
    ['プレイヤーモード: 帰還[r1] 拠点へ移動に失敗: TRAVEL_NO_PROGRESS（再試行の条件 position_changed）', 'WARN', 'movement'],
    ['プレイヤーモード: 帰還[r1] 収納の確認に失敗: TRANSFER_UNCONFIRMED', 'WARN', 'storage'],
    ['プレイヤーモード: 帰還[r1] 収納を中断して待ちます（combat）。目的は保持します', 'INFO', 'storage'],
    ['プレイヤーモード: 帰還[r1] 状態の確認 → 出発位置の確保（READY）', 'INFO', 'planning'],
    ['プレイヤーモード: 帰還[r1] を保留します: 未受信の地形です', 'INFO', 'planning']
  ]
  for (const [message, level, category] of rows) assert.deepEqual(classifyLegacyMessage(message), { level, category }, message)
})

test('unknown text and arbitrary quoted labels do not acquire a false operational category or severity', () => {
  for (const message of [
    '未登録の記録: 採掘 回収 退避 combat error 失敗 切断',
    'メッセージ: 判断: 武器を作ります',
    '注記 [quarry] worker_failed {"error":"failed"}',
    'プレイヤーモード: 未登録の記録 error',
    '[quarry] new_event {"error":"ERROR","operation":"mining"}',
    '[other] プレイヤーモード: 採掘場を調べます',
    null, undefined, ''
  ]) assert.deepEqual(classifyLegacyMessage(message), { level: 'INFO', category: 'system' }, String(message))
})

test('active player storage, house and mine messages retain their activity after the mode wrapper', () => {
  // Actual event families from player-storage/workstation-runtime, house-*,
  // dragon-runtime, mine-sites/controller, and waterguard-access.
  const rows = [
    ['チェスト (15338, 79, 11516) に 24 個しまいました（持ち物 12/36 枠）', 'storage'],
    ['チェスト (-12, -55, 8) は満杯です（受信した空き 0 枠）', 'storage'],
    ['チェスト (1, 64, 2) の横に2つ目を置けないため、別の場所にラージチェストを置きます', 'storage'],
    ['チェスト (1, 64, 2) から取り出せませんでした（UNCONFIRMED）', 'storage'],
    ['チェストの2つ目を置けません (1, 64, 2)', 'storage'],
    ['チェストにしまえません 操作は中断されました', 'storage'],
    ['作業台を回収し、持ち物に戻ったことを確認しました', 'storage'],
    ['かまどを回収し、持ち物に戻ったことを確認しました', 'storage'],
    ['作業台は回収待ちです (1, 64, 2): STATION_UNREACHABLE', 'storage'],
    ['かまどは回収待ちです (1, 64, 2): STATION_FURNACE_NOT_EMPTY', 'storage'],
    ['仮設の作業台は回収待ちです。新しく作り直さず、次の確認を待ちます。', 'storage'],
    ['作業台の回収を保留しました 操作は中断されました', 'storage'],
    ['作業台を作れません', 'crafting'],
    ['作業台を置けません', 'crafting'],
    ['拠点を家のラージチェスト (1, 64, 2) にしました', 'storage'],
    ['予備チェストに鉄の装備があり、持っていないため、取り出して装備します', 'storage'],
    ['家の入口が壊れているため、そこだけ先に直します（2 手）', 'building'],
    ['家のラージチェストが直ったため、残りの修理は保留して作業に戻ります', 'building'],
    ['家のかまどの修理で、いま置ける手がないため保留します', 'building'],
    ['家のベッドの修理が 20 分で終わらないため保留します', 'building'],
    ['地上の湧き潰しの松明を置きました (1, 64, 2)（松明 16 本）', 'building'],
    ['置いた松明が残っていません (1, 64, 2)', 'building'],
    ['近くに17×17の平地がないため、(1, 2) まで探しに行きます', 'building'],
    ['水守の倉庫の二重扉を通って外へ出ました', 'movement'],
    ['水守の倉庫の出口の通行を確認できません', 'movement'],
    ['拠点の家のドアに手の届く場所へ行けません（ドアまで 3m）', 'movement'],
    ['拠点の家のドア (1, 64, 2) を開けました', 'movement'],
    ['内扉を出る向きに通れません（UNCONFIRMED、足元 1, 64, 2）', 'movement'],
    ['外扉を入る向きに通れません（UNCONFIRMED、足元 1, 64, 2）', 'movement'],
    ['はしごで屋上を下りられません（ハッチを確認できません、足元 1, 64, 2）', 'movement'],
    ['本拠点への長距離移動が進まなかったため、掘る・積む道で入口へ行きます（あと 4m）', 'movement'],
    ['帰路の床の記録が多いため、遠いものから 100 個を外しました', 'movement'],
    ['引退していた近くの採掘場（上層Y64・入口 1, 2）を再利用します', 'mining'],
    ['拠点に近い引退済みの採掘場を再利用するため、いまの採掘場は進み具合を残して休ませます', 'mining'],
    ['入口の支持位置を使えないため、確認済みの施工を残して次の採掘場を調べます（保存済み2か所）', 'mining'],
    ['採掘範囲を使い終えたため、確認済みの施工を残して次の採掘場を調べます（保存済み2か所）', 'mining']
  ]
  for (const [body, category] of rows) assert.deepEqual(classifyLegacyMessage(`プレイヤーモード: ${body}`), { level: 'INFO', category }, body)
  for (const body of ['の進捗が止まったため', 'で立ち止まりが重なったため']) {
    assert.deepEqual(classifyLegacyMessage(`遠征: 拠点拡張（early.base_finish）${body}、次の採掘・装備目標を先に進めます。`), { level: 'INFO', category: 'planning' })
  }
  assert.deepEqual(classifyLegacyMessage('チャンク移動に失敗: NO_ROUTE 到着を確認できません'), { level: 'WARN', category: 'movement' })
  assert.deepEqual(classifyLegacyMessage('チャンク移動を中断: CANCELLED 操作を中断しました'), { level: 'INFO', category: 'movement' })
  assert.deepEqual(classifyLegacyMessage('処理の停止の内訳を記録できません: ENOSPC'), { level: 'WARN', category: 'system' })
})

test('the browser and Node use the same frozen vocabulary and legacy classifier', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/common/log-labels.js'), 'utf8')
  const context = vm.createContext({})
  vm.runInContext(source, context)
  const browser = context.BotLogLabels
  assert.deepEqual(Array.from(browser.LEVELS), LEVELS)
  assert.deepEqual(JSON.parse(JSON.stringify(browser.CATEGORIES)), CATEGORIES)
  assert.equal(Object.keys(CATEGORIES).length, 11)
  assert.equal(CATEGORIES.planning, '判断')
  assert.equal('quarry' in CATEGORIES, false, 'quarry is a mode, not an activity category')
  assert.equal('error' in CATEGORIES, false, 'error is severity, not an activity category')
  assert.equal(Object.isFrozen(browser.LEVELS), true)
  assert.equal(Object.isFrozen(browser.CATEGORIES), true)
  for (const message of ['長距離移動: ベッドを回収しました', '[地図] 保存できませんでした: disk full', '判断: 戦闘への参加を見送ります']) {
    assert.deepEqual(JSON.parse(JSON.stringify(browser.classifyLegacyMessage(message))), classifyLegacyMessage(message))
  }
})
