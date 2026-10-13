// docs/runbooks/secrets-setup.md : chaque variable du tableau doit être lue par
// le code (hors tests). Une variable que rien ne lit fait croire à un réglage.

import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
const runbook = readFileSync(join(ROOT, "docs/runbooks/secrets-setup.md"), "utf8");
const listed = [...runbook.matchAll(/^\| `([A-Z][A-Z0-9_]+)`/gm)].map((m) => m[1]!);

const code = readdirSync(join(ROOT, "src/server"), { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
  .map((f) => readFileSync(join(ROOT, "src/server", f), "utf8"))
  .join("\n");

test("le runbook des secrets ne liste que des variables lues par le code", () => {
  assert.ok(listed.length > 5, "tableau des variables introuvable");
  for (const name of listed) assert.ok(code.includes(name), `${name} listée mais lue par aucun code`);
});
