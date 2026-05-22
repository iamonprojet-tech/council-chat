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
  assertWithinBudget,
  estimateCallCostUsd,
  getDailyBudgetBreakdown,
  getDailyBudgetUsd,
  getDailyCostUsd,
  recordAgentCall,
} = await import("./budget.ts");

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
      assert.match(e.message, /0\.05/);
      assert.match(e.message, /0\.01/);
    }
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
