// Tests pour budget.ts.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-budget-test-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { db } = await import("../db.ts");
const {
  BudgetExceededError,
  agentNameForModel,
  assertWithinBudget,
  budgetRefusal,
  estimateCallCostUsd,
  getDailyBudgetBreakdown,
  getDailyBudgetUsd,
  getDailyCostUsd,
  recordAgentCall,
  setDailyBudgetUsd,
} = await import("./budget.ts");
const { RunGuard, RunCostLedger } = await import("../guard/run_guard.ts");
const { GUARD_DEFAULTS } = await import("../guard/config.ts");

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP, { recursive: true, force: true });
});

beforeEach(() => {
  // Reset table avant chaque test (isolation)
  db.prepare("DELETE FROM daily_agent_calls").run();
});

let savedBudget: string | undefined;
beforeEach(() => { savedBudget = process.env.BOBY_DAILY_BUDGET_USD; });
afterEach(() => {
  if (savedBudget === undefined) delete process.env.BOBY_DAILY_BUDGET_USD;
  else process.env.BOBY_DAILY_BUDGET_USD = savedBudget;
});

describe("getDailyBudgetUsd", () => {
  it("default 5 USD si pas d'env", () => {
    delete process.env.BOBY_DAILY_BUDGET_USD;
    assert.equal(getDailyBudgetUsd(), 5);
  });

  it("respecte l'override env", () => {
    process.env.BOBY_DAILY_BUDGET_USD = "10";
    assert.equal(getDailyBudgetUsd(), 10);
  });

  it("0 désactive le cap", () => {
    process.env.BOBY_DAILY_BUDGET_USD = "0";
    assert.equal(getDailyBudgetUsd(), 0);
  });

  it("invalide → fallback 5", () => {
    process.env.BOBY_DAILY_BUDGET_USD = "lol";
    assert.equal(getDailyBudgetUsd(), 5);
  });
});

describe("estimateCallCostUsd", () => {
  it("claude pipeline < codex pipeline", () => {
    assert.ok(estimateCallCostUsd("claude", "pipeline") < estimateCallCostUsd("codex", "pipeline"));
  });

  it("council < pipeline (prompt plus court)", () => {
    assert.ok(estimateCallCostUsd("claude", "council") < estimateCallCostUsd("claude", "pipeline"));
  });

  it("chat = le moins cher", () => {
    assert.ok(estimateCallCostUsd("claude", "chat") <= estimateCallCostUsd("claude", "council"));
  });
});

describe("recordAgentCall + getDailyCostUsd", () => {
  it("ajoute des coûts incrémentalement", () => {
    assert.equal(getDailyCostUsd(), 0);
    recordAgentCall("claude", "pipeline");
    assert.ok(getDailyCostUsd() > 0);
    const after1 = getDailyCostUsd();
    recordAgentCall("claude", "pipeline");
    assert.ok(getDailyCostUsd() > after1);
  });

  it("upsert : 2 calls même (agent,kind) → count=2", () => {
    recordAgentCall("claude", "council");
    recordAgentCall("claude", "council");
    const row = db
      .prepare("SELECT count FROM daily_agent_calls WHERE agent = 'claude' AND kind = 'council'")
      .get() as { count: number };
    assert.equal(row.count, 2);
  });

  it("agents et kinds différents → lignes séparées", () => {
    recordAgentCall("claude", "pipeline");
    recordAgentCall("codex", "pipeline");
    recordAgentCall("claude", "council");
    const rows = db.prepare("SELECT * FROM daily_agent_calls").all() as unknown[];
    assert.equal(rows.length, 3);
  });
});

describe("assertWithinBudget", () => {
  it("OK si total + estimate <= budget", () => {
    process.env.BOBY_DAILY_BUDGET_USD = "1";
    assert.doesNotThrow(() => assertWithinBudget(0.1));
  });

  it("throw BudgetExceededError si dépasse", () => {
    process.env.BOBY_DAILY_BUDGET_USD = "0.10";
    recordAgentCall("claude", "pipeline"); // 0.05
    recordAgentCall("claude", "pipeline"); // 0.10 cumul
    assert.throws(
      () => assertWithinBudget(0.01),
      (err: unknown) => err instanceof BudgetExceededError,
    );
  });

  it("budgetRefusal : null sous le plafond, message une fois dépassé", () => {
    process.env.BOBY_DAILY_BUDGET_USD = "0.05";
    assert.equal(budgetRefusal(), null);
    recordAgentCall("claude", "pipeline");
    recordAgentCall("claude", "chat");
    assert.match(budgetRefusal() ?? "", /Budget quotidien dépassé/);
  });

  it("no-op si BOBY_DAILY_BUDGET_USD=0 (désactivé)", () => {
    process.env.BOBY_DAILY_BUDGET_USD = "0";
    recordAgentCall("codex", "pipeline");
    recordAgentCall("codex", "pipeline");
    recordAgentCall("codex", "pipeline");
    // Total > 0, mais cap=0 → no-op
    assert.doesNotThrow(() => assertWithinBudget(100));
  });

  it("le message d'erreur inclut le total + cap + estimate", () => {
    process.env.BOBY_DAILY_BUDGET_USD = "0.05";
    recordAgentCall("claude", "pipeline"); // 0.05 cumul
    try {
      assertWithinBudget(0.01);
      assert.fail("should have thrown");
    } catch (err) {
      assert.ok(err instanceof BudgetExceededError);
      const e = err as InstanceType<typeof BudgetExceededError>;
      assert.match(e.message, /0,05 \$/);
      assert.match(e.message, /0,01 \$/);
    }
  });
});

// Spec 007 — la boucle agentique enregistre sa dépense réelle (kind "agentic").
describe("spec 007 — kind agentic", () => {
  it("recordAgentCall('claude','agentic',usd) incrémente daily_agent_calls du montant réel", () => {
    recordAgentCall("claude", "agentic", 0.123);
    recordAgentCall("claude", "agentic", 0.2);
    const row = db
      .prepare("SELECT count, estimated_usd FROM daily_agent_calls WHERE agent = 'claude' AND kind = 'agentic'")
      .get() as { count: number; estimated_usd: number };
    assert.equal(row.count, 2);
    assert.ok(Math.abs(row.estimated_usd - 0.323) < 1e-9);
    assert.ok(Math.abs(getDailyCostUsd() - 0.323) < 1e-9, "la dépense agentique compte dans le budget quotidien");
  });

  it("estimation a priori agentic = 0 (le montant réel vient en 3e argument)", () => {
    for (const agent of ["claude", "codex", "gemini", "kimi"] as const) {
      assert.equal(estimateCallCostUsd(agent, "agentic"), 0);
    }
  });

  it("agentNameForModel : lignée de facturation déduite du modèle, inconnu → claude", () => {
    assert.equal(agentNameForModel("anthropic/claude-opus-5"), "claude");
    assert.equal(agentNameForModel("opus"), "claude");
    assert.equal(agentNameForModel("openai/gpt-5"), "codex");
    assert.equal(agentNameForModel("codex-cli"), "codex");
    assert.equal(agentNameForModel("google/gemini-3.5-pro"), "gemini");
    assert.equal(agentNameForModel("moonshot/kimi-k2"), "kimi");
    assert.equal(agentNameForModel("simulation:local"), "claude");
  });

  it("à 80 % du budget quotidien, seul le plus dépensier de deux runs simulés passe en steering", () => {
    process.env.BOBY_DAILY_BUDGET_USD = "5";
    recordAgentCall("claude", "agentic", 3.9); // 78 % déjà dépensés aujourd'hui
    const ledger = new RunCostLedger();
    ledger.note("gros", 1.2);
    ledger.note("petit", 0.1);
    const beatFor = (runKey: string) => ({
      iteration: 3,
      costUsd: ledger.isTopSpender(runKey) ? 1.2 : 0.1,
      maxCostUsd: 2,
      dailyCostUsd: getDailyCostUsd(),
      dailyBudgetUsd: getDailyBudgetUsd(),
      estimatedTurnUsd: 0.15, // 3,9 + 0,15 = 4,05 ≥ 0,8 × 5
      topSpender: ledger.isTopSpender(runKey),
      nowMs: 0,
    });
    const gros = new RunGuard().beat(beatFor("gros"), GUARD_DEFAULTS);
    const petit = new RunGuard().beat(beatFor("petit"), GUARD_DEFAULTS);
    assert.equal(gros.level, "steering");
    assert.deepEqual(gros.triggers, ["daily_budget"]);
    assert.equal(petit.level, "healthy");
    assert.deepEqual(petit.triggers, []);
  });
});

describe("getDailyBudgetBreakdown", () => {
  it("aggregate sur le jour courant", () => {
    process.env.BOBY_DAILY_BUDGET_USD = "5";
    recordAgentCall("claude", "pipeline");
    recordAgentCall("codex", "council");
    const b = getDailyBudgetBreakdown();
    assert.equal(b.budgetUsd, 5);
    assert.ok(b.totalUsd > 0);
    assert.equal(b.rows.length, 2);
  });

  it("vide → totalUsd=0, rows=[]", () => {
    const b = getDailyBudgetBreakdown();
    assert.equal(b.totalUsd, 0);
    assert.equal(b.rows.length, 0);
  });
});

describe("plafond réglé à l'écran (setting persistant)", () => {
  afterEach(() => { db.prepare("UPDATE settings SET value = '' WHERE key = 'billing.daily_budget_usd'").run(); });

  it("prime sur la variable d'environnement et est lu par le contrôle de budget", () => {
    process.env.BOBY_DAILY_BUDGET_USD = "5";
    assert.equal(setDailyBudgetUsd(0.05), 0.05);
    assert.equal(getDailyBudgetUsd(), 0.05);
    recordAgentCall("claude", "pipeline"); // 0.05
    assert.throws(() => assertWithinBudget(0.01), (e: unknown) => e instanceof BudgetExceededError && /0,05 \$/.test(e.message));
  });

  it("refuse une valeur invalide et garde l'environnement par défaut", () => {
    process.env.BOBY_DAILY_BUDGET_USD = "7";
    for (const bad of [0, -1, Number.NaN, Infinity, "3", null, 1e9]) assert.equal(setDailyBudgetUsd(bad), null);
    assert.equal(getDailyBudgetUsd(), 7);
  });
});
