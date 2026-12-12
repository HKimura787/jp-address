import React, { useState } from "react";

const managed = import.meta.env.VITE_MANAGED === "true";
const api = import.meta.env.VITE_API_URL ?? "";
const query = "埼玉県川越市連雀町1番地6";
const endpoints = [
  [
    "normalize",
    "住所・施設・駅・路線の統合検索",
    { query: managed ? "JR山手線" : query, limit: 20 },
    "query に住所・施設名・駅名・路線名を入力します（最大500文字）。空白区切りで地域も指定できます。result は単一の正規化結果または null です。自動採用は confidence が high で緯度経度がある場合に限ります。results は確認用の候補一覧で、通常はスコア順に limit 件（既定20、最大100）です。路線は route が true、result が null となり、limit にかかわらず収録駅をすべて返します。",
  ],
  [
    "search",
    "住所の候補",
    { query, limit: 5 },
    "query は住所や地名の文字列（必須、最大500文字）。limit は1〜100の整数、省略時20。results に候補、candidate_count に候補数を返します。候補の座標は自動確定用ではありません。",
  ],
  [
    "reverse",
    "座標から逆引き",
    { latitude: 35.47659507, longitude: 134.246724381, radius_m: 1000, limit: 5 },
    "latitude は緯度（−90〜90）、longitude は経度（−180〜180）。ともに必須の数値です。radius_m は0超〜50,000 m（既定1,000）、limit は1〜100の整数（既定5）。results を distance_m の昇順で返します。同距離では指定件数を超える場合があります。",
  ],
  [
    "dataset",
    "データの収録状況",
    null,
    "generation_id は使用中の世代、record_count は町字の検索件数です。クラウド版の coverage には種別ごとの原本行数 rows、座標あり located、座標なし missing を収録します。",
  ],
  [
    "health",
    "稼働確認",
    null,
    "status と sqlite でサービスと索引の状態を確認します。データを利用できない場合は HTTP 503 を返します。",
  ],
] as const;

export function Copy({ value, label = "コピー" }: { value: string; label?: string }) {
  const [message, setMessage] = useState("");
  return (
    <button
      type="button"
      className="quiet"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setMessage("コピー済み");
        } catch {
          setMessage("手動でコピーしてください");
        }
        setTimeout(() => setMessage(""), 2000);
      }}
    >
      {message || label}
    </button>
  );
}

function Example({ entry, headers }: { entry: (typeof endpoints)[number]; headers?: HeadersInit }) {
  const [name, label, body, description] = entry;
  const path = "/v1/" + name;
  const method = body ? "POST" : "GET";
  const options = body
    ? { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : {};
  const [output, setOutput] = useState("");
  const [busy, setBusy] = useState(false);
  const snippet =
    "fetch(" +
    JSON.stringify(api + path) +
    (body
      ? ', {\n  method: "POST",\n  headers: {"Content-Type": "application/json"},\n  body: JSON.stringify(' +
        JSON.stringify(body, null, 2) +
        ")\n}"
      : "") +
    ")\n.then(r => r.json()).then(console.log)";
  async function run() {
    setBusy(true);
    try {
      const r = await fetch(api + path, { ...options, headers: { ...options.headers, ...headers } });
      if (!r.headers.get("content-type")?.includes("application/json"))
        throw Error("ログイン状態を確認してください。");
      setOutput("HTTP " + r.status + "\n" + JSON.stringify(await r.json(), null, 2));
    } catch (e) {
      setOutput(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="endpoint" open={name === "normalize"}>
      <summary>
        <span className="method">{method}</span> <code>{path}</code>　{label}
      </summary>
      <p>{description}</p>
      {managed && name === "normalize" && (
        <>
          <p>
            「東京タワー」「東京都
            日本橋駅」「原爆ドーム前電停」「大さん橋」も同じURLで検索できます。駅・施設の address
            は名称、normalized_address は町字、components は住所の内訳です。候補なしの場合は results
            が空配列です。
          </p>
          <p>
            通常は種類の指定は不要です。施設だけに絞る場合は kind に place、鉄道の登録路線形状を取得する場合は
            railway を指定します。この場合は駅一覧への展開を行いません。GeoJSONの座標順は経度、緯度です。
          </p>
        </>
      )}
      <pre>{snippet}</pre>
      <div className="row">
        <button disabled={busy} onClick={run}>
          {busy ? "通信中…" : "例を実行"}
        </button>
        <Copy value={snippet} label="コードをコピー" />
      </div>
      {output && <pre role="status">{output}</pre>}
    </details>
  );
}

export function Help({ headers }: { headers?: HeadersInit }) {
  return (
    <div className="help">
      <h1>ヘルプ</h1>
      <section className="panel">
        <h2>使い方</h2>
        <details>
          <summary>検索結果と地図の見方</summary>
          <p>
            番号を選ぶと一覧と地図が連動します。背景は
            <a href="https://maps.gsi.go.jp/development/ichiran.html#std">地理院タイル</a>
            です。地図の表示範囲に応じたタイル番号を国土地理院に送ります。駅や施設の住所は代表点が含まれる国勢調査の町字で、正式な所在地とは異なる場合があります。
          </p>
          <p>
            スコアは入力との一致度、確信度は自動採用の目安です。町字と同名の施設や駅はスコアを0.85倍に、鉄道データにもある電停の施設候補は0.95倍にします。逆引きのスコアは1から距離を検索半径で割った値を引き、距離0のときだけ確信度を高とします。
          </p>
          <p>
            <a href="#search">検索</a>
            で市区町村から住所を入力します。地番には「番地」、住居番号には「番・号」を使うと区別できます。候補が複数あるときは都道府県や市区町村を追加します。
          </p>
          {managed && (
            <p>
              字名だけでも検索できます。同名の場合は市区町村を加えてください。総務省統計局「令和2年国勢調査
              町丁・字等境界」を加工し、区域の中に置いた参考点を表示します。参考点は建物の位置を示しません。
            </p>
          )}
          <p>
            「35.47659507,
            134.246724381」のように緯度、経度の順で入力すると逆引きに変わります。近い登録点の順に表示します。行政界や筆界の内外は判定できません。
          </p>
        </details>
        {managed && (
          <details>
            <summary>駅や路線から座標を調べる</summary>
            <p>
              <a href="#search">検索</a>
              で「山手線」はJR東日本の30駅と神戸市営の8駅、「JR山手線」は30駅を表示します。「東京都
              日本橋駅」のように地域でも絞れます。路線ごとの駅数は登録データに基づき、JR山手線は
              <a href="https://www.jreast.co.jp/equipment/equipment_1/wheelchair/pdf/yamanote.pdf">
                JR東日本の駅番号表
              </a>
              で補完しています。
            </p>
            <p>
              国土交通省の国土数値情報（鉄道データ）2025年版の駅区間を使い、同じ駅グループと名称で最初に該当した区間の中点を示します。改札・入口の位置とは異なります。路線は事業者別の登録形状で、通称・運行系統や全停車駅が一致しない場合があります。
            </p>
            <p>
              一括処理では候補から駅を選びます。Python は client.normalize("新宿駅")、R は
              jpaddress_normalize(client, "新宿駅") です。
            </p>
          </details>
        )}
        {managed && (
          <details>
            <summary>交差点・バス停・港湾施設・ランドマークを探す</summary>
            <p>
              <a href="#search">検索</a>
              で正式名称を入力します。「交差点」「バス停」で種類を指定できます。路面電車は「電停」「停留場」を付けて検索できます。
            </p>
            <p>
              国土交通省の国土数値情報（バス停留所）2022年版、鯖江市つつじバス（CC BY）、
              <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors（ODbL）</a>{" "}
              の日本データ（Geofabrik）、Wikidata（CC0）の港と塔を加工しています。線は中間点、面は内部の代表点です。同名・上下線・出典違いは別候補です。未収録の施設もあります。
            </p>
            <p>
              Python は client.normalize("東京タワー")、R は jpaddress_normalize(client, "東京タワー") です。
            </p>
          </details>
        )}
        <details>
          <summary>CSV・Excelの一括処理</summary>
          <p>
            <a href="#csv">一括処理</a>
            で見出し付きのCSVまたはExcel（.xlsx）を選びます。Excelはシートを選択し、保存済みの値をCSVに変換して処理します。数式や書式は引き継ぎません。「検索キーワード」「キーワード」「住所」などの列を自動判定し、半角・全角スペースで語を区切ります。緯度と経度の2列は半径1kmの逆引きに対応します。
          </p>
          <p>
            行を選ぶと下の地図に候補が表示されます。初期選択はスコアが最高の候補です。同点の場合は先頭が選択されます。選択内容を確定し、CSVまたはExcelで保存します。未確定のまま保存する場合は警告の内容を確認してください。
          </p>
          <p>
            成功は座標を確定できた行、曖昧は確認が必要な行、不一致は一致なし、エラーは入力や処理に問題があった行です。
            {managed &&
              "上限は5 MB・1,000行です。結果は作成者だけが取得でき、最長15分で失効します。処理後すぐに保存してください。"}
          </p>
        </details>
      </section>
      <section className="panel">
        <h2>API仕様と実行例</h2>
        <p>
          {managed
            ? "Google Workspace でログインしたこのサイトのブラウザから利用します。認証は IAP のセッションを使います。Python・R は下の専用クライアントから別のAPI用URLに接続します。"
            : "ローカルAPIを使用します。LAN接続では読み取り用の Bearer トークンを付けてください。"}
        </p>
        <details>
          <summary>Python・R・Cloud Run から使う</summary>
          <p>Python は python -m pip install ./clients/python、R は R CMD INSTALL clients/r で導入します。</p>
          <pre>{`from jp_address import JPAddressClient

with JPAddressClient() as client:
    print(client.normalize("東京都新宿区西新宿")["results"])`}</pre>
          <pre>{`library(jpaddress)
client <- jpaddress_client()
jpaddress_normalize(client, "東京都新宿区西新宿")$results`}</pre>
          <p>Cloud Run では環境変数 JP_ADDRESS_API_URL に自分で用意した API の HTTPS URL を設定します。Google Cloud CLI の利用者認証は JPAddressClient.cloud("user") または jpaddress_cloud("user") を使います。</p>
          <p>システム間連携では、呼び出し元のサービスアカウントに対象 API の呼び出し権限を付与し、API 側でそのアカウントを許可します。クライアントは実行環境から ID トークンを取得します。</p>
          <pre>{`with JPAddressClient.cloud("service") as client:
    stations = client.normalize("JR山手線")["results"]`}</pre>
          <pre>{`jpaddress_normalize(jpaddress_cloud("service"), "JR山手線")$results`}</pre>
        </details>
        <p>
          ブラウザ用URL　<code>{api || window.location.origin}</code>
        </p>
        <p>
          POST は JSON（Content-Type は application/json）、応答は結果CSVを除き JSON です。JavaScript
          の例はこのページで実行できます。
        </p>
        {endpoints.map((entry) => (
          <Example key={entry[0]} entry={entry} headers={headers} />
        ))}
        <details>
          <summary>住所と座標の応答項目</summary>
          <p>
            address は住所、components は住所の各部分、latitude と longitude
            は緯度・経度です。座標がない場合は値が省略されます。match_level は一致した範囲、point_level
            は座標の粒度です。oaza_cho は町字、chome は丁目、koaza は小字、block は街区、residence
            は住居、parcel は地番を示します。
            {managed &&
              " census.kind の verified は区域内を確認した住所代表点、reference は国勢調査の参考点、unverified は区域内を確認できない住所代表点です。後二者は自動確定しません。一括処理の確認画面で選択した場合は座標が出力されます。"}
          </p>
        </details>
        <details>
          <summary>
            <span className="method">POST</span> <code>/v1/batches</code>　CSV処理
          </summary>
          <p>
            csv に見出し付きの文字列を指定します。multipart/form-data の場合は file
            にファイルを指定します。任意の output_mode は simple、standard（既定）、full。column_mapping
            で列名を指定できます。delimiter は区切り文字（既定はカンマ）。ファイルの encoding は
            utf-8、utf-8-bom、cp932 に対応し、省略時は自動判定です。
          </p>
          <pre>
            {JSON.stringify(
              { csv: "住所\n" + query + "\n", output_mode: "standard", column_mapping: { address: "住所" } },
              null,
              2,
            )}
          </pre>
          <p>
            {managed ? "5 MB・1,000行まで。完了を待って HTTP 200 を返します。" : "HTTP 202 を返します。"}
            応答の id を下の {"{id}"} に入れます。
          </p>
          <p>
            <code>GET /v1/batches/{"{id}"}</code>　status と processed_rows を確認します。failed
            は処理失敗です。
          </p>
          <p>
            <code>GET /v1/batches/{"{id}"}/result</code>　completed のときに UTF-8
            のCSVを取得します。jp_status は success、ambiguous、unmatched、error のいずれかです。
            {managed && "保存期間は最長15分で、再起動により早く失効することがあります。"}
          </p>
        </details>
        <details>
          <summary>エラーへの対処</summary>
          <p>
            422 は入力値やCSVの列・上限、400 は送信形式、413 は容量を確認してください。401・403
            はログインとアクセス権を確認します。404 で結果が失効していたらCSVを再実行します。503
            は時間をおいて再試行してください。
          </p>
        </details>
      </section>
    </div>
  );
}
