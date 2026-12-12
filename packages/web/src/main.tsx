/// <reference types="vite/client" />
import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { BatchColumnMapping, SearchResult, BatchJob, DatasetStatus } from "@jp-address/contracts";
import "./styles.css";

const API = import.meta.env.VITE_API_URL ?? "";

function MapPanel({ results, mode }: { results: SearchResult[]; mode: "osm" | "internal" | "none" }): React.ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current || mode === "none") return;
    const points = results.filter((result) => result.latitude !== undefined && result.longitude !== undefined);
    if (points.length === 0) return;
    const map = L.map(ref.current).setView([points[0].latitude!, points[0].longitude!], points.length === 1 ? 14 : 6);
    const tileUrl = mode === "internal" ? (import.meta.env.VITE_INTERNAL_TILE_URL ?? "") : "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";
    if (tileUrl) L.tileLayer(tileUrl, { attribution: mode === "osm" ? "© OpenStreetMap contributors" : "" }).addTo(map);
    points.forEach((result) => L.marker([result.latitude!, result.longitude!]).addTo(map).bindPopup(result.address));
    return () => { map.remove(); };
  }, [results, mode]);
  if (mode === "none") return <div className="map-placeholder">地図表示なし</div>;
  return <div className="map" ref={ref} aria-label="候補地点地図" />;
}

function ResultCard({ result }: { result: SearchResult }): React.ReactElement {
  return <article className="result-card">
    <div className="result-heading"><strong>{result.address}</strong><span className={`confidence ${result.confidence}`}>{result.confidence}</span></div>
    <div className="result-meta">match: {result.match_level} / point: {result.point_level} / kind: {result.match_kind} / score: {result.match_score.toFixed(3)} / gap: {result.score_gap.toFixed(3)}</div>
    <div className="components">{Object.entries(result.components).map(([key, value]) => <span key={key}>{key}: {value}</span>)}</div>
    <details><summary>一致根拠</summary><pre>{JSON.stringify(result.matched_terms, null, 2)}</pre></details>
  </article>;
}

const MAPPING_FIELDS: Array<{ key: keyof BatchColumnMapping; label: string }> = [
  { key: "prefecture", label: "都道府県" }, { key: "county", label: "郡" }, { key: "city", label: "市区町村" },
  { key: "ward", label: "区" }, { key: "oaza_cho", label: "町字" }, { key: "chome", label: "丁目" },
  { key: "koaza", label: "小字" }, { key: "block", label: "街区" }, { key: "house_number", label: "住居番号" }, { key: "parcel_number", label: "地番" }
];

function parseHeader(line: string): string[] {
  const values: string[] = [];
  let value = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quoted && char === '"' && line[index + 1] === '"') { value += '"'; index += 1; }
    else if (char === '"') quoted = !quoted;
    else if (char === "," && !quoted) { values.push(value.trim()); value = ""; }
    else value += char;
  }
  values.push(value.trim());
  return values.map((header, index) => header || `column_${index + 1}`);
}

function decodePreview(bytes: Uint8Array, requested: string): { text: string; detected: string } {
  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const utf8 = () => new TextDecoder("utf-8", { fatal: true }).decode(bom ? bytes.subarray(3) : bytes);
  if (requested === "cp932") return { text: new TextDecoder("shift_jis").decode(bytes), detected: "cp932" };
  if (requested === "utf-8-bom") return { text: new TextDecoder("utf-8").decode(bom ? bytes.subarray(3) : bytes), detected: "utf-8-bom" };
  if (requested === "utf-8") return { text: utf8(), detected: "utf-8" };
  if (bom) return { text: utf8(), detected: "utf-8-bom" };
  try { return { text: utf8(), detected: "utf-8" }; }
  catch { return { text: new TextDecoder("shift_jis").decode(bytes), detected: "cp932" }; }
}

function App(): React.ReactElement {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [mapMode, setMapMode] = useState<"osm" | "internal" | "none">("osm");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string[]>([]);
  const [headers, setHeaders] = useState<string[]>([]);
  const [encoding, setEncoding] = useState("auto");
  const [detectedEncoding, setDetectedEncoding] = useState("-");
  const [mapping, setMapping] = useState<BatchColumnMapping>({});
  const [outputMode, setOutputMode] = useState("standard");
  const [batch, setBatch] = useState<BatchJob | null>(null);
  const [dataset, setDataset] = useState<DatasetStatus | null>(null);
  const [adminToken, setAdminToken] = useState("");
  const [refreshStatus, setRefreshStatus] = useState("");
  const [refreshProgress, setRefreshProgress] = useState<number | null>(null);
  const pollTimer = useRef<number | undefined>(undefined);
  const refreshTimer = useRef<number | undefined>(undefined);

  const authHeaders = adminToken ? { Authorization: `Bearer ${adminToken}` } : undefined;

  useEffect(() => {
    void fetch(`${API}/v1/dataset`, { headers: authHeaders }).then(async (response) => response.ok ? setDataset(await response.json() as DatasetStatus) : undefined).catch(() => undefined);
    return () => { if (refreshTimer.current !== undefined) window.clearInterval(refreshTimer.current); };
  }, [adminToken]);

  async function refreshPreview(next: File, requested = encoding): Promise<void> {
    const bytes = new Uint8Array(await next.slice(0, 64 * 1024).arrayBuffer());
    const decoded = decodePreview(bytes, requested);
    setDetectedEncoding(decoded.detected);
    setPreview(decoded.text.split(/\r?\n/u).filter(Boolean).slice(0, 6));
    setHeaders(parseHeader(decoded.text.split(/\r?\n/u)[0] ?? ""));
  }

  useEffect(() => {
    if (file) void refreshPreview(file, encoding);
  }, [encoding]);

  async function updateBatch(id: string): Promise<void> {
    const response = await fetch(`${API}/v1/batches/${id}`, { headers: authHeaders });
    if (response.status === 404) {
      // The job was removed (24 h retention) or belongs to another data
      // root. Forget it instead of polling a missing job forever.
      if (pollTimer.current !== undefined) window.clearInterval(pollTimer.current);
      pollTimer.current = undefined;
      window.localStorage.removeItem("jp-address.batch-id");
      return;
    }
    if (!response.ok) return;
    const status = await response.json() as BatchJob;
    setBatch(status);
    if (status.status === "completed" || status.status === "failed") {
      if (pollTimer.current !== undefined) window.clearInterval(pollTimer.current);
      pollTimer.current = undefined;
    }
  }

  function watchBatch(id: string): void {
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
      const status = await response.json() as { status: string; phase?: string; progress?: number; error?: string };
      setRefreshProgress(typeof status.progress === "number" ? status.progress : null);
      setRefreshStatus(status.status === "failed" ? `失敗: ${status.error ?? "更新に失敗しました"}` : `${status.phase ?? status.status}${typeof status.progress === "number" ? ` ${Math.round(status.progress * 100)}%` : ""}`);
      if (status.status === "completed" || status.status === "failed") {
        if (refreshTimer.current !== undefined) window.clearInterval(refreshTimer.current);
        refreshTimer.current = undefined;
        if (status.status === "failed") setRefreshProgress(null);
        if (status.status === "completed") {
          const datasetResponse = await fetch(`${API}/v1/dataset`, { headers: authHeaders });
          if (datasetResponse.ok) setDataset(await datasetResponse.json() as DatasetStatus);
        }
      }
    };
    void poll();
    refreshTimer.current = window.setInterval(() => void poll(), 1000);
  }

  async function refreshDataset(): Promise<void> {
    setError(""); setRefreshStatus("starting"); setRefreshProgress(0);
    try {
      const response = await fetch(`${API}/v1/dataset/refresh`, { method: "POST", headers: adminToken ? { Authorization: `Bearer ${adminToken}` } : undefined });
      if (!response.ok) throw new Error((await response.json()).error ?? `HTTP ${response.status}`);
      const job = await response.json() as { job_id: string };
      watchRefresh(job.job_id);
    } catch (cause) { setRefreshStatus(""); setRefreshProgress(null); setError(cause instanceof Error ? cause.message : String(cause)); }
  }

  useEffect(() => {
    const id = window.localStorage.getItem("jp-address.batch-id");
    if (id) watchBatch(id);
    return () => { if (pollTimer.current !== undefined) window.clearInterval(pollTimer.current); };
  }, []);

  async function search(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setError(""); setBusy(true);
    try {
      const response = await fetch(`${API}/v1/search`, { method: "POST", headers: { "content-type": "application/json", ...(authHeaders ?? {}) }, body: JSON.stringify({ query, limit: 20 }) });
      if (!response.ok) throw new Error((await response.json()).error ?? `HTTP ${response.status}`);
      setResults((await response.json()).results);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  }

  async function selectFile(next: File | null): Promise<void> {
    setFile(next); setBatch(null); setPreview([]); setHeaders([]); setMapping({}); setDetectedEncoding("-");
    if (!next) return;
    if (next.size > 100 * 1024 * 1024) { setFile(null); setError("CSVは100MB以下にしてください"); return; }
    await refreshPreview(next, encoding);
  }

  async function submitBatch(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!file) return;
    setError(""); setBusy(true);
    const form = new FormData();
    form.append("file", file);
    if (encoding !== "auto") form.append("encoding", encoding);
    form.append("output_mode", outputMode);
    const selectedMapping = Object.fromEntries(Object.entries(mapping).filter(([, value]) => Boolean(value))) as BatchColumnMapping;
    if (Object.keys(selectedMapping).length > 0) form.append("column_mapping", JSON.stringify(selectedMapping));
    try {
      const response = await fetch(`${API}/v1/batches`, { method: "POST", headers: authHeaders, body: form });
      if (!response.ok) throw new Error((await response.json()).error ?? `HTTP ${response.status}`);
      const job = await response.json() as BatchJob;
      setBatch(job);
      watchBatch(job.id);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  }

  async function downloadBatchResult(id: string): Promise<void> {
    const response = await fetch(`${API}/v1/batches/${id}/result`, { headers: authHeaders });
    if (!response.ok) { setError(`結果CSVの取得に失敗しました（HTTP ${response.status}）`); return; }
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url; link.download = `jp-address-${id}.csv`; link.click();
    URL.revokeObjectURL(url);
  }

  return <main className="shell">
    <header><h1>jp-address</h1><p>ローカル世代データで日本住所を検索・正規化</p></header>
    <section className="panel dataset-panel"><h2>データ世代</h2><div className="dataset-summary"><span>世代: {dataset?.generation_id ?? "読み込み中"}</span><span>状態: {dataset?.staleness ?? "-"}</span><span>件数: {dataset?.record_count ?? "-"} / 都道府県: {dataset?.prefecture_count ?? "-"}</span></div><div className="dataset-actions"><input type="password" value={adminToken} onChange={(event) => setAdminToken(event.target.value)} placeholder="LANトークン（readまたはadmin、任意）" aria-label="LANトークン" /><button type="button" onClick={() => void refreshDataset()} disabled={refreshStatus === "starting" || (refreshProgress !== null && refreshProgress < 1)}>明示更新</button>{refreshStatus && <span className="hint">更新: {refreshStatus}</span>}{refreshProgress !== null && <progress max={1} value={refreshProgress} aria-label="データ更新進捗" />}</div></section>
    <section className="panel"><h2>単一検索</h2><form onSubmit={search} className="search-form"><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="例: 広島県 高原町" aria-label="住所検索" /><button disabled={busy || !query.trim()}>検索</button></form>{error && <p className="error">{error}</p>}
      <div className="map-controls"><label>地図 <select value={mapMode} onChange={(event) => setMapMode(event.target.value as typeof mapMode)}><option value="osm">OSM</option><option value="internal">社内タイル</option><option value="none">なし</option></select></label><span className="hint">候補 {results.length} 件</span></div>
      <MapPanel results={results} mode={mapMode} />
      <div className="results">{results.map((result, index) => <ResultCard key={`${result.id}-${result.match_kind}-${index}`} result={result} />)}</div>
    </section>
    <section className="panel"><h2>CSV一括処理</h2><form onSubmit={submitBatch} className="batch-form"><input type="file" accept=".csv,text/csv" onChange={(event) => void selectFile(event.target.files?.[0] ?? null)} /><label>エンコード <select value={encoding} onChange={(event) => setEncoding(event.target.value)}><option value="auto">自動（{detectedEncoding}）</option><option value="utf-8">UTF-8</option><option value="utf-8-bom">UTF-8 BOM</option><option value="cp932">CP932</option></select></label><label>住所列 <select value={mapping.address ?? ""} onChange={(event) => setMapping((current) => ({ ...current, address: event.target.value || undefined }))}><option value="">構成列を使う</option>{headers.map((header) => <option key={header} value={header}>{header}</option>)}</select></label><label>出力 <select value={outputMode} onChange={(event) => setOutputMode(event.target.value)}><option value="simple">Simple</option><option value="standard">Standard</option><option value="full">Full</option></select></label><button disabled={busy || !file}>バッチ開始</button></form>{headers.length > 0 && <details className="mapping"><summary>住所構成列のマッピング（任意）</summary><div className="mapping-grid">{MAPPING_FIELDS.map(({ key, label }) => <label key={key}>{label}<select value={mapping[key] ?? ""} onChange={(event) => setMapping((current) => ({ ...current, [key]: event.target.value || undefined }))}><option value="">未指定</option>{headers.map((header) => <option key={header} value={header}>{header}</option>)}</select></label>)}</div></details>}{preview.length > 0 && <pre className="preview">{preview.join("\n")}</pre>}{batch && <div className="progress"><p>状態: {batch.status}</p><progress max={batch.total_rows} value={batch.processed_rows} /><span>{batch.processed_rows}/{batch.total_rows} 行 — 成功 {batch.succeeded_rows} / 曖昧 {batch.ambiguous_rows} / 不一致 {batch.unmatched_rows}</span>{batch.status === "completed" && <button type="button" onClick={() => void downloadBatchResult(batch.id)}>結果CSVをダウンロード</button>}</div>}</section>
  </main>;
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
