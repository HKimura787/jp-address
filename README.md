# jp-address

ローカルのデータだけで動く、日本住所の検索・正規化・ジオコーディング基盤です。検索ロジックは `@jp-address/core` に集約し、Fastify API、CLI、WebUI、Python/R クライアントが同じ契約（API 型）を使います。

- 外部のジオコーディング API に住所を送りません。地図を表示すると国土地理院からタイルを取得します。
- データは「世代」単位で管理し、検証済みの世代だけを現行に切り替えます。前の世代へのロールバックもできます。
- 全国データの取得・生成は、明示的に実行したときだけ動きます。

[全国データの作成と検証手順](tasks/national-validation.md)と[かな・ローマ字の辞書設定](packages/core/READINGS.md)を参照してください。付属の49件は動作確認用です。

## 目次

1. [必要なもの](#1-必要なもの)
2. [セットアップ](#2-セットアップ)
3. [使い方](#3-使い方)
4. [API リファレンス](#4-api-リファレンス)
5. [CSV 一括処理（バッチ）](#5-csv-一括処理バッチ)
6. [データ世代の管理](#6-データ世代の管理)
7. [設定（環境変数）](#7-設定環境変数)
8. [クライアント（Python / R）](#8-クライアントpython--r)
9. [開発者向け](#9-開発者向け)
10. [セキュリティ](#10-セキュリティ)
11. [トラブルシューティング](#11-トラブルシューティング)
12. [ライセンスと出典](#12-ライセンスと出典)

## 1. 必要なもの

| 項目 | 内容 |
|------|------|
| Node.js | 固定版 `22.9.0`。Windows では `scripts\with-node.ps1` が `E:\AppDev\tools\node-v22.9.0-win-x64` を優先して使います |
| pnpm | 9 以上（`packageManager: pnpm@9.15.0`） |
| Python（任意） | 3.9 以上。Python クライアントを使う場合 |
| R（任意） | R クライアントを使う場合（`httr2`、`jsonlite` が必要） |

## 2. セットアップ

初回に pnpm が無い、または Corepack の署名検証が通らない環境では、次を一度実行してください。以後の pnpm 操作は wrapper 経由にして、pnpm 自身と lifecycle 子プロセスも Node 22.9.0 に固定します。

```powershell
.\scripts\bootstrap-pnpm.ps1
.\scripts\with-node.ps1 pnpm install
.\scripts\with-node.ps1 pnpm run generate:fixture
```

`generate:fixture` は、動作確認用の小規模データ（`fixtures/addresses.json`、49 件）から最初の世代を作ります。実用の検索には、後述の全国データを取り込んでください。

### API サーバーの起動

```powershell
.\scripts\with-node.ps1 pnpm --filter @jp-address/server dev
```

`http://127.0.0.1:8787` で API が使えます。動作確認:

```powershell
curl http://127.0.0.1:8787/v1/health
```

### WebUI の起動

別のターミナルで実行します。

```powershell
.\scripts\with-node.ps1 pnpm --filter @jp-address/web dev
```

表示された URL をブラウザで開きます。API の場所を変えるときは `VITE_API_URL` を設定します。

### 全国データの取り込み

全国データの作成には [ABR の取り込み手順](tasks/national-validation.md) を参照してください。別途作成済みの JSON データを使う場合は JP_ADDRESS_UPSTREAM を設定し、pnpm run generate:upstream を実行します。

## 3. 使い方

### CLI

CLI は `@jp-address/cli`（コマンド名 `jp-address`）です。先に `pnpm run build` でビルドし、`node packages/cli/bin/jp-address.mjs <コマンド>` で実行します（`pnpm --filter @jp-address/cli dev <コマンド>` も、ビルド済みの `dist` を実行します）。下の例の `jp-address` は、インストールまたは `pnpm link` 済みの場合のコマンド名です。

| コマンド | 説明 |
|----------|------|
| `serve [--host H] [--port P]` | API サーバーを起動します |
| `search --query "<住所>" [--limit N]` | 検索結果を JSON で表示します |
| `reverse --latitude 35.918918 --longitude 139.482637 --radius-m 1000 --limit 5` | 近い登録点を距離順に返します |
| `batch --input <csv> [--encoding E] [--mapping JSON] [--output-mode M]` | CSV を一括処理し、結果ファイルのパスを表示します |
| `data status` | 現行世代の情報を表示します |
| `data refresh [--source PATH\|fixture]` | データから新しい世代を作り、検証後に切り替えます。`--source` 省略時は現行世代の取り込み元を再構築します |
| `data rollback [--generation-id ID]` | 現行から前世代へ戻します。ID を省略すると `current.json` の `previous_generation_id` を使います |

共通オプション: `--data-root`（データの置き場）、`--fixture`（fixture のパス）。

```powershell
jp-address search --query "東京都新宿区西新宿2丁目8-1"
jp-address data status
```

### WebUI

- 住所・緯度経度を検索すると、候補と地理院地図のピンを確認できます。追加データを読み込むと駅・路線・交差点・バス停・港・施設も検索できます。
- CSV・Excel（.xlsx）の一括処理では行を選んで候補を地図で確認できます。初期選択は最高スコアの候補です。確定しないまま保存すると警告が表示されます。
- データ: 世代情報の確認と、データ更新ができます。LAN 公開の API に接続する場合は、画面の「LAN トークン」欄に読み取りまたは管理トークンを入力します（データ更新には管理トークン）。

### 住所の表記と逆引き

先頭の郵便番号（例 `〒163-8001`）を分離し、番地に続く建物名や階・部屋表記を除いて照合します。郵便番号だけの検索、住所との整合性検査、建物の位置特定は行いません。廣・縣・區などの異体字と辞書にある読みを扱えます。

検索欄に `35.918918, 139.482637` のように緯度、経度の順に入力し、半径を指定して「逆引き」を押します。APIでは `POST /v1/reverse` に `{"latitude":35.918918,"longitude":139.482637,"radius_m":1000,"limit":5}` を送ります。半径は0より大きく50,000 m以下、件数は1〜100で、既定値はそれぞれ1,000 mと5件です。同距離なら指定件数を超えて返す場合があります。距離は球面距離です。行政界内にあるかどうかは判定しません。

### 商店会名・施設名から町字を検索する

「連雀町繁栄会」「川越市連雀町公民館」のように、町字名に組織や施設の種類が続く名称を入力できます。付属データで「連雀町繁栄会」を検索すると、埼玉県川越市連雀町の[町域の図形中心点](NOTICE.md#2-fixture-データ)が表示されます。施設の所在地や看板の位置は特定できません。

- 末尾の「繁栄会」「商店街振興組合」「商店街」「商店会」「商工会」「自治会」「町内会」「公民館」「集会所」「自治会館」「町内会館」を除いて、登録された町字を照合します。名称から抽出した結果には API で `inferred_from: "place_name"` が付きます。
- 収録範囲内で同名の町字が複数ある場合は、市区町村を付けてください。「三の丸商店街」だけでは正規化は `null`、CSV は曖昧になります。候補が一つでも、別地域に同じ名称がある可能性があります。
- CSV は元の名称と `jp_point_level`（標準・詳細出力）を確認してください。`oaza_cho` は町字の代表点です。
- 以前の付属データを使用中の場合は、取り込み元がこのリポジトリの `fixtures/addresses.json` であることを確認し、`jp-address data refresh` で更新してください。既存の全国データは自動で変更されません。

## 4. API リファレンス

ベース URL は `http://127.0.0.1:8787` です。リクエスト・レスポンスは JSON です（特記以外）。型の正本は `packages/contracts/schemas/api.schema.json`（検索結果単体は `search-result.schema.json`）、`openapi/openapi.yaml` はその JSON Schema を参照します。

| メソッド・パス | 説明 |
|----------------|------|
| `POST /v1/reverse` | 緯度・経度から近い登録点と距離を返します |
| `POST /v1/search` | 住所を検索し、候補を返します |
| `POST /v1/normalize` | 住所・施設・駅・路線の候補と単一結果を返します |
| `POST /v1/batches` | CSV 一括処理を開始します（JSON または multipart） |
| `GET /v1/batches/{id}` | バッチの進捗を取得します |
| `GET /v1/batches/{id}/result` | 結果 CSV（UTF-8）を取得します |
| `GET /v1/dataset` | 現行世代の情報を取得します |
| `POST /v1/dataset/refresh` | データ更新を開始します（明示操作。LAN 公開時は管理トークン） |
| `GET /v1/dataset/refresh/{id}` | 更新のフェーズ・進捗を取得します |
| `GET /v1/health` | 稼働状況を返します |

### 検索

```powershell
curl -X POST http://127.0.0.1:8787/v1/search `
  -H "Content-Type: application/json" `
  -d '{ "query": "広島県 高原町", "limit": 20 }'
```

`/v1/normalize` は query を受け取り、result（単一結果または null）、results（候補）、candidate_count、route、generation_id を返します。通常は上位20件です。路線名では全駅を返します。kind に place を指定すると施設に限定し、railway では駅または路線の形状を取得します。

結果には、住所の構成要素（`components`）、`match_level`、`point_level`、`match_kind`（`administrative` / `residence` / `parcel`）、`match_score`、`score_gap`、`confidence`（`high` / `medium` / `low`）、一致根拠（`matched_terms`）、データ世代 ID（`generation_id`）が含まれます。

- `match_level`: 住所のどこまで一致したか（`prefecture` < `municipality` < `oaza_cho` < `chome` < `koaza` < `block` < `residence` / `parcel`、不一致は `unmatched`）。
- `point_level`: 返した座標がどの段階のものか。該当する代表点がない場合は `unmatched` となり、座標は返しません。
- 入力した番・号を代表点の住所に表示する場合も、`match_level` と一致根拠には登録データで確認できた範囲だけを使います。丁目が食い違う場合は、その丁目の座標を使いません。
- 明示した都道府県・市区町村と矛盾する候補を除外します。同じ根拠で複数の地点が残る場合、検索で候補を確認できますが、正規化では座標を確定しません。

### ステータスコード

| コード | 意味 |
|--------|------|
| 200 | 成功。不一致は空配列で返します |
| 202 | バッチ・更新を受け付けました |
| 401 | 認証エラー（LAN 公開時にトークンが無い／誤り） |
| 404 | バッチ（`/v1/batches/{id}`）・更新ジョブが見つかりません |
| 409 | データ更新が既に実行中です（API） |
| 422 | 不正な入力。結果 CSV（`/v1/batches/{id}/result`）が未生成、または ID が不正な場合もこのコードです |
| 503 | データ世代が読めない（世代の欠落、SQLite の不整合、normalizer バージョン不一致） |

## 5. CSV 一括処理（バッチ）

### 手順

```powershell
# multipart でアップロード
curl -X POST http://127.0.0.1:8787/v1/batches `
  -F "file=@addresses.csv" -F "encoding=auto" -F "output_mode=standard"

# 進捗の確認（<id> は上のレスポンスの id）
curl http://127.0.0.1:8787/v1/batches/<id>

# 完了後に結果を取得
curl -o result.csv http://127.0.0.1:8787/v1/batches/<id>/result
```

JSON で送る場合は `{ "csv": "<CSV本文>", "encoding": "utf-8", "column_mapping": {...}, "output_mode": "standard", "delimiter": "," }` を `POST /v1/batches` に渡します。ファイルの上限は 100 MB です。

### 入力

- 文字コードは `utf-8`、`utf-8-bom`、`cp932`（Shift_JIS）に対応します。省略または `auto` で判定します。
- 区切り文字の既定は `,` です（`delimiter` で変更）。
- 住所の列は、既定では `address`、`address line`、`full_address` などの住所らしいヘッダーだけを使います。該当が無い場合は先頭列を使います。**全列を連結することはしません**（ID や備考が混ざって結果が変わるのを避けるため）。
- 列を明示するには `column_mapping` を使います。1 列に住所全体がある場合は `{"address": "住所"}`、列が分かれている場合は `{"prefecture": "都道府県", "city": "市区町村", "oaza_cho": "町字"}` のように、構成要素ごとに CSV のヘッダー名を指定します。指定できる要素は `prefecture`、`county`、`city`、`ward`、`oaza_cho`、`chome`、`koaza`、`block`、`house_number`、`parcel_number` です。存在しないヘッダー名を指定するとエラーになります。

### 出力

住所列と列指定がなく、緯度（緯度、latitude、lat）と経度（経度、longitude、lon、lng）が各1列あるときは半径1 kmの逆引きになります。最寄りの登録住所 `jp_nearest_address`、その座標、地点の精度、距離 `jp_distance_m`、世代ID、判定を返します。同距離の最寄り候補が複数なら曖昧、圏外は不一致、範囲外の数値や空欄はエラーです。

全モードの末尾に `jp_status` が付きます。住所検索では、確信度がhighで座標がある行だけが成功（success）です。要確認の候補や代表点のない行は曖昧（ambiguous）、候補なしは不一致（unmatched）、処理例外はエラー（error）です。4区分は重複しません。成功以外の緯度・経度は空欄です。曖昧行の住所は確認用の候補です。

住所検索では入力の全列に、`jp_` で始まる列を追加します。`output_mode` で追加列を選びます。

| モード | 追加される列 |
|--------|--------------|
| `simple` | `jp_normalized_address`、`jp_latitude`、`jp_longitude`、`jp_match_level`、`jp_confidence` |
| `standard`（既定） | 上に加えて、構成要素（`jp_prefecture` … `jp_parcel_number`）、`jp_point_level`、`jp_match_kind`、`jp_match_score`、`jp_score_gap` |
| `full` | 上に加えて、`jp_match_type`、`jp_second_score`、`jp_candidate_count`、`jp_score_version`、`jp_matched_terms`、`jp_generation_id`、`jp_dataset_version`、`jp_machiaza_id` |

- 処理中のバッチは、開始時点の世代に固定されます。途中でデータ更新があっても結果は混ざりません。
- ジョブの状態は `queued` / `running` / `completed` / `failed` です。件数（`total_rows`、`succeeded_rows`、`ambiguous_rows`、`unmatched_rows`、`error_rows`）で内訳を確認できます。
- 中断したバッチは、サーバーの起動時に再開します。
- バッチの結果は、完了または失敗から 24 時間で自動的に削除されます。必要な結果は早めに取得してください。
- 結果の座標は、`jp_point_level` を確認してから使ってください。町字や市区町村の代表点の場合があります。

## 6. データ世代の管理

世代は `data/generations/<generation-id>/` に自己完結して保存されます。

- 含まれるもの: `addresses.json`、`rsdt.json`、`parcel.json`、`stats.json`、`index.sqlite`、`manifest.json`。各ファイルのサイズと SHA-256、元データの更新日、upstream commit、normalizer バージョンが記録されます。
- upstream の `*-住居表示.txt` / `*-地番.txt` を使った世代では、検証済みの原ファイルを `sources/` 以下へコピーし、`source_files` に種類・元パス・ハッシュを記録します。
- 検証済みの世代だけが `data/current.json` にアトミックに切り替わります。
- 処理中のバッチは、開始時の世代を固定します。

操作:

```powershell
jp-address data status                       # 現行世代の確認
jp-address data refresh --source <PATH>      # 新しい世代を作って切り替え（--source 省略時は現行世代の取り込み元。サンプルに戻すときは --source fixture）
jp-address data rollback                     # 前世代へ戻す
jp-address data rollback --generation-id <ID>
```

新しく生成する世代は SQLite の全文検索で候補を絞ってから照合します。旧形式の世代も読み込めますが、検索時に全行を順次照合します。高速化を適用するには、取り込み元を確認して `jp-address data refresh` を実行してください。

古い世代は自動では削除されません。容量が必要なときは、現行・前世代と未完了のバッチが使用する世代を残して手動で整理してください。

## 7. 設定（環境変数）

| 変数 | 既定値 | 説明 |
|------|--------|------|
| `JP_ADDRESS_HOST` | `127.0.0.1` | API の待受アドレス。LAN アドレスにする場合は下の 3 つが必須です |
| `JP_ADDRESS_PORT` | `8787` | API のポート |
| `JP_ADDRESS_READ_TOKEN` | なし | 読み取り用トークン（LAN 公開時に必須） |
| `JP_ADDRESS_ADMIN_TOKEN` | なし | データ更新用の管理トークン（LAN 公開時に必須） |
| `JP_ADDRESS_CORS_ORIGINS` | なし | 許可する Origin のカンマ区切り（LAN 公開時に必須） |
| `JP_ADDRESS_DATA_ROOT` | `data/` | 世代・バッチの保存先 |
| `JP_ADDRESS_FIXTURE` | `fixtures/addresses.json` | fixture のパス |
| `JP_ADDRESS_REFRESH_SOURCE` | 現行世代の取り込み元 | データ更新のソース。未指定なら API・CLI とも現行世代の取り込み元を再構築します。同梱サンプルに戻すときだけ `--source fixture` を明示します |
| `JP_ADDRESS_UPSTREAM` | 未設定 | `generate:upstream` の取り込み元 |
| `JP_ADDRESS_UPSTREAM_COMMIT` | なし | 世代に記録する upstream の commit |
| `VITE_API_URL` | 同一オリジン | WebUI から見た API の URL |

## 8. クライアント（Python / R）

どちらも、同じ HTTP 契約の薄いラッパーです。設定したローカルの API だけを呼び、公開のジオコーディングサービスは呼びません。

### Python（`clients/python`）

```powershell
pip install clients/python
pip install "clients/python[pandas]"
```

```python
from jp_address import JPAddressClient

with JPAddressClient() as client:
    result = client.normalize("広島県 高原町")["result"]
    print(result["components"]["city"])

# LAN 公開時は、最小権限の読み取りトークンと、別の管理トークンを渡します。
client = JPAddressClient(token="read-token", admin_token="admin-token")
```

### R（`clients/r`）

```powershell
R CMD INSTALL clients/r
```

```r
install.packages(c("httr2", "jsonlite"))
library(jpaddress)

client <- jpaddress_client()
jpaddress_normalize(client, "広島県 高原町")$result
status <- jpaddress_batch_status(client, "<batch-id>")

client <- jpaddress_client(token = "read-token", admin_token = "admin-token")
```

`tibble` は任意です（通常の data.frame でも使えます）。

### npm パッケージ

`@jp-address/contracts`、`@jp-address/core`、`@jp-address/indexer`、`@jp-address/server`、`@jp-address/cli` があります。公開用の tarball は、リポジトリルートで `pnpm run pack:public` を実行して作ります。出力先は `artifacts/npm` で、公開前のローカルインストール確認にも使えます。workspace 依存（`workspace:*`）を公開バージョンへ解決するため、**開発中のまま `npm pack` しないでください**。

## 9. 開発者向け

### 構成

| ディレクトリ | 内容 |
|--------------|------|
| `packages/contracts` | API 型と JSON Schema |
| `packages/core` | 正規化・検索・スコア計算 |
| `packages/indexer` | データ取り込み、SQLite インデックス、世代管理 |
| `packages/server` | Fastify API、CSV バッチ |
| `packages/cli` | CLI |
| `packages/web` | React / Vite の WebUI |
| `clients/python`、`clients/r` | クライアント |
| `openapi/` | OpenAPI 定義 |
| `fixtures/` | 動作確認用の小規模データ |
| `scripts/` | Node.js 固定・upstream 生成・公開用パックの補助スクリプト |

### コマンド

```powershell
.\scripts\with-node.ps1 pnpm run typecheck   # 全パッケージのビルドと型検査
.\scripts\with-node.ps1 pnpm run test        # 全パッケージのテスト
.\scripts\with-node.ps1 pnpm run build
.\scripts\with-node.ps1 pnpm run check       # typecheck + test + build
```

## 10. セキュリティ

- 既定は `127.0.0.1` 待受です。
- `JP_ADDRESS_HOST` を LAN アドレスにする場合は、`JP_ADDRESS_READ_TOKEN`、`JP_ADDRESS_ADMIN_TOKEN`、`JP_ADDRESS_CORS_ORIGINS` を必ず設定してください。未設定だと起動しません。
- トークンは `Authorization: Bearer <token>` または `x-jp-address-token` ヘッダーで渡します。データ更新（`POST /v1/dataset/refresh`）には管理トークンが必要です。
- ログには、住所本文、検索語、CSV のファイル名を記録しません。

## 11. トラブルシューティング

| 症状 | 確認すること |
|------|--------------|
| 起動時に `LAN binding requires read/admin tokens and CORS allowlist` | LAN アドレスで待受する場合は、読み取り・管理トークンと CORS 許可リストが必須です（[設定](#7-設定環境変数)） |
| 503 が返る | `jp-address data status` で現行世代を確認します。世代が壊れている場合は `data rollback` で前世代へ戻します。normalizer のバージョン違いの場合は、データ更新で世代を作り直します |
| 検索しても結果が空／粗い | 現行世代が fixture のままではありませんか。全国データを取り込んでください |
| バッチで文字化けする | `encoding` に `cp932` を指定します（Excel 保存の CSV に多い） |
| バッチで `references a missing CSV header` | `column_mapping` のヘッダー名が CSV と一致していません |
| `data refresh` が 409（API）／ "a dataset refresh is already running"（CLI） | 別の更新が実行中です。完了を待ってください。更新プロセスが異常終了して残ったロックは、次回の更新時に自動で回収されます |
| `data refresh` が "refresh source is not specified" で止まる | 現行世代が無い状態です。`--source <PATH>`（サンプルなら `--source fixture`）を指定してください |
| `run-upstream.ps1` が `upstream has unexpected changes` で止まる | upstream の作業ツリーに未コミットの変更があります。確認してから対処してください |
| pnpm が見つからない／Corepack で失敗する | `.\scripts\bootstrap-pnpm.ps1` を実行します |

## 12. ライセンスと出典

- このリポジトリのソースコードは MIT ライセンスです（[LICENSE](LICENSE)）。
- 住所データ本体は、このリポジトリに含まれません。

## 状態

[統合検索の試験](tasks/issues/004.md) ・ [出典](NOTICE.md)
