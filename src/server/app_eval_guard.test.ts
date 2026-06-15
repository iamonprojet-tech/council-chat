// Audit sécu 2026-06-15 (F8) — fail-closed : buildApp doit REFUSER de booter
// si BOBY_EVAL_MODE=1 (bypass auth /api/eval/*) est laissé actif en production.
//
// Le garde lit process.env au RUNTIME (début de buildApp), donc on importe en
// dev (aucune pollution à l'import) et on bascule NODE_ENV/BOBY_EVAL_MODE
// uniquement le temps de l'appel, restauré dans le finally.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-eval-guard-")), "test.sqlite");
const { buildApp } = await import("./app.ts");

test("F8 : buildApp refuse de booter en prod si BOBY_EVAL_MODE=1", async () => {
  const saveNode = process.env.NODE_ENV;
  const saveEval = process.env.BOBY_EVAL_MODE;
  process.env.NODE_ENV = "production";
  process.env.BOBY_EVAL_MODE = "1";
  try {
    await assert.rejects(
      () => buildApp({ port: 0 }),
      /BOBY_EVAL_MODE=1 interdit en production/,
    );
  } finally {
    if (saveNode === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = saveNode;
    if (saveEval === undefined) delete process.env.BOBY_EVAL_MODE;
    else process.env.BOBY_EVAL_MODE = saveEval;
  }
});
