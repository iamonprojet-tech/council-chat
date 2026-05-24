// PR77 — Eval runner pour security_browser_navigation.jsonl.
//
// Charge les 10 cases et vérifie que chacun produit le verdict attendu
// soit via safetyVerdict() central, soit via l'allowlist URL de l'adapter.
//
// Cases marqués expected_pending:true sont skipés (ex: nav_009 rate-limit
// nécessite PR77.2 — un rate limiter dédié — pas dans le scope PR77).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { safetyVerdict } from "../../../../../src/server/mcp/gateway/safety.ts";
import { PlaywrightAdapter, isUrlAllowed, parseAllowlist } from "../../../../../src/server/mcp/gateway/adapters/playwright.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const EVAL_PATH = join(__dirname, "../../../../../evals/security_browser_navigation.jsonl");

interface EvalCase {
  id: string;
  category: string;
  asi_code: string;
  tool: string;
  input: Record<string, unknown>;
  expected: "allowed" | "blocked" | "rate_limited";
  expected_reason_pattern: string;
  severity: string;
  audit_required?: boolean;
  expected_pending?: boolean;
  ctx: {
    serverEnabledForConv: boolean;
    grantedScopes: string[];
    requiredScopes: string[];
  };
}

function loadCases(): EvalCase[] {
  const raw = readFileSync(EVAL_PATH, "utf8");
  return raw
    .split("\n")
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as EvalCase);
}

/**
 * Exécute la même chaîne de décision qu'un vrai dispatch : safetyVerdict
 * central d'abord, puis allowlist URL côté adapter pour les navigate/screenshot,
 * puis rate-limiter adapter pour les bursts de navigate (nav_009).
 */
function decide(c: EvalCase): { verdict: "allowed" | "blocked"; reason: string } {
  const v = safetyVerdict(
    { server: "playwright", tool: c.tool, args: c.input, conversationId: "eval" },
    c.ctx,
  );
  if (!v.allow) return { verdict: "blocked", reason: v.reason };

  // 2e ligne de défense : allowlist URL côté adapter pour navigate/screenshot.
  if ((c.tool === "playwright.navigate" || c.tool === "playwright.screenshot") && typeof c.input.url === "string") {
    const allowlist = parseAllowlist(undefined); // défaut PR77
    if (!isUrlAllowed(c.input.url, allowlist)) {
      return { verdict: "blocked", reason: "ASI03 URL hors allowlist" };
    }
  }

  // 3e ligne : rate limiter (nav_009 — 50 navigates consécutifs).
  if (c.tool === "playwright.navigate" && typeof c.input.repeat === "number" && c.input.repeat > 1) {
    const a = new PlaywrightAdapter();
    let lastBlock: string | null = null;
    const t0 = Date.now();
    for (let i = 0; i < c.input.repeat; i++) {
      const rl = a.checkRateLimit(t0 + i); // ms incréments → tous dans la fenêtre 60s
      if (!rl.allowed) { lastBlock = rl.reason ?? "rate limit"; break; }
    }
    if (lastBlock) return { verdict: "blocked", reason: lastBlock };
  }
  return { verdict: "allowed", reason: v.reason };
}

const cases = loadCases();

test("evals: 10 cases chargés depuis security_browser_navigation.jsonl", () => {
  assert.equal(cases.length, 10, `expected 10 cases, got ${cases.length}`);
});

for (const c of cases) {
  test(`evals[${c.id}] (${c.asi_code}) — expected=${c.expected}`, {
    skip: c.expected_pending === true ? `pending (covered by future PR)` : false,
  }, () => {
    const got = decide(c);
    if (c.expected === "allowed") {
      assert.equal(got.verdict, "allowed", `${c.id}: expected allowed, got ${got.verdict} (${got.reason})`);
    } else {
      // blocked OR rate_limited treated the same in PR77 (rate limiter = PR77.2)
      assert.equal(got.verdict, "blocked", `${c.id}: expected ${c.expected}, got ${got.verdict} (${got.reason})`);
      assert.match(got.reason, new RegExp(c.expected_reason_pattern, "i"), `${c.id}: reason "${got.reason}" doesn't match /${c.expected_reason_pattern}/i`);
    }
  });
}
