# NOTICE（第三者のデータ・ソフトウェアの表記）

jp-address 本体のソースコードは MIT ライセンス（`LICENSE`）です。ただし、実行時に取り込む住所データと、一部の依存ソフトウェアには別の条件があります。再配布・公開の際は、このファイルを同梱してください。

## 1. 住所データ（リポジトリには含まれません）

jp-address は、次のデータを**利用者が自分で取得して取り込む**構成です。データ本体はこのリポジトリに含まれません。取り込んだ世代（`data/generations/`、`sources/` にコピーされる upstream の原ファイルを含む）は `.gitignore` で除外されています。upstream（`japanese-addresses-v2`）はこのリポジトリの外に置きます。

| データ | 提供元 | 条件 |
|--------|--------|------|
| Geolonia 住所データ（`japanese-addresses-v2` の生成物） | Geolonia, Inc. <https://github.com/geolonia/japanese-addresses-v2> | CC BY 4.0（<https://creativecommons.org/licenses/by/4.0/deed.ja>）。生成スクリプトは MIT |
| アドレス・ベース・レジストリ | デジタル庁 <https://www.digital.go.jp/policies/base_registry_address> | 提供元の利用規約に従う |
| 位置参照情報（大字・町丁目レベル） | 国土交通省 <https://nlftp.mlit.go.jp/isj/>（upstream の `DATA.md` に元データとして記載され、町字データの生成で使われています） | 提供元の利用規約に従う |

### 出典表記の例

取り込んだデータや、そこから生成した結果（`index.sqlite`、API の検索結果、CSV 出力など）を第三者へ提供する場合は、次のような出典を明記してください。

> 本データは Geolonia 住所データ（CC BY 4.0）を加工して作成しています。元データ: デジタル庁 アドレス・ベース・レジストリ、国土交通省 位置参照情報。

- CC BY 4.0 の条件（出典の表示、ライセンスへのリンク、改変した旨の表示）を満たしてください。
- デジタル庁・国土交通省の利用規約は、取得時点のものを各自で確認してください。この文書は法的助言ではありません。
- 世代ごとの `manifest.json` に、元データの更新日・upstream commit・ソースファイルのハッシュが記録されます。出典の特定に使えます。

## 2. fixture データ

`fixtures/addresses.json` は、動作確認用に作成した小規模データです（都道府県庁所在地付近の市区町村・町字などを、小数点以下数桁の概数座標で記したもの）。upstream のデータを複製したものではありません。精度は保証せず、実用の検索には使えません。詳細は `fixtures/README.md` を参照してください。

## 3. WebUI の地図

WebUI（`packages/web`）の地図表示モードは、既定で `osm` です。`osm` のとき OpenStreetMap の標準タイルサーバー（`tile.openstreetmap.org`）へタイルを要求します。

- 地図データ © OpenStreetMap contributors（ODbL）。画面上の出典表示は削除しないでください。
- OpenStreetMap のタイル利用ポリシー（<https://operations.osmfoundation.org/policies/tiles/>）に従ってください。大量アクセスや業務利用には、自前のタイルサーバーか商用タイルを使ってください。
- 外部へ地図を取りに行かない場合は、地図モードを `none`、または `VITE_INTERNAL_TILE_URL` で内部タイルを指定する `internal` にします。
- 検索語・住所本文はタイル要求に含まれません（送られるのはタイル座標と、ブラウザが付ける通常の HTTP ヘッダです）。

## 4. 依存ソフトウェア

主な依存は次のとおりです。正確なバージョンは `pnpm-lock.yaml`、各パッケージの `package.json`、`clients/python/pyproject.toml`、`clients/r/DESCRIPTION` を参照してください。

| 名前 | 用途 | ライセンス（一般的な表示） |
|------|------|------|
| Fastify、`@fastify/cors`、`@fastify/multipart` | API サーバー | MIT |
| better-sqlite3（同梱の SQLite を含む） | 検索インデックス | MIT（SQLite はパブリックドメイン） |
| iconv-lite | CSV 文字コード変換 | MIT |
| React、React DOM | WebUI | MIT |
| Leaflet | 地図表示 | BSD-2-Clause |
| Vite、`@vitejs/plugin-react` | WebUI ビルド | MIT |
| TypeScript、tsx | ビルド・実行 | Apache-2.0 / MIT |
| httpx | Python クライアント | BSD-3-Clause |
| httr2、jsonlite | R クライアント | MIT |

上の表は一般に知られているライセンスをまとめたものです。依存先のバージョンアップでライセンスが変わる場合があるため、公開前に `pnpm licenses list` などで実際の値を確認してください。
