// P-AUTONOMY — Tests du scanner logs : propose un step EXÉCUTABLE (tavily.search),
// pas un telegram.send_message mort. Et n'émet rien sous le seuil.

import { strict as assert } from "node:assert";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, before } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-logs-scan-"));
process.env.BOBY_LOG_DIR = TMP;

const { scanLogs } = await import("./logs.ts");

function writeLog(entries: Array<Record<string, unknown>>): void {
  const day = new Date().toISOString().slice(0, 10);
  writeFileSync(join(TMP, `${day}.jsonl`), entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
}

describe("scanLogs", () => {
  it("émet un signal avec un step tavily.search (exécutable) au-dessus du seuil", () => {
    const now = new Date().toISOString();
    // 4× la même erreur (connector=qwen) dans la fenêtre → > seuil (3).
    writeLog([
      { ts: now, kind: "error", connector: "qwen", error: "ETIMEDOUT upstream" },
      { ts: now, kind: "error", connector: "qwen", error: "ETIMEDOUT upstream" },
      { ts: now, kind: "error", connector: "qwen", error: "ETIMEDOUT upstream" },
      { ts: now, kind: "error", connector: "qwen", error: "ETIMEDOUT upstream" },
      { ts: now, kind: "event", msg: "bruit ignoré" },
    ]);
    const signals = scanLogs();
    assert.equal(signals.length, 1);
    const s = signals[0]!;
    assert.equal(s.kind, "error_pattern_burst");
    assert.equal(s.suggested_workflow.steps.length, 1);
    assert.equal(s.suggested_workflow.steps[0]!.tool_id, "tavily.search", "step doit être exécutable, pas telegram mort");
    assert.ok("query" in s.suggested_workflow.steps[0]!.args);
  });

  it("n'émet rien sous le seuil (< 3 occurrences)", () => {
    const now = new Date().toISOString();
    writeLog([
      { ts: now, kind: "error", connector: "grok", error: "boom" },
      { ts: now, kind: "error", connector: "grok", error: "boom" },
    ]);
    assert.equal(scanLogs().length, 0);
  });
});
