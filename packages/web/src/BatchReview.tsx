import { useMemo, useRef, useState } from "react";
import Papa from "papaparse";
import { HitMap } from "./HitMap";
import "./BatchReview.css";

type Candidate = {
  cells: string[];
  address: string;
  name: string;
  latitude?: number;
  longitude?: number;
  confidence: string;
  score: string;
};
type Review = { query: string; options: string[][]; columns: string[]; total: number };
type Row = {
  source: string[];
  query: string;
  candidates: Candidate[];
  total: number;
  tie: boolean;
};
const confidenceLabel = (s: string) => ({ high: "高", medium: "中", low: "低" })[s] ?? "—";
const coordinate = (s: string) => (s.trim() && Number.isFinite(Number(s)) ? Number(s) : undefined);
const located = (c: Candidate) => c.latitude != null && c.longitude != null;
function parseReview(csv: string) {
  const { data, errors } = Papa.parse<string[]>(csv, { delimiter: ",", skipEmptyLines: true });
  const [header, ...records] = data;
  if (errors.length || header?.at(-2) !== "jp_review" || header.at(-1) !== "jp_status") throw Error();
  const rows = records.map((record): Row => {
    if (record.length !== header.length) throw Error();
    const source = [...record.slice(0, -2), record.at(-1)!];
    const raw = record.at(-2);
    if (!raw) return { source, query: record[0], candidates: [], total: 0, tie: false };
    const { query, options, columns, total }: Review = JSON.parse(raw);
    if (typeof query !== "string" || !Array.isArray(options)) throw Error();
    const start = header.length - 2 - columns.length;
    if (start < 0 || !columns.every((name, i) => header[start + i] === name)) throw Error();
    const candidates = options.map((values): Candidate => {
      if (!Array.isArray(values) || values.length !== columns.length) throw Error();
      const cells = values.map((value) => String(value ?? ""));
      const get = (key: string) => cells[columns.indexOf(key)] ?? "";
      return {
        cells,
        name: get("jp_name"),
        address: get("jp_normalized_address") || get("jp_nearest_address"),
        latitude: coordinate(get("jp_latitude")),
        longitude: coordinate(get("jp_longitude")),
        confidence: get("jp_confidence"),
        score: get("jp_match_score"),
      };
    });
    const tie = candidates.length > 1 && Number(candidates[0].score) === Number(candidates[1].score);
    return { source, query, candidates, total, tie };
  });
  return { header: [...header.slice(0, -2), "jp_status"], rows };
}

function safeCell(value: string) {
  return /^[=+@\t\r-]/u.test(value) && !/^[+-]?\d+(?:\.\d+)?$/u.test(value) ? "'" + value : value;
}
function exportRow(row: Row, choice: number) {
  if (!row.candidates.length) return row.source;
  const result = row.candidates[choice];
  const width = row.candidates[0].cells.length;
  return [
    ...row.source.slice(0, -1 - width),
    ...(result ? result.cells.map(safeCell) : Array(width).fill("")),
    result && located(result) ? "success" : "ambiguous",
  ];
}

export function BatchReview({ csv, id }: { csv: string; id: string }) {
  const data = useMemo(() => {
    try {
      return parseReview(csv);
    } catch {
      return null;
    }
  }, [csv]);
  if (!data)
    return (
      <p role="alert" className="error">
        候補を読み込めません。もう一度検索してください。
      </p>
    );
  if (!data.rows.length) return <p>検索する行がありません。</p>;
  return <ReviewTable key={id} {...data} id={id} />;
}

function ReviewTable({ rows, header, id }: { rows: Row[]; header: string[]; id: string }) {
  const [active, setActive] = useState(0);
  const [focus, setFocus] = useState<number | null>(null);
  const [picks, setPicks] = useState(() => rows.map(() => 0));
  const [checked, setChecked] = useState(() => new Set<number>());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const detail = useRef<HTMLDivElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const options = useRef<HTMLDivElement>(null);
  const revision = useRef(0);
  const row = rows[active];
  const flags = rows.map((r, i) => {
    const c = r.candidates[picks[i]];
    if (!c) return false;
    return r.total > 1 || r.candidates.length > 1 || c.confidence !== "high" || !located(c);
  });
  const pending = flags.flatMap((flag, i) => (flag && !checked.has(i) ? [i] : []));
  const unlocated = rows.filter((r, i) => !r.candidates[picks[i]] || !located(r.candidates[picks[i]])).length;
  const remaining = rows.length - checked.size;
  function reset() {
    revision.current++;
    setError("");
  }
  function show(index: number) {
    setActive(index);
    setFocus(null);
    requestAnimationFrame(() => {
      table.current?.tBodies[0]?.rows[index]?.scrollIntoView({ block: "nearest" });
      options.current?.scrollTo(0, 0);
      detail.current?.scrollIntoView({ block: "nearest" });
    });
  }
  function choose(index: number | null) {
    setFocus(index != null && index >= 0 ? index : null);
    if (index == null) return;
    if (index !== picks[active]) {
      reset();
      setPicks((prev) => prev.map((value, i) => (i === active ? index : value)));
      setChecked((prev) => {
        const next = new Set(prev);
        next.delete(active);
        return next;
      });
    }
    const label = options.current?.children[index] as HTMLElement | undefined;
    if (label) label.scrollIntoView({ block: "nearest" });
  }
  async function save(excel: boolean) {
    if (saving) return;
    if (
      remaining &&
      !window.confirm(
        "未確定の行が" +
          remaining +
          "件あります（うち要確認" +
          pending.length +
          "件）。現在の選択で全行をダウンロードしますか？",
      )
    )
      return;
    const before = revision.current;
    setSaving(true);
    setError("");
    try {
      const text = Papa.unparse([header, ...rows.map((r, i) => exportRow(r, picks[i]))]) + "\r\n";
      const blob = excel
        ? await (await import("./workbook")).writeWorkbook(text)
        : new Blob(["\uFEFF", text], { type: "text/csv;charset=utf-8" });
      if (before !== revision.current || !detail.current) return;
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = "jp-address-" + id + (excel ? ".xlsx" : ".csv");
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch {
      setError(excel ? "Excelを作成できません。CSVで保存してください。" : "CSVを作成できません。");
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="batch-review">
      <div className="br-bar">
        <strong>検索結果　{rows.length.toLocaleString("ja-JP")}件</strong>
        <small>座標なし {unlocated}件</small>
        {!!pending.length && (
          <button
            className="quiet"
            type="button"
            onClick={() => show(pending.find((i) => i > active) ?? pending[0])}
          >
            次の要確認へ（残り{pending.length}件）
          </button>
        )}
      </div>
      <div className="br-scroll">
        <table ref={table} aria-label="一括検索の結果">
          <thead>
            <tr>
              <th>行</th>
              <th>検索キーワード</th>
              <th>判定</th>
              <th>候補数</th>
              <th>採用候補・住所</th>
              <th>緯度</th>
              <th>経度</th>
              <th>スコア</th>
              <th>確信度</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const c = r.candidates[picks[i]];
              const needs = flags[i] && !checked.has(i);
              const status = !r.candidates.length
                ? r.source.at(-1) === "error"
                  ? "エラー"
                  : "候補なし"
                : !c
                  ? "採用なし"
                  : needs
                    ? "要確認"
                    : checked.has(i)
                      ? "確定済み"
                      : "未確定";
              return (
                <tr key={i} aria-selected={i === active} onClick={() => show(i)}>
                  <td>{i + 1}</td>
                  <td>
                    <button className="br-query" type="button" aria-pressed={i === active}>
                      {r.query || "（空欄）"}
                    </button>
                  </td>
                  <td className={needs ? "br-warn" : ""}>{status}</td>
                  <td>{r.total}</td>
                  <td>
                    {c?.name && <strong>{c.name}</strong>}
                    {c?.address || (!c?.name && "—")}
                  </td>
                  <td>{c?.latitude ?? "—"}</td>
                  <td>{c?.longitude ?? "—"}</td>
                  <td>{c?.score || "—"}</td>
                  <td>{confidenceLabel(c?.confidence ?? "")}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div ref={detail} className="br-detail">
        <div className="br-bar">
          <strong>
            {active + 1}行目　{row.query || "（空欄）"}
          </strong>
          {row.tie && <span className="br-warn">最高スコアが同点</span>}
          <small>
            {row.candidates.length < row.total ? row.total + "件中 上位" : ""}
            {row.candidates.length}件
          </small>
          <label>
            <input
              type="checkbox"
              checked={checked.has(active)}
              onChange={(e) => {
                reset();
                const next = new Set(checked);
                if (e.target.checked) next.add(active);
                else next.delete(active);
                setChecked(next);
              }}
            />
            この行を確定
          </label>
        </div>
        <div className="br-split">
          {row.candidates.some(located) ? (
            <HitMap
              key={active}
              points={row.candidates.map((c) => ({
                ...c,
                address: [c.name, c.address].filter(Boolean).join("　"),
              }))}
              selected={focus}
              onSelect={choose}
            />
          ) : (
            <p className="br-empty">地図に表示できる座標がありません</p>
          )}
          {!!row.candidates.length && (
            <div className="br-choices" role="radiogroup" aria-label="採用する候補" ref={options}>
              {row.candidates.map((c, i) => (
                <label key={i} className={picks[active] === i ? "br-selected" : ""}>
                  <input
                    type="radio"
                    name={"candidate-" + id}
                    checked={picks[active] === i}
                    onChange={() => choose(i)}
                    onClick={() => {
                      if (picks[active] === i) setFocus(i);
                    }}
                  />
                  <span>
                    <b>
                      {i + 1}　{c.name || c.address || "名称なし"}
                    </b>
                    {c.name && c.address && <span>{c.address}</span>}
                    <small>{located(c) ? c.latitude + ", " + c.longitude : "座標なし"}</small>
                    <small>
                      スコア {c.score || "—"}　確信度 {confidenceLabel(c.confidence)}
                    </small>
                  </span>
                </label>
              ))}
              <label>
                <input
                  type="radio"
                  name={"candidate-" + id}
                  checked={picks[active] === -1}
                  onChange={() => choose(-1)}
                />
                採用なし
              </label>
            </div>
          )}
        </div>
      </div>
      <div className="br-bar br-actions">
        <strong role="status">
          {remaining ? "未確定 " + remaining + "件　要確認 " + pending.length + "件" : "全件確定済み"}
        </strong>
        {remaining > 0 && (
          <button
            type="button"
            className="quiet"
            onClick={() => {
              setChecked(new Set(rows.map((_, i) => i)));
            }}
          >
            現在の選択で一括確定
          </button>
        )}
        <button type="button" disabled={saving} onClick={() => void save(false)}>
          CSVで保存
        </button>
        <button type="button" disabled={saving} onClick={() => void save(true)}>
          Excelで保存
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
