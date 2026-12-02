# Minecraft Realms Bot

Minecraft 統合版（Bedrock）**1.26.60** の Realm に、別の Microsoft アカウントのプレイヤーとして参加する Node.js 製の自律 Bot です。接続を保ったまま行動コードを差し替えられます（ホットリロード）。

Bot には2つのモードがあり、管理画面のモード切替（⛏ 露天掘り｜🧭 プレイヤー）またはターミナルの `/mode` で切り替えます。選んだモードは保存され、次回起動時も引き継ぎます（既定は露天掘り）。

| モード | 内容 | 状態 |
| --- | --- | --- |
| 🧭 **プレイヤー**（`src/modes/`） | 手ぶらから木・石の道具と拠点を整え、計画したブランチマイニングで鉄・ダイヤを集め、ネザー・地下要塞・エンダードラゴン討伐まで進む | 開発中。段階ごとの状態は [ロードマップ](docs/player-roadmap.md) |
| ⛏ **露天掘り**（`/quarry`、`src/quarry/`） | 指定チャンクを上から1層ずつ掘り下げ、資材をシュルカーボックスへ収納する | 実Realmで5,000ブロック以上の採掘を確認。ジョブ全体の完了は検証中 |

どちらのモードも、成果は**サーバーから受信した情報だけ**で確定します（採掘は受信した空気、設置はブロック更新と消費、回収・クラフトは実インベントリの変化）。未受信の地形や未確認の持ち物は安全・空とは見なしません。進行のためにアイテム生成・ワープ・ブロック削除のコマンドは使いません。

## 必要なもの

- Node.js 24 以降
- 対象 Realm に招待済みの、Bot 用 Microsoft アカウント（普段のアカウントとは別にすると同時に遊べます）

## セットアップと起動

```powershell
Set-Location G:\Projects\MinecraftBot
npm install
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
npm run dashboard   # 管理画面から接続・操作する場合（推奨）
# または
npm start           # ターミナルだけで接続して操作する場合
```

初回はターミナルまたは管理画面に表示される Microsoft 認証ページでコードを入力し、Bot 用アカウントを選びます。普段のアカウントが自動で選ばれる場合は、シークレット／InPrivate ウィンドウで開き直してください。`REALM_ID` が空欄なら一覧から接続先を選びます（`q` で取り消し）。

同じアカウントをゲーム画面と Bot で重ねて使う場合は、先にゲーム側を Realm から退出させてください。同じプロフィールでの二重起動はロック（`src/host/process-lock.js`）で防ぎます。

### npm スクリプト

| コマンド | 動作 |
| --- | --- |
| `npm run dashboard` | 統合管理画面を起動（`http://127.0.0.1:3001`）。画面から接続・認証・開始まで操作でき、別途 `npm start` は不要 |
| `npm start` | 接続してコード更新を監視。ターミナルコマンドで操作 |
| `npm run auto` | プレイヤーモードで遠征を開始・再開。`scripts/keep-alive.js` が監視し、異常終了時は自動で再接続 |
| `npm run auto:once` | プレイヤーモードを1プロセスだけ起動（自動再接続なし） |
| `node scripts/keep-alive.js --connect-only` | 接続だけで起動し、異常終了時は自動で再接続 |
| `npm run realms` | 参加できる Realm の一覧を表示（ワールドには入らない） |
| `npm run diagnose` | 最新の `.local/incidents/` と稼働状態の読み取り専用サマリ（`-- --offline` / `-- --json`） |
| `npm run incident:fixture` | 停滞スナップショットから再現フィクスチャ・テスト雛形を生成 |
| `npm run loadout:reset` | 初期セットのリセット（サンドボックス専用のデバッグ。[初期セットの仕様](docs/loadout-reset.md)） |

テスト関連のスクリプトは「[開発とテスト](#開発とテスト)」を参照してください。

### ターミナルコマンド（`npm start` 時）

| 入力 | 動作 |
| --- | --- |
| `/status` | 接続・体力・持ち物・行動・モード・コード更新の状態を表示 |
| `/mode` / `/mode player` / `/mode quarry` | 現在のモード表示／切り替え |
| `/auto` | プレイヤーモードを開始 |
| `/quarry ...` | 露天掘りの計画・開始・一時停止など（後述） |
| `/stop` | 自律行動と露天掘りを停止・一時停止。接続は維持 |
| `/reload` | 保存した行動コードを手動で反映 |
| `/quit`、`Ctrl+C` | 接続とプロセスを終了（自動再接続もしない） |

### 自動再接続

`npm run auto` と `--connect-only` は、`scripts/keep-alive.js` が子プロセスを監視します。**非ゼロの終了コードで異常終了した場合だけ**、待ち時間を2秒から指数的に（最大60秒）増やして同じモードで再接続します。10分間に5回を超えると停止します。正常終了・`/quit`・API の `/disconnect`・停止シグナルでは再接続しません。

## 統合管理画面

`npm run dashboard` を起動し、同じ PC で [http://127.0.0.1:3001](http://127.0.0.1:3001) を開きます。1画面に次をまとめています。

- **コントロール**: 01 接続（ワールド一覧・Microsoft 認証・接続／切断）、02 対象（露天掘りはチャンク範囲、プレイヤーモードは段階ロードマップ）、03 実行（開始・一時停止・再開・緊急停止・キャンセル）。モード切替は見出しのボタン
- **今していること**: 次の作業・待機理由・エラー
- **所持品と装備**: メイン36枠・防具・オフハンド。未受信の枠は「?」と表示し、空とは扱わない。ホバーで数量・耐久・エンチャント、シュルカーはクリックで中身を表示
- **チェスト一覧**: Bot が開いたチェストの位置と中身（`.local/chest-index/`）
- **マップ**（プレイヤーモード）: Bot が受信した地表だけを描画。ホイールで拡大、ドラッグで移動、ダブルクリックで追従
- **露天掘り**: 作業層・採掘数・回収数・搬入数、採掘完了と地上復帰の確認、脱出用の土の過不足
- **Bot のログ**: 日付・ミリ秒つきJST、重要度（DEBUG / INFO / WARN / ERROR）と処理カテゴリを統一。画面では重要度・カテゴリを別々に絞り込み、詳細・日付も検索できます。[ログの仕様](docs/logging.md)。管理者コマンド欄（サンドボックス用デバッグ）

画面を開く・接続するだけでは作業を始めません。管理画面サーバーは Bot 本体と別プロセスで、Bot の退出中は最後の確認値（`.local/dashboard-last.json`）とその時刻を表示します。操作経路はローカル PC 限定で、Host・Origin・一時トークンを検査し、固定のコマンドだけを許可します。詳細は [管理画面の操作手順](docs/dashboard-controls.md) を参照してください。

所持品欄の **ラージチェストへ全収納** は本番用の手動操作です（[手動全収納](docs/manual-chest-deposit.md)）。**デバッグチェスト設置** はオペレーター権限を使うサンドボックス専用の操作です。

## プレイヤーモード

管理画面で「🧭 プレイヤー」→ 開始、または `npm run auto` / `/auto` で始めます。進み方の概要は次のとおりです（詳細は [ロードマップ](docs/player-roadmap.md)）。

1. **土台**: 木を1本ずつ最後まで伐り、木・石の道具を作る。夜や大けがの時はふた付きの穴へ避難する
2. **初期拠点**: 鉄も水バケツも使わない12×5の区画に、ベッド・かまど3・作業台・ラージチェスト2組を先に確保（[初期拠点JSON](src/modes/house/waterguard-starter-base.json)）
3. **ブランチマイニング**: 受信した鉱石配置から2層の採掘場を計画し、はしご縦坑・規則的な通路・鉱脈の埋戻し・松明と各層のラージチェストを施工（[ブランチマイニング仕様](docs/player-branch-mining.md)）。鉄・石炭は採掘場を移す前に同じ縦坑へ層を重ねる
4. **段階建築**: 採掘から帰還するたびに、本拠点「水守の倉庫」（本体17×13・玄関込み17×17、ラージチェスト30組、水入り防護層、屋上迎撃）を少しずつ増築（[完成形JSON](src/modes/house/waterguard-base.json)・[段階建築仕様](docs/player-base-construction.md)）
5. **ネザー・地下要塞・エンド**: 装備を整えてエンダードラゴン討伐へ

全段階に共通する主な決まり:

- 松明で湧き潰ししながら進む（地下・拠点まわり・採掘場の入口。松明16本を在庫目標にし、石炭がなければ原木を木炭にする）
- 鉄以下の道具は耐久0まで使い切る。ダイヤ・ネザライトは耐久予備を残す
- 開いたチェストの位置と中身を記録し、拠点のチェストへ集約する。拠点48m以内では家のかまどを使う
- 帰還・収納の結果はコードで記録し（[帰還の設計](docs/player-return.md)）、止まったら選択や失敗の記憶を捨てて決め直す。停滞は診断スナップショットを `.local/incidents/` へ自動保存（[立ち止まり対応](docs/player-standstill.md)）

本拠点の自動施工・水流・爆破の実Realmでの通し確認は未完了です。

## 露天掘りモード

```
/quarry plan here                     # 今いるチャンク。手持ちのシュルカーへ収納
/quarry plan 2 -1 bottom=40           # チャンク(2,-1)を高さ40まで
/quarry plan 0 0 1 1 combat=off       # チャンク(0,0)〜(1,1)の4チャンク、戦闘連携なし
/quarry start                         # 計画が ready のときだけ開始
/quarry status                        # 進み具合・保留・台帳
/quarry pause | resume | stop | cancel
/quarry accept                        # 一時停止の理由を確認後、残す例外を手動で受け入れる
/quarry load <jobId>                  # .local/quarry/<jobId>.json から再読み込み
```

管理画面からは「チャンク範囲を入力 → 計画を確認 → 開始」で同じ操作ができます。新規ジョブはオーバーワールドの最大4チャンク、入力は**チャンク座標**で、計画は2分で失効します。

- `plan` はワールドを変えずに範囲・保護ブロック・止水セルを調べ、`issues` が空のときだけ `start` できます
- 掘り抜き優先（自然に拾えた分だけ持ち、満杯になったらシュルカーへ収納）。木・葉は採らず、洞窟があっても止まりません
- 鉱石・コンテナ・スポナーなどは壊さず保留。水・溶岩は丸石などで塞ぎます
- 道具は既定で耐久を1回分残します。進行は1回の採掘ごとに `.local/quarry/<jobId>.json` へ保存し、再読み込み・切断後も照合して再開できます
- 終了時は初期セットチェストへ全返却し、範囲に隣接する列で土を積んで地上へ戻ります

詳しくは [洞窟対応](docs/quarry-caves.md)・[下限からの脱出](docs/quarry-bedrock-exit.md)・[着地点の高さ](docs/quarry-lower-landing.md)・[補給](docs/quarry-supply-approach.md)・[作業地点の地形](docs/quarry-worksite-terrain.md)・[シュルカー専用収納](docs/loadout-reset.md) を参照してください。

## 戦闘

接続中は戦闘モードが既定で有効です（50ms 周期、`src/combat/`）。接敵時は採掘・収納・食事などより戦闘を優先し、攻撃が届く（経路と射線が通る）敵だけを迎撃します。剣・弓・クリーパー・低体力時の方針と数値は [戦闘モードの仕様](docs/combat-mode-spec.md) にあります。例外として、自分のシュルカーを壊してから持ち物へ戻るまでは回収を優先します。

## 設定（`.env`）

| 設定 | 初期値・用途 |
| --- | --- |
| `BOT_PROFILE` | `main`。認証キャッシュを分けるローカル名 |
| `REALM_ID` | 空欄なら毎回一覧から選択 |
| `MINECRAFT_VERSION` | 空欄でライブラリ既定と自動検出。行動実装は `1.26.60` 用 |
| `API_PORT` | `3000`。ローカル API の待受ポート（127.0.0.1 のみ） |

認証キャッシュは `.auth/<BOT_PROFILE>/` に保存します。`.auth/`・`.env`・`.local/` は Git の管理対象外です（公開リポジトリのため、コミットしないでください）。

## ホットリロードと再起動

接続を持つ `src/host/host.js` と、差し替える `src/runtime.js`・行動モジュールを分けています。行動コードを保存すると同じ接続のまま反映し、構文・初期化エラーなら旧コードを維持します。クラフト・設置・収納の途中では安全な切替点を待ちます。反映状態は `/status` の `hotReload` で確認できます。

次の変更はホットリロードされないため、**Bot の再起動が必要**です: `src/host/` 配下、認証・通信、依存ライブラリ、`.env`、遅延読み込みのモジュール（例: `src/modes/house/waterguard-runtime.js`）。管理画面側（`scripts/dashboard.js`・`dashboard/`）の変更は管理画面の再起動で反映します。

## ローカル API

同じ PC の `http://127.0.0.1:3000` で利用します（POST は JSON）。

| API | 用途 |
| --- | --- |
| `GET /status`、`GET /blocks?radius=1` | 状態・受信した地形（`known:false` は空気ではない） |
| `POST /agent/start`・`/agent/stop`・`/agent/tick` | 旧サバイバル自律の開始・停止・1回の判断 |
| `POST /reload`・`/disconnect`・`/respawn` | コード更新／明示的な終了／正規リスポーン |
| `POST /move/*`・`/walk/*`・`/mining/*`・`/craft/*` | 移動・採掘・クラフトの個別操作（`preview` / `start` / `stop` など） |
| `POST /combat/attack`・`/combat/defend`・`/combat/stop` | 戦闘の個別操作 |
| `POST /action` | `{ "group": "...", "method": "...", "args": [...] }` で各機能を呼び出す（`quarry`・`storage`・`safety`・`chest`・`furnace`・`inventory` など） |

`/action` の `execute` 系は実際にワールドや持ち物を変更します。

## 開発とテスト

| コマンド | 内容 |
| --- | --- |
| `npm run check` | 全 JS・管理画面 HTML の構文確認と、`scripts/size-budget.json` のサイズ増加警告 |
| `npm run test:fast` | 開発中の高速ユニット確認 |
| `npm run test:review` | 安全回帰・互換の厳格レーン（失敗0件が必須） |
| `npm run test:player` | プレイヤーモードの厳格レーン（失敗0件が必須） |
| `npm run test:loadout` | 初期セット関連のテスト |
| `npm run test:audit` | テストレーン分類・依存の棚卸し |
| `npm run test:compare -- <SHA>` | 厳格レーン以外の全件を基準コミットと比較（CI 用） |
| `npm run benchmark:world` / `benchmark:combat` | 地形参照・戦闘探索の速度計測（接続不要） |
| `npm test` | `node --test` で全テスト |

CI（`.github/workflows/ci.yml`）の構成と速さの決まりは [docs/ci.md](docs/ci.md) にあります。テストの合格はゲーム内での達成の証明ではありません。開発時のルールは [AGENTS.md](AGENTS.md) を参照してください。

## ディレクトリ構成

```
src/            Bot 本体（main.js が入口、runtime.js がホットリロードされる行動の入口）
  host/           接続・API・ホットリロード・ライフサイクル・二重起動ロック（変更時は再起動）
  runtime/        runtime.js から分離したモジュール群
  common/         共有状態スコープ・タイマー管理・保存などの共通部品
  combat/         戦闘モード
  movement/       入力・物理予測・経路探索・警戒付き移動
  travel/         長距離移動
  inventory/      持ち物の記録と検査
  actions/        採掘・設置・クラフト・かまど・チェスト・食事・防具などのゲーム操作
  safety/         待機保護・退避・復帰・拠点保護
  quarry/         露天掘り
  loadout/        初期セット・手動全収納
  modes/          プレイヤーモード（goal/・house/・mining/・light/・return/ ほか）
  survival/       旧サバイバル（一部の処理をプレイヤーモードが利用）
scripts/        keep-alive・dashboard・テストレーン・診断・ベンチマーク
dashboard/      統合管理画面（index.html と control / mode / map / chests / debug の各 js・css）
test/           node --test の自動テスト（fixtures/ に実測データ）
docs/           仕様・計画・運用記録（一覧は docs/README.md）
.local/         実行時の状態・ログ・診断スナップショット（Git 管理外）
```

## ドキュメント

仕様と記録の一覧は [docs/README.md](docs/README.md) にあります。よく使うもの:

- プレイヤーモード: [ロードマップ](docs/player-roadmap.md)・[個別ルール](docs/player-mode-rules.md)・[ブランチマイニング](docs/player-branch-mining.md)・[段階建築](docs/player-base-construction.md)・[帰還](docs/player-return.md)・[設備の再利用](docs/player-equipment-reuse.md)・[立ち止まり対応](docs/player-standstill.md)
- 露天掘り・収納: 上記「露天掘りモード」のリンク、[手動全収納](docs/manual-chest-deposit.md)
- 管理画面: [操作手順](docs/dashboard-controls.md)
- 戦闘: [戦闘モードの仕様](docs/combat-mode-spec.md)
- 品質・CI: [品質改善計画](docs/quality-plan.md)・[CI](docs/ci.md)

## 困ったとき

- **接続先が見つからない**: Bot 用アカウントへの招待・承認、`REALM_ID`、通常のゲームから参加できるかを確認します
- **動かない・止まっている**: 管理画面の「今していること」、`/status`、`npm run diagnose` で停止理由を確認します
- **資材が増えない**: 予測位置やドロップ表示ではなく、受信した実インベントリで判断します
- **コード更新が反映されない**: `/status` の `hotReload.lastError` を確認します。ホスト側・設定の変更は再起動が必要です
- **再接続が上限に達した**: 終了理由とネットワーク・設定を確認してから起動し直します

## 制限

- 物理予測には実験的な Bedrock 対応 fork（prismarine-physics）を使っており、vanilla とは完全には一致しません。潜水・乗り物・エリトラには未対応です
- プレイヤーモードの初期スポーンからエンダードラゴン討伐までの通し検証は未実施です

通信基盤は [bedrock-protocol](https://github.com/PrismarineJS/bedrock-protocol)、通信仕様は [Mojang の公式資料](https://github.com/Mojang/bedrock-protocol-docs)、物理予測は [Bedrock 対応 draft](https://github.com/PrismarineJS/prismarine-physics/pull/152) を参照しています。
