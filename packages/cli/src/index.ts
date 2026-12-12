import { resolve } from "node:path";
import { AddressSearchEngine } from "@jp-address/core";
import type { BatchColumnMapping, BatchOutputMode } from "@jp-address/contracts";
import { DEFAULT_DATA_ROOT, DEFAULT_FIXTURE, GenerationManager, createEngineForGeneration, resolveRefreshSource, reverseGeocode, verifyGeneration } from "@jp-address/indexer";
import { BatchService } from "@jp-address/server";
import { createApp } from "@jp-address/server";

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function positional(args: string[]): string[] {
  return args.filter((arg, index) => !arg.startsWith("--") && (index === 0 || !args[index - 1]?.startsWith("--")));
}

const args = process.argv.slice(2);
const command = args[0] ?? "search";
const dataRoot = resolve(option(args, "--data-root") ?? process.env.JP_ADDRESS_DATA_ROOT ?? DEFAULT_DATA_ROOT);
const fixture = resolve(option(args, "--fixture") ?? process.env.JP_ADDRESS_FIXTURE ?? DEFAULT_FIXTURE);
const manager = new GenerationManager(dataRoot);

async function main(): Promise<void> {
  if (command === "serve") {
    const host = option(args, "--host") ?? process.env.JP_ADDRESS_HOST ?? "127.0.0.1";
    const port = Number(option(args, "--port") ?? process.env.JP_ADDRESS_PORT ?? 8787);
    const app = await createApp({ dataRoot, fixturePath: fixture, host });
    await app.listen({ host, port });
    console.log(JSON.stringify({ service: "jp-address", host, port, data_root: dataRoot, dataset: manager.status() }));
    return;
  }
  if (command === "reverse") {
    const numericOption = (name: string): number | undefined => {
      if (!args.includes(name)) return undefined;
      const value = option(args, name);
      if (!value?.trim() || value.startsWith("--")) throw new Error(`${name} requires a number`);
      return Number(value);
    };
    const latitude = numericOption("--latitude");
    const longitude = numericOption("--longitude");
    if (latitude === undefined || longitude === undefined) {
      throw new Error("usage: jp-address reverse --latitude <degrees> --longitude <degrees> [--radius-m <metres>] [--limit <count>]");
    }
    const request = { latitude, longitude, radius_m: numericOption("--radius-m"), limit: numericOption("--limit") };
    const generation = manager.ensureFixture(fixture);
    verifyGeneration(generation);
    console.log(JSON.stringify(reverseGeocode(generation, request), null, 2));
    return;
  }
  if (command === "search") {
    const query = option(args, "--query") ?? args.slice(1).filter((arg) => !arg.startsWith("--")).join(" ");
    if (!query.trim()) throw new Error("usage: jp-address search --query <address>");
    const generation = manager.ensureFixture(fixture);
    const engine = createEngineForGeneration(generation);
    console.log(JSON.stringify(engine.search(query, { limit: Number(option(args, "--limit") ?? 20), generationId: generation.id, datasetVersion: generation.manifest.dataset_version }), null, 2));
    return;
  }
  if (command === "batch") {
    const inputPath = option(args, "--input");
    if (!inputPath) throw new Error("usage: jp-address batch --input <csv>");
    const generation = manager.ensureFixture(fixture);
    const engine = createEngineForGeneration(generation);
    const batches = new BatchService(resolve(dataRoot, "batches"), manager, (id) => createEngineForGeneration(manager.get(id)), (id) => manager.get(id));
    const mappingText = option(args, "--mapping");
    const job = batches.create({ inputPath: resolve(inputPath), encoding: option(args, "--encoding") as "utf-8" | "utf-8-bom" | "cp932" | undefined, mapping: mappingText ? JSON.parse(mappingText) as BatchColumnMapping : undefined, outputMode: (option(args, "--output-mode") ?? "standard") as BatchOutputMode, generation, engine });
    await batches.process(job.id);
    console.log(JSON.stringify({ ...batches.get(job.id), result: batches.resultPath(job.id) }, null, 2));
    return;
  }
  if (command === "data" && args[1] === "status") {
    if (!manager.currentGeneration()) { console.log(JSON.stringify({ status: "missing", data_root: dataRoot })); return; }
    console.log(JSON.stringify(manager.status(), null, 2));
    return;
  }
  if (command === "data" && args[1] === "refresh") {
    // No implicit fixture: without --source the current generation's own
    // source is rebuilt, so a nationwide dataset is never replaced by the
    // sample by accident.
    const source = resolveRefreshSource(manager, { explicit: option(args, "--source") ?? process.env.JP_ADDRESS_REFRESH_SOURCE, fixturePath: fixture });
    const result = await manager.refresh({ sourcePath: source.sourcePath, sourceLabel: source.sourceLabel, upstreamCommit: process.env.JP_ADDRESS_UPSTREAM_COMMIT });
    console.log(JSON.stringify({ status: "completed", generation_id: result.id, record_count: result.manifest.record_count }, null, 2));
    return;
  }
  if (command === "data" && args[1] === "rollback") {
    const result = manager.rollback(option(args, "--generation-id") ?? args[2]);
    console.log(JSON.stringify({ status: "completed", generation_id: result.id, record_count: result.manifest.record_count }, null, 2));
    return;
  }
  throw new Error("commands: serve, search, reverse, batch, data status, data refresh, data rollback");
}

main().catch((error) => {
  console.error(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
});
