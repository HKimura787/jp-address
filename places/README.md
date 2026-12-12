# 鉄道・交通・施設の検索用データ

[データの作成と読み込み](../tasks/national-validation.md)

|出典|対象と加工|
|---|---|
|国土交通省 [国土数値情報 鉄道](https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2025.html) 2025年版|駅区間の測地線に沿った中点。グループIDと駅名が同じなら該当する最初の区間を代表点に使用。路線は事業者と路線名別に収録区間を保持。|
|国土交通省 [国土数値情報 バス停留所](https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-P11-v3_0.html) 2022年版|全国47都道府県の停留所点。JGD2011の緯度・経度を読み、鉄道と同様に WGS84 に変換。|
|[鯖江市つつじバス](https://www.city.sabae.fukui.jp/users/tutujibus/web-api/012.html) [CC BY](https://www.city.sabae.fukui.jp/users/tutujibus/web-api/web-api.html)|路線別KMLの乗り場。名称と座標の組が等しいものをまとめる。|
|[© OpenStreetMap contributors](https://www.openstreetmap.org/copyright)（[ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/)） [Geofabrik 日本](https://download.geofabrik.de/asia/japan.html)|名称付きノードとウェイのうち、交差点、港湾施設、バス停、電停、公共施設・観光地等をタグで抽出。線は経緯度上の中間、閉じたウェイは面の内部点。リレーションのみの施設、未記名施設等は対象外。|
|[Wikidata](https://www.wikidata.org/wiki/Wikidata:Licensing)（CC0）|日本の港湾・泊地と塔のうち名称が「港」「タワー」で終わるもの。座標の出典は各候補のQ番号で確認可能。「港」で終わる港名は1件でも自動確定しない。|
