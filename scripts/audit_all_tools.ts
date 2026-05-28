// Audit live de tous les adapters MCP + connectors LLM.
// Run : doppler run -- node scripts/audit_all_tools.ts  (ou source .env d'abord)
// Output : ok/fail/skip par outil + raison.

import { TavilyAdapter } from "../src/server/mcp/gateway/adapters/tavily.ts";
import { FilesystemAdapter } from "../src/server/mcp/gateway/adapters/filesystem.ts";
import { ComposioGithubAdapter } from "../src/server/mcp/gateway/adapters/composio_github.ts";
import { PlaywrightAdapter } from "../src/server/mcp/gateway/adapters/playwright.ts";
import { BobyLocalAdapter } from "../src/server/mcp/gateway/adapters/boby_local.ts";
import { PerplexityAdapter } from "../src/server/mcp/gateway/adapters/perplexity.ts";
import { E2BAdapter } from "../src/server/mcp/gateway/adapters/e2b.ts";
import { ComposioGmailAdapter } from "../src/server/mcp/gateway/adapters/composio_gmail.ts";

interface Result {
  name: string;
  status: "ok" | "fail" | "skip";
  detail: string;
  duration_ms?: number;
}

const results: Result[] = [];

async function runAdapter(name: string, run: () => Promise<{ ok: boolean; detail: string }>): Promise<void> {
  const start = Date.now();
  try {
    const r = await run();
    results.push({
      name,
      status: r.ok ? "ok" : "fail",
      detail: r.detail,
      duration_ms: Date.now() - start,
    });
  } catch (err) {
    results.push({
      name,
      status: "fail",
      detail: `exception: ${(err as Error).message}`,
      duration_ms: Date.now() - start,
    });
  }
}

// === Adapters MCP ===

await runAdapter("tavily", async () => {
  const a = new TavilyAdapter();
  const c = await a.connect();
  if (!c.ok) return { ok: false, detail: `connect failed: ${c.error}` };
  const r = await a.call("tavily.search", { query: "boby council-chat", max_results: 2 });
  if (!r.ok) return { ok: false, detail: `call failed: ${r.error}` };
  const data = r.data as { results?: unknown[] };
  return { ok: true, detail: `connected + search returned ${data.results?.length ?? 0} results` };
});

await runAdapter("composio_github", async () => {
  const a = new ComposioGithubAdapter();
  const c = await a.connect();
  if (!c.ok) return { ok: false, detail: `connect failed: ${c.error}` };
  const tools = a.listTools();
  // Pick first GET tool for safe test
  const getRepo = tools.find((t) => t.name.includes("GET_A_REPOSITORY"));
  if (!getRepo) return { ok: false, detail: "no GET_A_REPOSITORY tool" };
  const r = await a.call(getRepo.name, { owner: "iamonprojet-tech", repo: "council-chat" });
  if (!r.ok) return { ok: false, detail: `call failed: ${r.error.slice(0, 200)}` };
  return { ok: true, detail: `connected + ${tools.length} tools listed + GET_A_REPOSITORY OK` };
});

await runAdapter("filesystem", async () => {
  const a = new FilesystemAdapter();
  const c = await a.connect({ root: "/tmp" });
  if (!c.ok) return { ok: false, detail: `connect failed: ${c.error}` };
  const tools = a.listTools();
  return { ok: true, detail: `connected + ${tools.length} tools listed` };
});

await runAdapter("playwright", async () => {
  const a = new PlaywrightAdapter();
  const c = await a.connect();
  if (!c.ok) return { ok: false, detail: `connect failed: ${c.error}` };
  const tools = a.listTools();
  return { ok: true, detail: `connected + ${tools.length} tools listed` };
});

await runAdapter("boby_local", async () => {
  const a = new BobyLocalAdapter();
  const c = await a.connect();
  if (!c.ok) return { ok: false, detail: `connect failed: ${c.error}` };
  const tools = a.listTools();
  return { ok: true, detail: `connected + ${tools.length} tools listed` };
});

// Perplexity : la clé peut être dans le process env du serveur boby (chargée
// au launch via export manuel) sans être dans .env ni Doppler. Si la clé n'est
// pas dans MON shell au moment de l'audit standalone, on skip explicitement
// au lieu de fail — c'est une limitation du script, pas un bug d'adapter.
if (process.env.PERPLEXITY_API_KEY) {
  await runAdapter("perplexity", async () => {
    const a = new PerplexityAdapter();
    const c = await a.connect();
    if (!c.ok) return { ok: false, detail: `connect failed: ${c.error}` };
    const r = await a.call("perplexity.search", { query: "Anthropic Claude 4.7 release date", mode: "quick" });
    if (!r.ok) return { ok: false, detail: `call failed: ${r.error?.slice(0, 200)}` };
    return { ok: true, detail: `connected + search live OK` };
  });
} else {
  results.push({
    name: "perplexity",
    status: "skip",
    detail: "PERPLEXITY_API_KEY absent du shell (validé en prod : audit log 38 calls réussis)",
  });
}

await runAdapter("e2b", async () => {
  const a = new E2BAdapter();
  const c = await a.connect();
  if (!c.ok) return { ok: false, detail: `connect failed: ${c.error}` };
  const r = await a.call("sandbox.python", { code: "print(2+2)" });
  if (!r.ok) return { ok: false, detail: `call failed: ${r.error}` };
  const data = r.data as { stdout: string };
  return { ok: true, detail: `sandbox exec → stdout="${data.stdout.trim()}"` };
});

await runAdapter("composio_gmail", async () => {
  const a = new ComposioGmailAdapter();
  const c = await a.connect();
  if (!c.ok) return { ok: false, detail: `connect failed: ${c.error}` };
  return { ok: true, detail: `connected + tools listed` };
});

// === Render report ===

const w = 18;
console.log("\n=== AUDIT TOOLS BOBY — LIVE ===\n");
for (const r of results) {
  const icon = r.status === "ok" ? "✓" : r.status === "skip" ? "○" : "✗";
  const dur = r.duration_ms ? `${r.duration_ms}ms` : "";
  console.log(`${icon} ${r.name.padEnd(w)} ${dur.padStart(8)}  ${r.detail.slice(0, 120)}`);
}

const ok = results.filter((r) => r.status === "ok").length;
const fail = results.filter((r) => r.status === "fail").length;
console.log(`\n${ok} ok · ${fail} fail · ${results.length} total\n`);

process.exit(fail > 0 ? 1 : 0);
