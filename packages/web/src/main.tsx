/// <reference types="vite/client" />
import { BatchReview } from "./BatchReview";
import { HitMap } from "./HitMap";
import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type {
  BatchColumnMapping,
  SearchResult,
  ReverseResponse,
  ReverseResult,
  BatchJob,
  DatasetStatus,
} from "@jp-address/contracts";
import "./styles.css";
import { Help, Copy } from "./help";

const managed = import.meta.env.VITE_MANAGED === "true";
const API = import.meta.env.VITE_API_URL ?? "";

const levels: Record<string, string> = {
  prefecture: "都道府県",
  municipality: "市区町村",
  oaza_cho: "町字",
  chome: "丁目",
  koaza: "小字",
  block: "街区",
  residence: "住居",
  parcel: "地番",
  unmatched: "未確定",
};

function Position({ latitude, longitude }: { latitude?: number; longitude?: number }) {
  if (latitude == null || longitude == null) return <div className="result-meta">座標未確定</div>;
  return (
    <div className="row position">
      <span>
        緯度 {latitude}　経度 {longitude}
      </span>
      <Copy value={latitude + ", " + longitude} label="座標をコピー" />
    </div>
  );
}

function ResultCard({
  result: r,
  index,
  selected,
  pick,
  radius,
}: {
  result: SearchResult | ReverseResult;
  index: number;
  selected: boolean;
  pick: () => void;
  radius: number;
}) {
  const forward = "match_score" in r ? r : null;
  const distance = "distance_m" in r ? r.distance_m : null;
  const c = r.components ?? {};
  const score = forward?.match_score ?? Math.max(0, 1 - (distance ?? 0) / radius);
  const confidence = forward?.confidence ?? (distance === 0 ? "high" : "low");
  const label = { high: "高", medium: "中", low: "低" }[confidence];
  const feature = forward?.place || forward?.railway;
  const full = forward?.normalized_address ?? r.address;
  const town = c.oaza_cho ?? "";
  const parts = MAPPING_FIELDS.map(({ key, label }) => ({
    label:
      key === "oaza_cho" && town.startsWith("大字")
        ? "大字"
        : key === "oaza_cho" && town.startsWith("字") && !c.koaza
          ? "小字"
          : label,
    value: key === "oaza_cho" ? town : key === "koaza" ? c.koaza : c[key as keyof typeof c],
  })).filter((part) => part.value);
  return (
    <article id={"hit-" + index} className={"result-card" + (selected ? " picked" : "")}>
      <div className="result-heading">
        <button
          className="hit-title"
          type="button"
          disabled={r.latitude == null || r.longitude == null}
          onClick={pick}
          aria-pressed={selected}
        >
          <b>{index + 1}</b>
          {r.address}
        </button>
        <span className={"confidence " + confidence}>確信度 {label}</span>
      </div>
      {forward?.railway && <small>{forward.railway.lines?.join(" ・ ")}</small>}
      {feature && (
        <div className="area-name">
          {full || "住所未確認"}
          {parts.length > 0 && <small>　町字区域</small>}
        </div>
      )}
      {parts.length > 0 && (
        <dl className="part-list">
          {parts.map(({ label, value }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <Position {...r} />
      <div className="score-line">
        スコア {score.toFixed(3)}
        {distance != null && "　距離 " + Number(distance.toFixed(2)) + " m"}
        {full && <Copy value={full} label="住所をコピー" />}
      </div>
      {forward?.census && forward.census.kind !== "verified" && (
        <small>
          {forward.census.kind === "reference" ? "国勢調査の区域内の参考点" : "区域内と確認できない代表点"}
          ・自動確定なし
        </small>
      )}
      {forward?.place && (
        <small>
          {forward.place.operator}{" "}
          <a href={forward.place.url} target="_blank" rel="noreferrer">
            {forward.place.source}
          </a>
        </small>
      )}
      {forward && !feature && (
        <details>
          <summary>照合の詳細</summary>
          {levels[forward.match_level]}・座標 {levels[forward.point_level]}
          <pre>{JSON.stringify(forward.matched_terms, null, 2)}</pre>
        </details>
      )}
    </article>
  );
}

function Icon({ name }: { name: string }) {
  const paths: Record<string, string> = {
    places: "M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0 M15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
    rail: "M5 17h14V6Q19 3 12 3T5 6z M5 10h14 M8 14h.1 M16 14h.1 M8 17l-3 4 M16 17l3 4",
    pin: "M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0 M15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
    search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0 M15 15l6 6",
    csv: "M3 4h18v16H3z M3 9h18 M3 14h18 M10 9v11",
    help: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0 M9 9a3 3 0 1 1 5 2.2Q12 12 12 14 M12 17h.01",
    upload: "M12 16V3 M6 9l6-6 6 6 M3 15v5h18v-5",
  };
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}

const MAPPING_FIELDS: Array<{ key: keyof BatchColumnMapping; label: string }> = [
  { key: "prefecture", label: "都道府県" },
  { key: "county", label: "郡" },
  { key: "city", label: "市区町村" },
  { key: "ward", label: "区" },
  { key: "oaza_cho", label: "町字" },
  { key: "chome", label: "丁目" },
  { key: "koaza", label: "小字" },
  { key: "block", label: "街区" },
  { key: "house_number", label: "住居番号" },
  { key: "parcel_number", label: "地番" },
];

function parseHeader(line: string): string[] {
  const values: string[] = [];
  let value = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quoted && char === '"' && line[index + 1] === '"') {
      value += '"';
      index += 1;
    } else if (char === '"') quoted = !quoted;
    else if (char === "," && !quoted) {
      values.push(value.trim());
      value = "";
    } else value += char;
  }
  values.push(value.trim());
  return values.map((header, index) => header || `column_${index + 1}`);
}

function decodePreview(bytes: Uint8Array, requested: string): { text: string; detected: string } {
  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const utf8 = () => new TextDecoder("utf-8", { fatal: true }).decode(bom ? bytes.subarray(3) : bytes);
  if (requested === "cp932") return { text: new TextDecoder("shift_jis").decode(bytes), detected: "cp932" };
  if (requested === "utf-8-bom")
    return { text: new TextDecoder("utf-8").decode(bom ? bytes.subarray(3) : bytes), detected: "utf-8-bom" };
  if (requested === "utf-8") return { text: utf8(), detected: "utf-8" };
  if (bom) return { text: utf8(), detected: "utf-8-bom" };
  try {
    return { text: utf8(), detected: "utf-8" };
  } catch {
    return { text: new TextDecoder("shift_jis").decode(bytes), detected: "cp932" };
  }
}

function App(): React.ReactElement {
  const [page, setPage] = useState(location.hash);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const navigate = () => {
      setPage(location.hash);
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, []);
  const [selected, setSelected] = useState<number | null>(null);
  const [route, setRoute] = useState(false);
  const [sheets, setSheets] = useState<{ name: string; csv: string }[]>([]);
  const [sheet, setSheet] = useState(0);
  const csv = page === "#csv",
    help = page === "#help";
  const [query, setQuery] = useState("");
  const [nearby, setNearby] = useState<ReverseResponse | null>(null);
  const [radius, setRadius] = useState("1000");
  const [searched, setSearched] = useState(false);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [csvError, setCsvError] = useState("");
  const error = csv ? csvError : searchError;

  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string[]>([]);
  const [headers, setHeaders] = useState<string[]>([]);
  const [encoding, setEncoding] = useState("auto");
  const [detectedEncoding, setDetectedEncoding] = useState("-");
  const [mapping, setMapping] = useState<BatchColumnMapping>({});
  const outputMode = "standard";
  const [batch, setBatch] = useState<BatchJob | null>(null);
  const [dataset, setDataset] = useState<DatasetStatus | null>(null);
  const [adminToken, setAdminToken] = useState("");
  const [refreshStatus, setRefreshStatus] = useState("");
  const [refreshProgress, setRefreshProgress] = useState<number | null>(null);
  const activeBatch = useRef<string>("");
  const pollTimer = useRef<number | undefined>(undefined);
  const refreshTimer = useRef<number | undefined>(undefined);

  const authHeaders = adminToken ? { Authorization: `Bearer ${adminToken}` } : undefined;

  useEffect(() => {
    void fetch(`${API}/v1/dataset`, { headers: authHeaders })
      .then(async (response) =>
        response.ok ? setDataset((await response.json()) as DatasetStatus) : undefined,
      )
      .catch(() => undefined);
    return () => {
      if (refreshTimer.current !== undefined) window.clearInterval(refreshTimer.current);
    };
  }, [adminToken]);

  async function refreshPreview(next: File, requested = encoding): Promise<void> {
    const bytes = new Uint8Array(await next.slice(0, 64 * 1024).arrayBuffer());
    const decoded = decodePreview(bytes, requested);
    setDetectedEncoding(decoded.detected);
    setPreview(decoded.text.split(/\r?\n/u).filter(Boolean).slice(0, 6));
    setHeaders(parseHeader(decoded.text.split(/\r?\n/u)[0] ?? ""));
  }

  useEffect(() => {
    if (file && !sheets.length) void refreshPreview(file, encoding);
  }, [encoding]);

  async function updateBatch(id: string): Promise<void> {
    const response = await fetch(`${API}/v1/batches/${id}`, { headers: authHeaders });
    if (activeBatch.current !== id) return;
    if (response.status === 404) {
      // The job was removed (24 h retention) or belongs to another data
      // root. Forget it instead of polling a missing job forever.
      if (pollTimer.current !== undefined) window.clearInterval(pollTimer.current);
      pollTimer.current = undefined;
      window.localStorage.removeItem("jp-address.batch-id");
      setBatch(null);
      setCsvError("CSVの処理結果が見つかりません。ファイルを選択して再実行してください。");
      return;
    }
    if (!response.ok) return;
    const status = (await response.json()) as BatchJob;
    if (activeBatch.current !== id) return;
    setBatch(status);
    if (status.status === "completed" || status.status === "failed") {
      if (pollTimer.current !== undefined) window.clearInterval(pollTimer.current);
      pollTimer.current = undefined;
    }
  }

  function watchBatch(id: string): void {
    activeBatch.current = id;
    if (pollTimer.current !== undefined) window.clearInterval(pollTimer.current);
    window.localStorage.setItem("jp-address.batch-id", id);
    void updateBatch(id);
    pollTimer.current = window.setInterval(() => void updateBatch(id), 500);
  }

  function watchRefresh(id: string): void {
    if (refreshTimer.current !== undefined) window.clearInterval(refreshTimer.current);
    const poll = async (): Promise<void> => {
      const response = await fetch(`${API}/v1/dataset/refresh/${id}`, { headers: authHeaders });
      if (!response.ok) return;
      const status = (await response.json()) as {
        status: string;
        phase?: string;
        progress?: number;
        error?: string;
      };
      setRefreshProgress(typeof status.progress === "number" ? status.progress : null);
      setRefreshStatus(
        status.status === "failed"
          ? `失敗: ${status.error ?? "更新に失敗しました"}`
          : `${status.phase ?? status.status}${typeof status.progress === "number" ? ` ${Math.round(status.progress * 100)}%` : ""}`,
      );
      if (status.status === "completed" || status.status === "failed") {
        if (refreshTimer.current !== undefined) window.clearInterval(refreshTimer.current);
        refreshTimer.current = undefined;
        if (status.status === "failed") setRefreshProgress(null);
        if (status.status === "completed") {
          const datasetResponse = await fetch(`${API}/v1/dataset`, { headers: authHeaders });
          if (datasetResponse.ok) setDataset((await datasetResponse.json()) as DatasetStatus);
        }
      }
    };
    void poll();
    refreshTimer.current = window.setInterval(() => void poll(), 1000);
  }

  async function refreshDataset(): Promise<void> {
    setSearchError("");
    setRefreshStatus("starting");
    setRefreshProgress(0);
    try {
      const response = await fetch(`${API}/v1/dataset/refresh`, {
        method: "POST",
        headers: adminToken ? { Authorization: `Bearer ${adminToken}` } : undefined,
      });
      if (!response.ok) throw new Error((await response.json()).error ?? `HTTP ${response.status}`);
      const job = (await response.json()) as { job_id: string };
      watchRefresh(job.job_id);
    } catch (cause) {
      setRefreshStatus("");
      setRefreshProgress(null);
      setSearchError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  useEffect(() => {
    const id = window.localStorage.getItem("jp-address.batch-id");
    if (id) watchBatch(id);
    return () => {
      if (pollTimer.current !== undefined) window.clearInterval(pollTimer.current);
    };
  }, []);

  const firstTown = results[0]?.components.oaza_cho;
  const multipleTowns =
    firstTown &&
    results.some(
      (item, index) =>
        index > 0 &&
        item.components.oaza_cho === firstTown &&
        (item.components.prefecture !== results[0].components.prefecture ||
          item.components.county !== results[0].components.county ||
          item.components.city !== results[0].components.city ||
          item.components.ward !== results[0].components.ward),
    );

  const coordinates = query
    .normalize("NFKC")
    .trim()
    .match(/^(?:北緯\s*)?([+-]?\d+(?:\.\d+)?)\s*(?:[,、]|\s)\s*(?:東経\s*)?([+-]?\d+(?:\.\d+)?)$/u);
  const points = nearby?.results ?? results;
  const searchSeq = useRef(0);
  function changeQuery(value: string) {
    setSelected(null);
    setRoute(false);
    setQuery(value);
    setResults([]);
    setNearby(null);
    setSearchError("");
    setSearched(false);
  }

  async function search(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    const ticket = ++searchSeq.current;
    changeQuery(query);
    if (coordinates && (Math.abs(Number(coordinates[1])) > 90 || Math.abs(Number(coordinates[2])) > 180)) {
      setSearchError("緯度（−90～90）、経度（−180～180）の順で入力してください。");
      return;
    }
    setBusy(true);
    try {
      const body = coordinates
        ? { latitude: Number(coordinates[1]), longitude: Number(coordinates[2]), radius_m: Number(radius) }
        : { query, limit: 20 };
      const route = coordinates ? "reverse" : "normalize";
      const response = await fetch(`${API}/v1/${route}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(authHeaders ?? {}) },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error((await response.json()).error ?? `HTTP ${response.status}`);
      const data = await response.json();
      if (ticket !== searchSeq.current) return;
      setRoute(Boolean(data.route));
      if (coordinates) setNearby(data);
      else {
        // Several records may reduce to the same municipality-only suggestion.
        const seen = new Set<string>();
        setResults(
          data.results.filter((hit: SearchResult) => {
            if (hit.place || hit.railway || hit.latitude != null || hit.longitude != null) return true;
            const key = JSON.stringify([hit.address, hit.match_kind, hit.match_level, hit.matched_terms]);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          }),
        );
      }
      setSearched(true);
    } catch (cause) {
      setSearchError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  function chooseSheet(list: typeof sheets, index: number) {
    setSheet(index);
    setMapping({});
    setBatch(null);
    window.clearInterval(pollTimer.current);
    activeBatch.current = "";
    window.localStorage.removeItem("jp-address.batch-id");
    const lines = list[index].csv.split(/\r?\n/u);
    setHeaders(parseHeader(lines[0]));
    setPreview(lines.slice(0, 6));
  }
  async function selectFile(next: File | null): Promise<void> {
    activeBatch.current = "";
    window.clearInterval(pollTimer.current);
    setCsvError("");
    window.localStorage.removeItem("jp-address.batch-id");
    setSheets([]);
    setSheet(0);
    setFile(next);
    setBatch(null);
    setPreview([]);
    setHeaders([]);
    setMapping({});
    setDetectedEncoding("-");
    if (!next) return;
    const maxMB = managed ? 5 : 100;
    if (next.size > maxMB * 1024 * 1024) {
      setFile(null);
      setCsvError(`ファイルは${maxMB}MB以下にしてください`);
      return;
    }
    setBusy(true);
    try {
      if (/\.xlsx$/i.test(next.name)) {
        const { readWorkbook } = await import("./workbook");
        const list = await readWorkbook(new Uint8Array(await next.arrayBuffer()));
        if (!list.length) throw Error("データのあるシートがありません");
        setSheets(list);
        chooseSheet(list, 0);
      } else if (/\.csv$/i.test(next.name)) await refreshPreview(next, encoding);
      else throw Error("CSVまたはExcel（.xlsx）を選んでください");
    } catch (err) {
      setFile(null);
      setCsvError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitBatch(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!file) return;
    setCsvError("");
    setBusy(true);
    setBatch(null);
    setReport(undefined);
    activeBatch.current = "";
    window.clearInterval(pollTimer.current);
    const form = new FormData();
    form.append(
      "file",
      sheets.length ? new File([sheets[sheet].csv], "sheet.csv", { type: "text/csv" }) : file,
    );
    if (!sheets.length && encoding !== "auto") form.append("encoding", encoding);
    form.append("output_mode", outputMode);
    form.append("review", "true");
    const selectedMapping = Object.fromEntries(
      Object.entries(mapping).filter(([, value]) => Boolean(value)),
    ) as BatchColumnMapping;
    if (Object.keys(selectedMapping).length > 0)
      form.append("column_mapping", JSON.stringify(selectedMapping));
    try {
      const response = await fetch(`${API}/v1/batches`, { method: "POST", headers: authHeaders, body: form });
      if (!response.ok) throw new Error((await response.json()).error ?? `HTTP ${response.status}`);
      const job = (await response.json()) as BatchJob;
      setBatch(job);
      watchBatch(job.id);
    } catch (cause) {
      setCsvError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  const [report, setReport] = useState<{ id: string; csv: string }>();
  useEffect(() => {
    if (batch?.status !== "completed") return;
    const id = batch.id;
    let active = true;
    fetch(API + "/v1/batches/" + id + "/result", { headers: authHeaders })
      .then(async (res) => {
        if (!res.ok) throw Error("検索結果を取得できません。もう一度処理してください。");
        const csv = await res.text();
        if (!csv.includes("jp_review")) throw Error("確認用データがないため、もう一度処理してください。");
        if (active) setReport({ id, csv });
      })
      .catch((err) => {
        if (active) setCsvError(String(err));
      });
    return () => {
      active = false;
    };
  }, [batch?.id, batch?.status, adminToken]);

  return (
    <main className="shell">
      <header>
        <a className="brand" href="#search">
          <Icon name="pin" />
          jp-address
        </a>
        <a className="help-link" href="#help" aria-current={help ? "page" : undefined}>
          <Icon name="help" />
          ヘルプ・API
        </a>
      </header>
      <nav>
        {[
          ["search", "検索"],
          ["csv", "一括処理"],
        ].map(([name, label]) => (
          <a
            key={name}
            href={"#" + name}
            aria-current={!help && name === (csv ? "csv" : "search") ? "page" : undefined}
          >
            <Icon name={name} />
            {label}
          </a>
        ))}
      </nav>
      {help ? (
        <Help headers={authHeaders} />
      ) : (
        <>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          {dataset?.source === "fixture" && <p>動作確認用のサンプルデータです</p>}
          <section hidden={csv} className="panel work">
            <h1>{coordinates ? "座標から住所を探す" : "場所を探す"}</h1>
            <form onSubmit={search} className="search-form">
              <input
                ref={inputRef}
                type="search"
                disabled={busy}
                value={query}
                onChange={(event) => changeQuery(event.target.value)}
                placeholder="住所・地名・駅・路線・施設・緯度経度"
                aria-label="場所の検索"
              />
              {coordinates && (
                <label>
                  検索半径（m）{" "}
                  <input
                    type="number"
                    min="0.01"
                    step="any"
                    max="50000"
                    required
                    disabled={busy}
                    value={radius}
                    onChange={(event) => {
                      setRadius(event.target.value);
                      const ticket = ++searchSeq.current;
                      changeQuery(query);
                    }}
                  />
                </label>
              )}
              <button disabled={busy || !query.trim()}>
                <Icon name="search" />
                {busy ? "処理中" : coordinates ? "逆引き" : "検索"}
              </button>
            </form>
            {!searched && (
              <div className="examples row">
                <span>入力例</span>
                {[
                  "川越市 連雀町",
                  "山手線",
                  "東京タワー",
                  "渋谷駅前交差点",
                  "大さん橋",
                  "35.47659507, 134.246724381",
                ].map((q) => (
                  <button
                    type="button"
                    key={q}
                    disabled={busy}
                    onClick={() => {
                      changeQuery(q);
                      inputRef.current?.focus();
                    }}
                  >
                    {q}
                  </button>
                ))}
              </div>
            )}
            {nearby && <p role="status">半径 {nearby.radius_m} m・近い順（区域判定なし）</p>}
            {searched && !points.length && <p role="status">該当する地点がありません。</p>}
            {points.length > 0 && (
              <div className="summary-line" role="status">
                <strong>
                  {route ? "停車駅 " + points.length + " 駅" : "検索結果 " + points.length + " 件"}
                </strong>
                {!route && (results[0]?.candidate_count ?? 0) > points.length && (
                  <small>上位 {points.length} 件を表示</small>
                )}
                {route &&
                  [...new Set(results.map((r) => r.railway?.operator))].map((op) => (
                    <span key={op}>
                      {op} {results.filter((r) => r.railway?.operator === op).length}駅
                    </span>
                  ))}
              </div>
            )}
            {multipleTowns && (
              <p className="result-meta" role="status">
                同名の町字が複数あります。市区町村を加えて検索してください。
              </p>
            )}
            {!!points.length && !csv && (
              <div
                className={
                  "search-hits" +
                  (points.some((r) => r.latitude != null && r.longitude != null) ? " mapped" : "")
                }
              >
                <HitMap
                  points={points}
                  selected={selected}
                  onSelect={(i) => {
                    setSelected(i);
                    if (i != null) document.getElementById("hit-" + i)?.scrollIntoView({ block: "nearest" });
                  }}
                />
                <div className="hit-list">
                  {points.map((point, index) => (
                    <ResultCard
                      key={point.id + "-" + index}
                      result={point}
                      index={index}
                      selected={selected === index}
                      radius={nearby?.radius_m ?? 1000}
                      pick={() => {
                        setSelected(index);
                        if (window.innerWidth <= 800)
                          document.querySelector(".hit-map")?.scrollIntoView({ block: "nearest" });
                      }}
                    />
                  ))}
                </div>
              </div>
            )}
            {results.some((r) => r.railway) && (
              <small>国土交通省「国土数値情報（鉄道データ）」2025年版を加工</small>
            )}
          </section>
          <section hidden={!csv} className="panel work">
            <h1>一括処理</h1>
            <form onSubmit={submitBatch} className="batch-form">
              <label
                className="upload"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (!busy && e.dataTransfer.files[0]) void selectFile(e.dataTransfer.files[0]);
                }}
              >
                <Icon name="upload" />
                <strong>{file?.name || "CSV・Excel を選択またはドロップ"}</strong>
                <small>
                  {file ? "ファイルを変更" : managed ? " .csv / .xlsx　5 MB・1,000行まで" : "100 MBまで"}
                </small>
                <input
                  type="file"
                  disabled={busy}
                  accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  aria-label="CSV・Excelを選択"
                  onChange={(e) => {
                    void selectFile(e.target.files?.[0] ?? null);
                    e.target.value = "";
                  }}
                />
              </label>
              {file && (
                <fieldset disabled={busy}>
                  {sheets.length ? (
                    <label>
                      シート
                      <select value={sheet} onChange={(e) => chooseSheet(sheets, +e.target.value)}>
                        {sheets.map((s, i) => (
                          <option key={s.name} value={i}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    <label>
                      文字コード{" "}
                      <select value={encoding} onChange={(event) => setEncoding(event.target.value)}>
                        <option value="auto">自動（{detectedEncoding}）</option>
                        <option value="utf-8">UTF-8</option>
                        <option value="utf-8-bom">UTF-8 BOM</option>
                        <option value="cp932">CP932</option>
                      </select>
                    </label>
                  )}
                  <label>
                    検索キーワード列{" "}
                    <select
                      value={mapping.address ?? ""}
                      onChange={(event) => setMapping({ address: event.target.value || undefined })}
                    >
                      <option value="">
                        {!mapping.address && Object.values(mapping).some(Boolean)
                          ? "分割列を使用"
                          : "自動判定"}
                      </option>
                      {headers.map((header) => (
                        <option key={header} value={header}>
                          {header}
                        </option>
                      ))}
                    </select>
                  </label>
                  <small className="batch-tip">複数の語はスペースで区切ります。例　東京都 新宿駅</small>
                  {headers.length > 0 && (
                    <details className="mapping">
                      <summary>都道府県・市区町村などを別々の列から指定</summary>
                      <div className="mapping-grid">
                        {MAPPING_FIELDS.map(({ key, label }) => (
                          <label key={key}>
                            {label}
                            <select
                              value={mapping[key] ?? ""}
                              onChange={(event) =>
                                setMapping((current) => ({
                                  ...current,
                                  address: undefined,
                                  [key]: event.target.value || undefined,
                                }))
                              }
                            >
                              <option value="">未指定</option>
                              {headers.map((header) => (
                                <option key={header} value={header}>
                                  {header}
                                </option>
                              ))}
                            </select>
                          </label>
                        ))}
                      </div>
                    </details>
                  )}
                  {preview.length > 0 && <pre className="preview">{preview.join("\n")}</pre>}
                  <button disabled={busy || !headers.length}>{busy ? "処理中…" : "一括検索"}</button>
                </fieldset>
              )}
            </form>
            {batch && (
              <div className="progress">
                <p>
                  {batch.status === "completed"
                    ? "処理完了"
                    : batch.status === "failed"
                      ? "処理失敗"
                      : "処理中"}
                </p>
                <progress max={batch.total_rows} value={batch.processed_rows} />
                <span>
                  自動判定　{batch.processed_rows}/{batch.total_rows} 行 — 成功 {batch.succeeded_rows} / 曖昧{" "}
                  {batch.ambiguous_rows} / 不一致 {batch.unmatched_rows} / エラー {batch.error_rows}
                </span>
                {batch.status === "failed" && <p role="alert">{batch.error}</p>}
              </div>
            )}
            {batch?.status === "completed" && report?.id === batch.id && (
              <BatchReview key={report.id} csv={report.csv} id={report.id} />
            )}
          </section>
        </>
      )}
      {!help && (
        <details className="dataset-panel">
          <summary>収録データ{dataset && "　" + dataset.prefecture_count + "都道府県"}</summary>
          {dataset?.source === "fixture" && (
            <p className="result-meta">
              動作確認用データです。未収録の同名地があるため、全国の住所照合には全国データを使用してください。
            </p>
          )}
          <div className="dataset-summary">
            <span>世代: {dataset?.generation_id ?? "読み込み中"}</span>
            {managed ? (
              <span>
                取得日{" "}
                {dataset?.dataset_updated
                  ? new Date(dataset.dataset_updated).toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo" })
                  : "-"}
              </span>
            ) : (
              <span>状態: {dataset?.staleness ?? "-"}</span>
            )}
            <span>
              町字の検索件数: {dataset?.record_count ?? "-"} / 都道府県: {dataset?.prefecture_count ?? "-"}
            </span>
          </div>
          {dataset?.coverage && (
            <div className="dataset-summary">
              {Object.entries({ town: "町字", block: "街区", residence: "住居", parcel: "地番" }).map(
                ([key, label]) => (
                  <span key={key}>
                    {label}の座標あり {dataset.coverage![key].located.toLocaleString("ja-JP")}件・座標なし{" "}
                    {dataset.coverage![key].missing.toLocaleString("ja-JP")}件
                  </span>
                ),
              )}
            </div>
          )}
          {!managed && (
            <div className="dataset-actions">
              <input
                type="password"
                value={adminToken}
                onChange={(event) => setAdminToken(event.target.value)}
                placeholder="LANトークン（readまたはadmin、任意）"
                aria-label="LANトークン"
              />
              <button
                type="button"
                onClick={() => void refreshDataset()}
                disabled={refreshStatus === "starting" || (refreshProgress !== null && refreshProgress < 1)}
              >
                明示更新
              </button>
              {refreshStatus && <span className="hint">更新: {refreshStatus}</span>}
              {refreshProgress !== null && (
                <progress max={1} value={refreshProgress} aria-label="データ更新進捗" />
              )}
            </div>
          )}
        </details>
      )}
      {managed && (
        <footer>
          出典　デジタル庁「アドレス・ベース・レジストリ」を加工
          <br />
          住居表示・地番・位置情報は試験公開版
        </footer>
      )}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
