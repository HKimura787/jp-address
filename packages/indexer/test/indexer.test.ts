import test from "node:test";
import assert from "node:assert/strict";
import { syncBuiltinESMExports } from "node:module";
import fs, { appendFileSync, existsSync, mkdtempSync, statSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_FIXTURE, ensureDirectory, GenerationManager, resolveRefreshSource, loadRecordsFromGeneration, readAddressCsvSections, readUpstreamApi, readUpstreamSources } from "../src/index.js";

test("generation is self-contained and switches atomically", () => {
  const root = mkdtempSync(join(tmpdir(), "jp-address-indexer-"));
  const manager = new GenerationManager(root);
  const first = manager.create({ sourcePath: DEFAULT_FIXTURE, sourceLabel: "test", generationId: "test-1" });
  assert.equal(first.manifest.prefecture_count, 47);
  assert.equal(loadRecordsFromGeneration(first).length, first.manifest.record_count);
  const second = manager.create({ sourcePath: DEFAULT_FIXTURE, sourceLabel: "test", generationId: "test-2" });
  const pointer = JSON.parse(readFileSync(join(root, "current.json"), "utf8"));
  assert.equal(pointer.generation_id, "test-2");
  assert.equal(pointer.previous_generation_id, "test-1");
  assert.ok(readFileSync(join(root, "generations", "test-1", "manifest.json"), "utf8").includes("test-1"));
  assert.equal(second.manifest.files.length, 5);
  assert.ok(second.manifest.files.some((file) => file.path === "stats.json"));
  assert.equal(existsSync(join(root, "generations", "test-2", "ingest.sqlite")), false);
  // The generation keeps the dataset's own spelling (no search-side folding
  // such as kanji numerals -> digits); only the rsdt flag is made explicit.
  const fixtureRecords = (JSON.parse(readFileSync(DEFAULT_FIXTURE, "utf8")) as Array<Record<string, unknown>>).map((record): Record<string, unknown> => ({ ...record, rsdt: record.rsdt === true }));
  assert.deepEqual(JSON.parse(readFileSync(join(root, "generations", "test-2", "addresses.json"), "utf8")), fixtureRecords);
  assert.ok(fixtureRecords.some((record) => record.oaza_cho === "北一条西"));
  const stats = JSON.parse(readFileSync(join(root, "generations", "test-2", "stats.json"), "utf8")) as { record_count: number; prefecture_count: number; rsdt_count: number; parcel_count: number; prefectures: string[] };
  assert.equal(stats.record_count, second.manifest.record_count);
  assert.equal(stats.prefecture_count, 47);
  assert.equal(stats.rsdt_count, 2);
  assert.equal(stats.parcel_count, 0);
  assert.equal(stats.prefectures.length, 47);
  const rolledBack = manager.rollback();
  assert.equal(rolledBack.id, "test-1");
  assert.equal(JSON.parse(readFileSync(join(root, "current.json"), "utf8")).previous_generation_id, "test-2");
  assert.equal(manager.rollback("test-2").id, "test-2");
  appendFileSync(join(root, "generations", "test-2", "addresses.json"), "\n");
  assert.throws(() => loadRecordsFromGeneration(second), /size mismatch|hash mismatch/);
  assert.throws(() => manager.get("../outside"), /invalid generation id/);
  assert.throws(() => manager.create({ sourcePath: DEFAULT_FIXTURE, generationId: "../outside" }), /invalid generation id/);
});

test("a failed completion notification leaves the published generation usable", () => {
  const manager = new GenerationManager(mkdtempSync(join(tmpdir(), "jp-address-notify-")));
  const first = manager.create({ generationId: "first" });
  let notified = false;
  const second = manager.create({
    generationId: "second",
    onProgress({ phase }) {
      if (phase !== "completed") return;
      notified = true;
      throw new Error("notification failed");
    }
  });
  assert.ok(notified);
  assert.equal(second.id, "second");
  assert.equal(manager.status().generation_id, second.id);
  assert.equal(manager.rollback().id, first.id);
});

test("failed pointer replacement keeps the previous pointer and removes unpublished files", (t) => {
  const root = mkdtempSync(join(tmpdir(), "jp-address-publication-"));
  const manager = new GenerationManager(root);
  manager.create({ generationId: "first" });
  const previous = readFileSync(manager.currentPath);
  const rename = fs.renameSync;
  const replacement = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (to === manager.currentPath) throw new Error("pointer is locked");
    rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => manager.create({ generationId: "second" }), /pointer is locked/);
  } finally {
    replacement.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(readFileSync(manager.currentPath), previous);
  assert.equal(manager.status().generation_id, "first");
  assert.deepEqual(readdirSync(manager.generationsRoot), ["first"]);
  assert.deepEqual(readdirSync(root).filter((name) => name.endsWith(".tmp")), []);
});

test("failed generation staging leaves the current pointer unchanged", () => {
  const root = mkdtempSync(join(tmpdir(), "jp-address-indexer-failed-"));
  const manager = new GenerationManager(root);
  const first = manager.create({ sourcePath: DEFAULT_FIXTURE, sourceLabel: "test", generationId: "test-1" });
  const records = JSON.parse(readFileSync(DEFAULT_FIXTURE, "utf8")) as Array<Record<string, unknown>>;
  records[1] = { ...records[1], id: records[0]?.id };
  const brokenSource = join(root, "broken.json");
  writeFileSync(brokenSource, `${JSON.stringify(records)}\n`, "utf8");

  // The duplicate primary key makes SQLite generation fail before any switch;
  // the same fail-closed invariant must hold for a staging verification
  // error, which is now performed before rename/current-pointer update.
  assert.throws(() => manager.create({ sourcePath: brokenSource, sourceLabel: "test", generationId: "test-failed" }), /duplicate record id|UNIQUE|constraint/i);
  assert.equal(manager.current()?.generation_id, first.id);
  assert.equal(existsSync(join(root, "generations", "test-failed")), false);
  assert.equal(readdirSync(join(root, "generations")).some((name) => name === ".staging-test-failed"), false);
});

test("upstream municipality files are matched exactly once per ward and county city", () => {
  const apiRoot = mkdtempSync(join(tmpdir(), "jp-address-upstream-"));
  const prefectureRoot = join(apiRoot, "ja");
  const wards = ["中央区", "北区", "東区", "白石区", "豊平区", "南区", "西区", "厚別区", "手稲区", "清田区"];
  const cityRows = wards.map((ward, index) => ({ code: 11011 + index * 9, city: "札幌市", ward, point: [141.35, 43.06] }));
  cityRows.push({ code: 26104, city: "京都市中京区", ward: "中京区", point: [135.75, 35.01] });
  const hiroshima = { code: 345458, county: "神石郡", city: "神石高原町", point: [133.25, 34.7] };
  const missingNorthern = [
    { code: 16951, county: "色丹郡", city: "色丹村", point: [146.89, 43.78] },
    { code: 16969, county: "国後郡", city: "泊村", point: [145.5, 44.4] },
    { code: 16977, county: "国後郡", city: "留夜別村", point: [145.8, 44.5] },
    { code: 16985, county: "択捉郡", city: "留別村", point: [146.9, 45.2] },
    { code: 16993, county: "紗那郡", city: "紗那村", point: [148.0, 45.2] },
    { code: 17001, county: "蘂取郡", city: "蘂取村", point: [148.8, 45.3] }
  ];
  const upstream = { data: [
    { pref: "北海道", cities: [...cityRows.slice(0, 10), ...missingNorthern] },
    { pref: "京都府", cities: [cityRows[10]] },
    { pref: "広島県", cities: [hiroshima] }
  ] };
  writeFileSync(join(apiRoot, "ja.json"), `${JSON.stringify(upstream)}\n`, "utf8");

  for (const ward of wards) {
    const directory = join(prefectureRoot, "北海道");
    ensureDirectory(directory);
    const town = { machiaza_id: "0001000", oaza_cho: "中央通", point: [141.35, 43.06] };
    writeFileSync(join(directory, `札幌市${ward}.json`), `${JSON.stringify(ward === "中央区" ? [town, { ...town }] : [town])}\n`, "utf8");
  }
  ensureDirectory(join(prefectureRoot, "京都府"));
  writeFileSync(join(prefectureRoot, "京都府", "京都市中京区.json"), `${JSON.stringify([{ machiaza_id: "0001000", oaza_cho: "新町通", point: [135.75, 35.01] }])}\n`, "utf8");
  ensureDirectory(join(prefectureRoot, "広島県"));
  writeFileSync(join(prefectureRoot, "広島県", "神石郡神石高原町.json"), `${JSON.stringify([
    { machiaza_id: "0001000", oaza_cho: "相渡", point: [133.25, 34.7] },
    { machiaza_id: "0001000", oaza_cho: "相渡", chome: "一丁目", rsdt: true, point: [133.25, 34.7] }
  ])}\n`, "utf8");

  const records = readUpstreamApi(apiRoot);
  // 18 city rows + 12 town files, with each town file read once. The
  // duplicate Central-ku town row has the same fingerprint and is removed;
  // the Hiroshima administrative/residence pair shares a machiaza_id but is
  // retained because the address-system variants differ. The allowlisted
  // northern-territory municipality has no town file, so its administrative
  // row remains while town/address-system rows are absent.
  assert.equal(records.length, 31);
  assert.equal(new Set(records.map((record) => record.id)).size, records.length);
  assert.equal(records.filter((record) => record.prefecture === "北海道" && record.ward && !record.machiaza_id).length, 10);
  const missingCodes = new Set(["16951", "16969", "16977", "16985", "16993", "17001"]);
  const missingRecords = records.filter((record) => missingCodes.has(record.code));
  assert.equal(missingRecords.length, missingCodes.size);
  assert.deepEqual(new Set(missingRecords.map((record) => record.code)), missingCodes);
  assert.ok(missingRecords.every((record) => record.machiaza_id === undefined));
  assert.equal(records.filter((record) => record.prefecture === "京都府" && record.oaza_cho === "新町通").length, 1);
  const kogen = records.filter((record) => record.prefecture === "広島県" && record.city === "神石高原町" && record.oaza_cho === "相渡");
  assert.equal(kogen.length, 2);
  assert.equal(kogen[0]?.county, "神石郡");
  assert.deepEqual(new Set(kogen.map((record) => record.id)), new Set([
    "広島県:神石郡:神石高原町::0001000:administrative",
    "広島県:神石郡:神石高原町::0001000:residence"
  ]));

  const broken = JSON.parse(readFileSync(join(apiRoot, "ja.json"), "utf8")) as { data: Array<{ cities: Array<Record<string, unknown>> }> };
  broken.data[0]!.cities.push({ code: 99999, county: "架空郡", city: "架空村", point: [141, 43] });
  writeFileSync(join(apiRoot, "ja.json"), `${JSON.stringify(broken)}\n`, "utf8");
  assert.throws(() => readUpstreamApi(apiRoot), /upstream municipality file is missing/);
  writeFileSync(join(apiRoot, "ja.json"), `${JSON.stringify(upstream)}\n`, "utf8");

  writeFileSync(join(prefectureRoot, "北海道", "札幌市中央区.json"), `${JSON.stringify([
    { machiaza_id: "0001000", oaza_cho: "中央通", point: [141.35, 43.06] },
    { machiaza_id: "0001000", oaza_cho: "別の町字", point: [141.35, 43.06] }
  ])}\n`, "utf8");
  assert.throws(() => readUpstreamApi(apiRoot), /conflicting content/);
});

test("incomplete source fails closed", () => {
  const root = mkdtempSync(join(tmpdir(), "jp-address-indexer-"));
  const manager = new GenerationManager(root);
  assert.throws(() => manager.create({ sourcePath: resolve(process.cwd(), "../core/package.json") }), /array|missing|source not found/);
});

test("byte-range residence and parcel CSV sections are validated and decoded", () => {
  const root = mkdtempSync(join(tmpdir(), "jp-address-csv-"));
  const makeFile = (name: string, kind: "residence" | "parcel", sectionName: string, row: string): string => {
    const label = kind === "residence" ? "住居表示" : "地番";
    const columns = kind === "residence" ? "blk_num,rsdt_num,rsdt_num2,lng,lat" : "prc_num1,prc_num2,prc_num3,lng,lat";
    const section = Buffer.from(`${label},${sectionName}\n${columns}\n${row}\n`, "utf8");
    const headerSize = 256;
    const header = Buffer.from(`${sectionName},${headerSize},${section.length}\n=END=\n`, "utf8");
    const padded = Buffer.concat([header, Buffer.alloc(headerSize - header.length, 0x20)]);
    const path = join(root, name);
    writeFileSync(path, Buffer.concat([padded, section]));
    return path;
  };
  const residence = readAddressCsvSections(makeFile("residence.txt", "residence", "西新宿二丁目", "8,1,,139.6917,35.6895"), "residence");
  assert.equal(residence.length, 1);
  assert.deepEqual(residence[0]?.rows[0], { row_number: 1, block: "8", house_number: "1", longitude: 139.6917, latitude: 35.6895 });
  const parcel = readAddressCsvSections(makeFile("parcel.txt", "parcel", "字袋達布", "13,4,,141.6408,43.2073"), "parcel");
  assert.equal(parcel[0]?.rows[0]?.parcel_number, "13-4");
  const parcelWithoutFirstPart = readAddressCsvSections(makeFile("parcel-without-first-part.txt", "parcel", "仏原仏原", ",1,,,"), "parcel");
  assert.equal(parcelWithoutFirstPart[0]?.rows[0]?.parcel_number, "1");
  const emptyName = readAddressCsvSections(makeFile("empty-name.txt", "parcel", "", "113,,,,"), "parcel");
  assert.equal(emptyName[0]?.name, "");
  assert.equal(emptyName[0]?.rows[0]?.parcel_number, "113");
  const emptyParcel = makeFile("empty-parcel.txt", "parcel", "仏原仏原", ",,,,");
  assert.throws(() => readAddressCsvSections(emptyParcel, "parcel"), /地番 row is missing parcel number/);

  const broken = makeFile("broken.txt", "residence", "西新宿二丁目", "8,1,,139.6917,35.6895");
  const brokenBytes = readFileSync(broken);
  const brokenHeader = Buffer.from("西新宿二丁目,256,999999\n=END=\n", "utf8");
  writeFileSync(broken, Buffer.concat([brokenHeader, Buffer.alloc(256 - brokenHeader.length, 0x20), brokenBytes.subarray(256)]));
  assert.throws(() => readAddressCsvSections(broken, "residence"), /range is invalid/);
});

test("upstream byte-range rows become address records with provenance", () => {
  const apiRoot = mkdtempSync(join(tmpdir(), "jp-address-upstream-csv-"));
  const prefDir = join(apiRoot, "ja", "東京都");
  ensureDirectory(prefDir);
  writeFileSync(join(apiRoot, "ja.json"), JSON.stringify({ data: [{ pref: "東京都", cities: [{ code: 13104, city: "新宿区", point: [139.69, 35.69] }] }] }), "utf8");
  writeFileSync(join(prefDir, "新宿区.json"), JSON.stringify([{ machiaza_id: "0001000", oaza_cho: "西新宿", chome: "二丁目", rsdt: true, point: [139.69, 35.69] }]), "utf8");
  const makeRange = (name: string, label: string, header: string, row: string): Buffer => {
    const newline = "\n";
    const section = Buffer.from(`${label},${name}${newline}${header}${newline}${row}${newline}`, "utf8");
    const headerSize = 256;
    const index = Buffer.from(`${name},${headerSize},${section.length}${newline}=END=${newline}`, "utf8");
    return Buffer.concat([index, Buffer.alloc(headerSize - index.length, 0x20), section]);
  };
  writeFileSync(join(prefDir, "新宿区-住居表示.txt"), makeRange("西新宿二丁目", "住居表示", "blk_num,rsdt_num,rsdt_num2,lng,lat", "8,1,,139.6917,35.6895"));
  writeFileSync(join(prefDir, "新宿区-地番.txt"), makeRange("西新宿二丁目", "地番", "prc_num1,prc_num2,prc_num3,lng,lat", "8,1,,139.6918,35.6896"));
  const loaded = readUpstreamSources(apiRoot);
  assert.equal(loaded.sourceFiles.length, 2);
  assert.equal(loaded.records.filter((record) => record.block === "8" && record.house_number === "1").length, 1);
  assert.equal(loaded.records.filter((record) => record.parcel_number === "8-1").length, 1);
  assert.equal(loaded.records.find((record) => record.block === "8")?.rsdt, true);
  assert.equal(loaded.records.find((record) => record.parcel_number === "8-1")?.rsdt, false);
});

test("empty CSV section joins the upstream 0000000 dummy town row", () => {
  const apiRoot = mkdtempSync(join(tmpdir(), "jp-address-upstream-empty-csv-"));
  const prefDir = join(apiRoot, "ja", "東京都");
  ensureDirectory(prefDir);
  writeFileSync(join(apiRoot, "ja.json"), JSON.stringify({ data: [{ pref: "東京都", cities: [{ code: 133078, county: "西多摩郡", city: "檜原村", point: [139.15, 35.73] }] }] }), "utf8");
  writeFileSync(join(prefDir, "西多摩郡檜原村.json"), JSON.stringify({ data: [{ machiaza_id: "0000000", csv_ranges: { "地番": { start: 256, length: 0 } } }] }), "utf8");
  const section = Buffer.from("地番,\nprc_num1,prc_num2,prc_num3,lng,lat\n113,,,,\n", "utf8");
  const headerSize = 256;
  const header = Buffer.from(`,${headerSize},${section.length}\n=END=\n`, "utf8");
  writeFileSync(join(prefDir, "西多摩郡檜原村-地番.txt"), Buffer.concat([header, Buffer.alloc(headerSize - header.length, 0x20), section]));

  const loaded = readUpstreamSources(apiRoot);
  assert.equal(loaded.sourceFiles.length, 1);
  const parcel = loaded.records.find((record) => record.parcel_number === "113");
  assert.equal(parcel?.machiaza_id, "0000000");
  assert.equal(parcel?.county, "西多摩郡");
  assert.equal(parcel?.city, "檜原村");

  // Empty section names are not a blanket bypass: without the matching
  // nameless municipality row the adapter must reject the source.
  writeFileSync(join(prefDir, "西多摩郡檜原村.json"), JSON.stringify({ data: [{ machiaza_id: "0001000", oaza_cho: "檜原" }] }), "utf8");
  assert.throws(() => readUpstreamSources(apiRoot), /unknown town/);
});

test("generation copies referenced byte-range files and verifies their hashes", () => {
  const upstream = mkdtempSync(join(tmpdir(), "jp-address-upstream-generation-"));
  const jaRoot = join(upstream, "ja");
  const fixture = JSON.parse(readFileSync(DEFAULT_FIXTURE, "utf8")) as Array<Record<string, unknown>>;
  const byPref = new Map<string, Array<Record<string, unknown>>>();
  for (const item of fixture) {
    const pref = String(item.prefecture);
    const rows = byPref.get(pref) ?? [];
    rows.push(item);
    byPref.set(pref, rows);
  }
  const citiesByPref: Array<Record<string, unknown>> = [];
  for (const [pref, rows] of byPref) {
    const cities: Array<Record<string, unknown>> = [];
    const municipalities = new Map<string, Record<string, unknown>[]>();
    for (const row of rows) {
      const stem = `${String(row.county ?? "")}${String(row.city)}${String(row.ward ?? "")}`;
      const towns = municipalities.get(stem) ?? [];
      towns.push(row);
      municipalities.set(stem, towns);
      cities.push({ code: Number(row.code), county: row.county, city: row.city, ward: row.ward, point: [row.longitude, row.latitude] });
    }
    const prefDir = join(jaRoot, pref);
    ensureDirectory(prefDir);
    for (const [stem, towns] of municipalities) {
      writeFileSync(join(prefDir, `${stem}.json`), JSON.stringify(towns.map((row, index) => ({ machiaza_id: `${String(index + 1).padStart(7, "0")}`, oaza_cho: row.oaza_cho, chome: row.chome, rsdt: row.rsdt, point: [row.longitude, row.latitude] }))));
      if (pref === "東京都" && stem === "新宿区") {
        const sectionName = `${String(towns[0]?.oaza_cho ?? "")}${String(towns[0]?.chome ?? "")}`;
        const section = `住居表示,${sectionName}\nblk_num,rsdt_num,rsdt_num2,lng,lat\n8,1,,139.6917,35.6895\n`;
        const sectionBytes = Buffer.from(section, "utf8");
        const headerSize = 256;
        const header = Buffer.from(`${sectionName},${headerSize},${sectionBytes.length}\n=END=\n`, "utf8");
        writeFileSync(join(prefDir, `${stem}-住居表示.txt`), Buffer.concat([header, Buffer.alloc(headerSize - header.length, 0x20), sectionBytes]));
      }
    }
    citiesByPref.push({ pref, cities });
  }
  writeFileSync(join(upstream, "ja.json"), JSON.stringify({ data: citiesByPref }));

  const manager = new GenerationManager(mkdtempSync(join(tmpdir(), "jp-address-generation-data-")));
  const generation = manager.create({ sourcePath: upstream, generationId: "with-source-files", sourceLabel: "synthetic-upstream" });
  assert.equal(generation.manifest.source_files?.length, 1);
  const source = generation.manifest.source_files?.[0];
  assert.ok(source?.path.startsWith("sources/"));
  assert.ok(existsSync(join(generation.path, source!.path)));
  assert.equal(existsSync(join(generation.path, "ingest.sqlite")), false);
  assert.equal(loadRecordsFromGeneration(generation).some((record) => record.block === "8" && record.house_number === "1"), true);
});

test("directories with Japanese names are created level by level", () => {
  const root = mkdtempSync(join(tmpdir(), "jp-address-mkdir-"));
  const nested = join(root, "ja", "東京都", "新宿区", "西新宿");
  ensureDirectory(nested);
  assert.equal(statSync(nested).isDirectory(), true);
  // Existing directories (and a partly existing chain) are not an error.
  ensureDirectory(nested);
  ensureDirectory(join(root, "ja", "東京都", "千代田区"));
  assert.equal(statSync(join(root, "ja", "東京都", "千代田区")).isDirectory(), true);
  // A file in the way is reported instead of being ignored.
  writeFileSync(join(root, "file"), "x");
  assert.throws(() => ensureDirectory(join(root, "file", "child")));
});

test("refresh never falls back to the fixture implicitly", () => {
  const empty = new GenerationManager(mkdtempSync(join(tmpdir(), "jp-address-refresh-source-")));
  assert.throws(() => resolveRefreshSource(empty), /refresh source is not specified/);
  assert.equal(resolveRefreshSource(empty, { explicit: "fixture" }).sourcePath, resolve(DEFAULT_FIXTURE));
  assert.throws(() => resolveRefreshSource(empty, { explicit: join(empty.dataRoot, "missing.json") }), /refresh source not found/);

  // With a current generation, its own source is rebuilt.
  const custom = join(empty.dataRoot, "japanese-addresses-v2-sample.json");
  writeFileSync(custom, readFileSync(DEFAULT_FIXTURE));
  empty.create({ sourcePath: custom, sourceLabel: "japanese-addresses-v2", generationId: "custom-1" });
  assert.deepEqual(resolveRefreshSource(empty), { sourcePath: custom, sourceLabel: "japanese-addresses-v2" });
  assert.deepEqual(resolveRefreshSource(empty, { explicit: "  " }), { sourcePath: custom, sourceLabel: "japanese-addresses-v2" });
  assert.equal(resolveRefreshSource(empty, { explicit: "fixture" }).sourceLabel, "fixture");
});

test("refresh lock is exclusive while held and recoverable after a crash", () => {
  const manager = new GenerationManager(mkdtempSync(join(tmpdir(), "jp-address-lock-")));
  const release = manager.acquireRefreshLock();
  assert.throws(() => manager.acquireRefreshLock(), /already running/);
  release();
  assert.equal(existsSync(manager.lockPath), false);

  // Lock owned by a live process (the parent of this test process): kept.
  writeFileSync(manager.lockPath, JSON.stringify({ pid: process.ppid, started_at: new Date().toISOString() }));
  assert.throws(() => manager.acquireRefreshLock(), /already running/);
  // Unreadable lock content is never treated as stale.
  writeFileSync(manager.lockPath, "not json");
  assert.throws(() => manager.acquireRefreshLock(), /already running/);
  // Lock left by a process that no longer exists: taken over.
  writeFileSync(manager.lockPath, JSON.stringify({ pid: 2147483646, started_at: "2020-01-01T00:00:00.000Z" }));
  const recovered = manager.acquireRefreshLock();
  assert.equal(JSON.parse(readFileSync(manager.lockPath, "utf8")).pid, process.pid);
  recovered();
  assert.equal(existsSync(manager.lockPath), false);
});
