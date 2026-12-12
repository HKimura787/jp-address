# NOTICE（第三者のデータ・ソフトウェアの表記）

jp-address 本体のソースコードは MIT ライセンス（`LICENSE`）です。ただし、実行時に取り込む住所データと、一部の依存ソフトウェアには別の条件があります。再配布・公開の際は、このファイルを同梱してください。

## 1. 全国データ
全国データは同梱しません。デジタル庁のアドレス・ベース・レジストリ、国土交通省の国土数値情報、総務省統計局の国勢調査町丁・字等別境界データを加工する場合は、各配布元の利用条件を確認してください。[交通・施設のデータ出典](places/README.md)

## 2. fixture データ

`fixtures/addresses.json` は、動作確認用に作成した小規模データです（都道府県庁所在地付近の市区町村・町字などを、小数点以下数桁の概数座標で記したもの）。upstream のデータを複製したものではありません。精度は保証せず、実用の検索には使えません。詳細は [動作確認データの説明](fixtures/README.md)を参照してください。

埼玉県川越市連雀町の座標は[『国勢調査町丁・字等別境界データセット』（CODH作成）](https://geoshape.ex.nii.ac.jp/ka/resource/11/112010380.html)の図形中心点です。「令和2年国勢調査町丁・字等別境界データ」（e-Stat）を加工。 [doi:10.20676/00000450](https://doi.org/10.20676/00000450) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。町字名と中心点を抽出し、住所レコード形式に変換しました。

## 3. 地図
[地理院タイル（標準地図）](https://maps.gsi.go.jp/development/ichiran.html#std)を表示します。表示範囲のタイルは国土地理院から取得します。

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
