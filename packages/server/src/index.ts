import { createApp } from "./app.js";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

export { createApp } from "./app.js";
export { BatchService } from "./batch.js";

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const host = process.env.JP_ADDRESS_HOST ?? "127.0.0.1";
  const port = Number(process.env.JP_ADDRESS_PORT ?? 8787);
  const app = await createApp({ host });
  await app.listen({ host, port });
  const dataset = await app.inject({ method: "GET", url: "/v1/dataset", headers: process.env.JP_ADDRESS_READ_TOKEN ? { authorization: `Bearer ${process.env.JP_ADDRESS_READ_TOKEN}` } : undefined });
  console.log(JSON.stringify({ service: "jp-address", host, port, dataset: dataset.statusCode === 200 ? dataset.json() : { status_code: dataset.statusCode } }));
}
