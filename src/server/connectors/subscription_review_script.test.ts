import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const reviewScript = readFileSync("scripts/cross-review.sh", "utf8");
const packageJson = JSON.parse(readFileSync("package.json", "utf8")) as {
  scripts?: Record<string, string>;
};

test("la revue croisée utilise Claude et Codex via leurs CLI", () => {
  assert.match(reviewScript, /claude -p/);
  assert.match(reviewScript, /codex exec/);
  assert.match(reviewScript, /--sandbox read-only/);
  assert.equal(
    packageJson.scripts?.["review:workspace"],
    "bash scripts/cross-review.sh",
  );
});

test("la revue croisée ne contient aucun chemin API facturé", () => {
  assert.doesNotMatch(reviewScript, /api\.anthropic\.com/i);
  assert.doesNotMatch(reviewScript, /openrouter\.ai/i);
  assert.doesNotMatch(reviewScript, /\bcurl\b/i);
  assert.match(reviewScript, /-u ANTHROPIC_API_KEY/);
  assert.match(reviewScript, /-u OPENAI_API_KEY/);
  assert.match(reviewScript, /-u OPENROUTER_API_KEY/);
});

test("la revue conserve le manifeste mais exclut les lockfiles générés du contexte", () => {
  assert.match(reviewScript, /git diff --name-status/);
  assert.match(reviewScript, /'\:\(exclude\)package-lock\.json'/);
  assert.match(reviewScript, /Les lockfiles générés sont volontairement exclus/);
});

test("le script de revue croisée est un programme bash valide", () => {
  const result = spawnSync("bash", ["-n", "scripts/cross-review.sh"], {
    encoding: "utf8",
  });
  assert.equal(
    result.status,
    0,
    result.stderr || "bash -n a rejeté scripts/cross-review.sh",
  );
});
