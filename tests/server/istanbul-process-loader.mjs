import { readFileSync, writeFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { resolve } from "node:path";
import { after } from "node:test";
import { pathToFileURL } from "node:url";

import { createInstrumenter } from "istanbul-lib-instrument";

const filenames = [
  "scripts/check-runtime-drift.mjs",
  "scripts/rootless-build-test.mjs",
  "src/server/agentic/cli_driver.ts",
  "src/server/agentic/loop.ts",
  "src/server/agentic/tool_result_store.ts",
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
  "src/server/engine/verify_step.ts",
  "src/server/engine/workspace_context.ts",
  resolve(process.cwd(), "src/server/executor.ts"),
  "src/server/health/monitor.ts",
  "src/server/jobs/sandbox_lifecycle.ts",
  "src/server/projects/guards.ts",
  "src/server/mcp/external/routes.ts",
  "src/server/mcp/gateway/state.ts",
  "src/server/memory_v2/indexer.ts",
  "src/server/orchestrator.ts",
  "src/server/projects/lifecycle.ts",
  "src/server/projects/builds.ts",
  "src/server/projects/build_routes.ts",
  "src/server/projects/templates.ts",
  "src/server/projects/workspace.ts",
  "src/server/projects/workspace-sandbox.ts",
  "src/server/projects/workspace_identity.ts",
  "src/server/projects/verification_input.ts",
  "src/server/routes/terminal.ts",
  "src/server/sandbox/executor_cage.ts",
  "src/web/lib/agentic_approval_receipt.ts",
  "src/web/lib/api.ts",
  "src/web/lib/connector_selection.ts",
  "src/web/lib/pricing.ts",
].map((filename) => resolve(process.cwd(), filename));
const targets = new Map(filenames.map((filename) => [pathToFileURL(filename).href, filename]));
const gatewayUrl = pathToFileURL(resolve(process.cwd(), "src/server/mcp/gateway/gateway.ts")).href;
let gatewayLoaded = false;
const instrumenter = createInstrumenter({
  autoWrap: true,
  compact: false,
  esModules: true,
  preserveComments: true,
  produceSourceMap: false,
});

registerHooks({
  load(url, context, nextLoad) {
    if (url === gatewayUrl) gatewayLoaded = true;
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

// Ces suites s'exécutent sans le bootstrap applicatif qui ferme les adapters.
// Attendre leur vraie fermeture avant la sortie naturelle et le reçu de couverture.
after(async () => {
  if (!gatewayLoaded) return;
  const { getAdapter } = await import(gatewayUrl);
  const { closeAllFilesystemAdapters } = await import("../../src/server/mcp/gateway/state.ts");
  await closeAllFilesystemAdapters();
  await getAdapter("filesystem")?.dispose();
});

process.on("exit", () => {
  const reportPath = process.env.BOBY_ISTANBUL_CHILD_REPORT;
  if (reportPath) {
    writeFileSync(reportPath, JSON.stringify(globalThis.__coverage__ ?? {}) + "\n", { mode: 0o600 });
  }
});
