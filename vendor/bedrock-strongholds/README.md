# 統合版の地下要塞候補の計算

`index.js` はワールドのシード値をローカルの計算専用ワーカーに渡します。村の下の候補と通常の配置候補について部屋の中心を計算し、水平座標だけを返します。ワーカーから WebAssembly にファイル、通信、環境変数の権限を渡しません。メモリの上限は 8 MiB、ワーカーの制限時間は 3.5 秒です。計算が失敗した場合は既存のシード計算と現地の観測を続けます。

`strongholds.wasm` は [Cubiomes Bedrock の固定版](https://github.com/Demeno/cubiomes-bedrock/tree/b790b76f54fdd3afd1cb99674eb3fea1923a1bd7) と `lookup.c` からビルドしています。使用する生成モデルは同版の `MC_NEWEST`（26.60）です。Bot は統合版 1.26.60 と 1.26.70 で候補の選択に使います。生成条件が異なるワールドや既に生成された地形では予測がずれる可能性があります。高さ、アイの有無、ポータル起動の判定にはサーバーから受信したブロックを使います。

## 再ビルドの確認

通常のプレイではビルドも追加のインストールも不要です。開発時は [Zig 0.15.2](https://ziglang.org/download/) と [固定版のソース](https://codeload.github.com/Demeno/cubiomes-bedrock/tar.gz/b790b76f54fdd3afd1cb99674eb3fea1923a1bd7) を展開し、リポジトリのルートで次の形式で実行します。出力先は新規のファイルを指定します。

```text
node vendor/bedrock-strongholds/build.cjs <zigの実行ファイル> <展開したソースのルート> <比較用の新しい.wasm>
node --test test/player-stronghold-seed-sites.test.js
```

ビルドスクリプトは生成物と同梱物の SHA-256 の一致を検査します。Windows x86-64 で確認した値を記載します。

| ファイル | SHA-256 |
| --- | --- |
| cubiomes-bedrock の tar.gz | `0bcc6e1d9fcceb4ee4241f5f84dcf7827e52056318d8ff51d2087b91f9955869` |
| zig-x86_64-windows-0.15.2.zip | `3a0ed1e8799a2f8ce2a6e6290a9ff22e6906f8227865911fb7ddedc3cc14cb0c` |
| strongholds.wasm | `60937e90b75c71102c03abe75fd65d7e3b975e9da0c28b20227a12a1785c061e` |

第三者の著作権表示とライセンスは [NOTICE.txt](NOTICE.txt) にあります。
