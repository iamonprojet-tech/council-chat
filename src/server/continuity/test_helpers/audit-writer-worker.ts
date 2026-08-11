import { existsSync, writeFileSync } from "node:fs";

import { insertAuditEvent } from "../../db.ts";

interface WorkerInput {
  ready_path: string;
  barrier_path: string;
  mission_id: string;
  writer: string;
}

const encoded = process.argv[2];
if (!encoded) throw new Error("audit writer: argument requis");
const input = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as WorkerInput;
if (!input.ready_path || !input.barrier_path || !input.mission_id || !input.writer) {
  throw new Error("audit writer: entrée invalide");
}
writeFileSync(input.ready_path, input.writer, { encoding: "utf8", mode: 0o600 });
while (!existsSync(input.barrier_path)) {
  await new Promise((resolve) => setTimeout(resolve, 5));
}
insertAuditEvent("continuity.concurrent.observed", "continuity.test", {
  mission_id: input.mission_id,
  writer: input.writer,
});
