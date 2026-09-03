import { readFileSync, writeFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { createInstrumenter } from "istanbul-lib-instrument";

const filenames = [
  "scripts/rootless-build-test.mjs",
  "src/server/agentic/cli_driver.ts",
  "src/server/app.ts",
  "src/server/billing/usage.ts",
  "src/server/connectors/claude-cli.ts",
  "src/server/connectors/gemini-cli.ts",
  "src/server/connectors/grok_api.ts",
  "src/server/connectors/kimi-cli.ts",
  resolve(process.cwd(), "src/server/connectors/process.ts"),
  "src/server/connectors/registry.ts",
  "src/server/connectors_marketplace/routes.ts",
  "src/server/db.ts",
  "src/server/engine/plan_approval.ts",
  "src/server/engine/routes.ts",
  "src/server/engine/run_engine.ts",
  "src/server/engine/store.ts",
  "src/server/engine/workspace_context.ts",
  resolve(process.cwd(), "src/server/executor.ts"),
  "src/server/health/monitor.ts",
  "src/server/mcp/external/routes.ts",
  "src/server/mcp/gateway/state.ts",
  "src/server/memory_v2/indexer.ts",
  "src/server/orchestrator.ts",
  "src/server/projects/lifecycle.ts",
  "src/server/sandbox/executor_cage.ts",
  "src/web/lib/agentic_approval_receipt.ts",
  "src/web/lib/api.ts",
  "src/web/lib/connector_selection.ts",
  "src/web/lib/pricing.ts",
].map((filename) => resolve(process.cwd(), filename));
const targets = new Map(filenames.map((filename) => [pathToFileURL(filename).href, filename]));
const instrumenter = createInstrumenter({
  autoWrap: true,
  compact: false,
  esModules: true,
  preserveComments: true,
  produceSourceMap: false,
});

registerHooks({
  load(url, context, nextLoad) {
    const filename = targets.get(url);
    if (!filename) return nextLoad(url, context);
    const source = readFileSync(filename, "utf8");
    const javascript = stripTypeScriptTypes(source, { mode: "strip" });
    return {
      format: "module",
      shortCircuit: true,
      source: instrumenter.instrumentSync(javascript, filename),
    };
  },
});

process.on("exit", () => {
  const reportPath = process.env.BOBY_ISTANBUL_CHILD_REPORT;
  if (reportPath) {
    writeFileSync(reportPath, JSON.stringify(globalThis.__coverage__ ?? {}) + "\n", { mode: 0o600 });
  }
});
