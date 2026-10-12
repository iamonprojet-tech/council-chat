// Mitigation de nodejs/node#64833 : les enfants forcés peuvent perdre des
// événements encore en attente dans stdout. Aucun changement hors node:test.
import { fstatSync } from "node:fs";

export function preserveTestResults(context, stdout) {
  if (context !== "child-v8" && context !== "runner") return;
  const handle = stdout._handle;
  // Node uses synchronous writes for files and null devices without a handle.
  if (!handle && Number.isInteger(stdout.fd)) {
    const stat = fstatSync(stdout.fd);
    if (stat.isFile() || stat.isCharacterDevice()) return;
  }
  if (!handle || typeof handle.setBlocking !== "function") {
    throw new Error("node:test result transport cannot be made blocking");
  }
  handle.setBlocking(true);
}

let context = process.env.NODE_TEST_CONTEXT;
// --import runs in test children, not in the CLI parent. Parent reporters
// explicitly call preserveTestResults before emitting their first TAP chunk.
preserveTestResults(context, process.stdout);
