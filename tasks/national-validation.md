# 全国データの作成と検証

[使い方](../README.md) ・ [試験項目](todo.md) ・ [データの出典](../NOTICE.md)

## 住所

付属の49件は動作確認用です。全国の町字・街区・住居・地番と読みは、デジタル庁のアドレス・ベース・レジストリを [取得](../abr/fetch.py) して [変換](../abr/build.py) します。配布されていない座標は欠測のまま扱います。地番と住居表示の収録範囲は自治体によって異なります。

Cloud Run Jobs を使う場合は、自分のプロジェクトにストレージを用意し、各ジョブの BUCKET にバケット名を指定します。Python は [abr のイメージ](../abr/Dockerfile) を abr ディレクトリから、Node.js は [アプリのイメージ](../Dockerfile) をルートからビルドします。

|ジョブ名|起動コマンド|タスク数|
|---|---|---|
|jp-address-fetch|python fetch.py|1以上|
|jp-address-build|python build.py|144|
|jp-address-publish|node deploy/publish.mjs|1|
|更新用ジョブ|python refresh.py|1|

更新用ジョブには GOOGLE_CLOUD_PROJECT と REGION を指定し、上の3ジョブの実行・実行状態の取得・パラメータ指定を許可します。各ジョブには必要なオブジェクトの読み書き権限を付与します。更新用ジョブを一度実行し、入力ファイル、全47都道府県、座標件数の検査が通ったことを確認してから、Cloud Scheduler で定期起動します。[更新処理](../abr/refresh.py) は検査済みの世代を current.json で切り替えます。更新開始時の世代から変わっていた場合は上書きしません。

Web と API は別々に用意します。共通設定は BUCKET と WORKSPACE_DOMAIN です。Web には IAP_AUDIENCE を設定して IAP を有効にします。API は IAM 認証を有効にし、API_SERVICE_NAME にサービス名、API_AUDIENCE に API の HTTPS URL、API_CALLER と API_CALLER_ID に許可するサービスアカウントのメールアドレスと数値IDを設定します。利用者は環境変数 JP_ADDRESS_API_URL に同じ API の HTTPS URL を指定します。詳しい呼び出し方は画面の「ヘルプ・API」で確認できます。

## 鉄道・施設の追加

[交通・施設の出典](../places/README.md)から必要なデータを取得します。加工済みデータは同梱していません。次の例はプロジェクトのルートで実行します。

1. Python に pyproj を導入して `python abr/railway.py N02-25_GML.zip rail.json.gz` を実行します。
2. バス停は P11 の全国版を p11.zip、鯖江市の KML を kml/ に置き、`python places/bus.py .` で変換します。Wikidata は requests を導入し `python places/supplement.py .` で取得します。OpenStreetMap は [抽出スクリプト](../places/osm.py) に BUCKET、OSM_SOURCE（Geofabrik の配布 URL）、OSM_MD5（配布元の検証値）を設定し、生成物を osm.ndjson.gz として取得します。
3. 町字の参考点を使う場合は令和2年国勢調査の町丁・字等境界の都道府県別 ZIP を rural/raw/01.zip から 47.zip として置き、住所変換で生成した towns.json.gz を rural/ に保存します。`uv run abr/census.py rural/raw rural` と `uv run abr/point_areas.py .` で参考点と施設の町字を生成します。後者は上記の鉄道・施設の全ファイルが必要です。

鉄道だけをローカルで試す場合は次のように起動し、別の端末で `pnpm dev:web` を実行します。

```sh
pnpm install --frozen-lockfile
pnpm build
node scripts/layers.mjs rail=rail.json.gz > layers.json
LOCAL_OBJECTS=. LAYER_MANIFEST=layers.json node deploy/local.mjs
```

追加のファイルは同じコマンドの rail 引数の後に `places=bus.ndjson.gz places=wd.ndjson.gz places=osm.ndjson.gz census=rural/census.ndjson.gz area=areas.ndjson.gz` と指定できます。Cloud Run では layers.json と参照されるファイルを同じ相対パスでバケットに配置し、LAYER_MANIFEST を指定します。変更後は再起動します。

## 独立した照合用の入力

手持ちの14列の住所CSVを作業ディレクトリの raw/latest.csv、郵便番号の15列CSVを post.csv として UTF-8 で用意します。ヘッダーは [取り込み処理](../scripts/prepare-national.mjs) に合わせます。ビルド後、次のコマンドで検証用の世代を作り、都道府県別に抽出した住所の正規化結果や登録点の逆引きを results.json に記録します。この照合だけで測量精度は評価できません。

```sh
node scripts/prepare-national.mjs ./validation
node scripts/check-national.mjs ./validation
```
