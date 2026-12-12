import { resolve } from "node:path";
import { GenerationManager, DEFAULT_DATA_ROOT, DEFAULT_FIXTURE } from "./index.js";

const command = process.argv[2] ?? "fixture";
const dataRoot = resolve(process.env.JP_ADDRESS_DATA_ROOT ?? DEFAULT_DATA_ROOT);
const manager = new GenerationManager(dataRoot);

if (command === "fixture") {
  const result = manager.ensureFixture(resolve(process.env.JP_ADDRESS_FIXTURE ?? DEFAULT_FIXTURE));
  console.log(JSON.stringify({ generation_id: result.id, record_count: result.manifest.record_count, data_root: dataRoot }, null, 2));
} else if (command === "upstream") {
  if (!process.env.JP_ADDRESS_UPSTREAM) throw new Error("Set JP_ADDRESS_UPSTREAM");
  const source = resolve(process.env.JP_ADDRESS_UPSTREAM);
  const result = manager.create({ sourcePath: source, sourceLabel: "japanese-addresses-v2", upstreamCommit: process.env.JP_ADDRESS_UPSTREAM_COMMIT });
  console.log(JSON.stringify({ generation_id: result.id, record_count: result.manifest.record_count, source }, null, 2));
} else if (command === "status") {
  console.log(JSON.stringify(manager.status(), null, 2));
} else {
  console.error(`unknown indexer command: ${command}`);
  process.exitCode = 2;
}
