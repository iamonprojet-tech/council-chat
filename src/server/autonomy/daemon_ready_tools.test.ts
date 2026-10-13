// Le daemon ne propose un workflow que si TOUS les outils de ses steps sont
// réellement appelables. Ce cas fixe le versant « disponible » : sans lui, une
// régression rendant tout outil indisponible passerait inaperçue (la suite
// existante ne vérifie que le versant « refusé »).

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-autonomy-ready-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_WORKFLOWS_DIR = join(TMP, "workflows");

const reg = await import(
  "../mcp/gateway/tools_registry.ts"
);
const daemon = await import(
  "./daemon.ts"
);

after(() => {
  rmSync(TMP, { recursive: true, force: true });
});

test("autonomy: un outil READY et sélectionnable ne compte pas comme indisponible", () => {
  reg._resetForTest();
  reg.upsertEntry({
    tool_id: "test.ready",
    server_id: "test",
    description: "ready",
    install_status: "ready",
  });
  reg.upsertEntry({
    tool_id: "test.other",
    server_id: "test",
    description: "ready aussi",
    install_status: "ready",
  });
  const signal = {
    kind: "manual" as const,
    severity: "low" as const,
    summary: "test",
    dedupKey: "test-ready",
    suggested_workflow: {
      goal: "test",
      summary: "test",
      steps: [
        { step: 1, tool_id: "test.ready", args: {}, depends_on: [] },
        { step: 2, tool_id: "test.other", args: {}, depends_on: [1] },
      ],
    },
  };
  assert.deepEqual(daemon.unavailableToolsForSignal(signal), []);

  // Contre-épreuve sur le MÊME signal : dégrader un seul outil suffit à rendre
  // la proposition non exécutable, avec son statut réel dans le message.
  reg.setInstallStatus("test.other", "pending");
  assert.deepEqual(daemon.unavailableToolsForSignal(signal), ["test.other (pending)"]);
});
