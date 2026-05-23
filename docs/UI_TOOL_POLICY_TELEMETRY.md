# Boby — UI, Tool Policy & Telemetry (PR71)

## 1. UI Smoke E2E Tests
The smoke tests are defined in `ui_smoke.jsonl`. These tests cover critical user journeys.

### Running Tests
To run the tests in a headless environment (CI/VPS):
```bash
npx playwright test evals/ui_smoke.spec.ts --headed=false
```
The test runner reads `ui_smoke.jsonl` and executes the steps sequentially.

---

## 2. Telemetry Dashboard & CLI
The telemetry system logs every AI request to a SQLite database.

### Commands
- **Weekly Summary:** `boby telemetry weekly`
  Provides total calls, tokens, and costs for the last 5 weeks.
- **Per-IA Model Report:** `boby telemetry per-ia`
  Aggregates usage, latency, and costs by model.
- **Per-Mode Performance:** `boby telemetry per-mode`
  Shows average evaluation scores for each operation mode.

### SQL Schema
```sql
CREATE TABLE telemetry_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,         -- Timestamp (ISO8601)
    model TEXT,               -- AI Model name (claude-3, gpt-4, etc.)
    mode TEXT,                -- Operation mode (Direct, Debate, etc.)
    project_id TEXT,          -- Related project ID
    tokens_in INTEGER,        -- Input tokens
    tokens_out INTEGER,       -- Output tokens
    latency_ms INTEGER,       -- Request duration
    cost_usd REAL,            -- Calculated cost
    eval_score REAL,          -- Quality score (0.0 to 1.0)
    request_hash TEXT,        -- Deduplication/Trace hash
    error TEXT                -- Error message if failed
);
```

---

## 3. Drift Monitoring
The drift monitor detects degradation in model performance over time.

### How to interpret reports
- **Baseline (30d):** The average score over the last month.
- **Recent (7d):** The average score over the last week.
- **Drift %:** The relative change.
- **Alert:** Triggered if Drift > 10%.

Run `ts-node telemetry_setup/drift_monitor.ts` to see the current status.
Run `ts-node telemetry_setup/drift_monitor.ts snapshot` to record a new baseline.

---

## 4. Tool Policy
Security policies are tested against `tool_policy_cases.jsonl`.
- **Command Runner:** Only allows safe, read-only commands.
- **Path Resolution:** Prevents traversal and out-of-bounds access.
- **Memory Write:** Enforces mandatory metadata (source).
- **Patch Apply:** Restricts write operations to authorized directories.
