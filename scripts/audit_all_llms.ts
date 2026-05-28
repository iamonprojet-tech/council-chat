// Audit live des 10 LLM connectors. Send "ping" minimal, vérifie réponse.

import { ClaudeCliConnector } from "../src/server/connectors/claude-cli.ts";
import { CodexCliConnector } from "../src/server/connectors/codex-cli.ts";
import { GeminiCliConnector } from "../src/server/connectors/gemini-cli.ts";
import { KimiCliConnector } from "../src/server/connectors/kimi-cli.ts";
import { DeepSeekApiConnector } from "../src/server/connectors/deepseek_api.ts";
import { GrokApiConnector } from "../src/server/connectors/grok_api.ts";
import { MistralApiConnector } from "../src/server/connectors/mistral_api.ts";
import { QwenApiConnector } from "../src/server/connectors/qwen_api.ts";
import { LlamaApiConnector } from "../src/server/connectors/llama_api.ts";
import { GlmApiConnector } from "../src/server/connectors/glm_api.ts";
import type { Connector } from "../src/server/connectors/types.ts";

const connectors: Connector[] = [
  new ClaudeCliConnector(),
  new CodexCliConnector(),
  new GeminiCliConnector(),
  new KimiCliConnector(),
  new DeepSeekApiConnector(),
  new GrokApiConnector(),
  new MistralApiConnector(),
  new QwenApiConnector(),
  new LlamaApiConnector(),
  new GlmApiConnector(),
];

interface Result {
  id: string;
  name: string;
  status: "ok" | "fail" | "timeout";
  detail: string;
  duration_ms: number;
}

async function ping(c: Connector, timeoutMs = 30_000): Promise<Result> {
  const start = Date.now();
  const ctrl = new AbortController();
  const tmr = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const handle = await c.sendMessage({
      prompt: "Dis juste le mot ok et rien d'autre.",
      system: "",
      mode: "direct",
      history: [],
      signal: ctrl.signal,
    });
    let content = "";
    for await (const chunk of c.fetchReply(handle)) {
      if (chunk.delta) content += chunk.delta;
      if (content.length > 200) break;
    }
    clearTimeout(tmr);
    const reply = content.trim().slice(0, 80);
    if (reply.length === 0) {
      return {
        id: c.id,
        name: c.displayName,
        status: "fail",
        detail: "empty reply",
        duration_ms: Date.now() - start,
      };
    }
    return {
      id: c.id,
      name: c.displayName,
      status: "ok",
      detail: `reply="${reply}"`,
      duration_ms: Date.now() - start,
    };
  } catch (err) {
    clearTimeout(tmr);
    const msg = err instanceof Error ? err.message : String(err);
    return {
      id: c.id,
      name: c.displayName,
      status: ctrl.signal.aborted ? "timeout" : "fail",
      detail: msg.slice(0, 180),
      duration_ms: Date.now() - start,
    };
  }
}

// Run in parallel — limit budget by sending tiny prompts.
const results = await Promise.all(connectors.map((c) => ping(c, 25_000)));

console.log("\n=== AUDIT 10 LLM CONNECTORS — LIVE ===\n");
for (const r of results) {
  const icon = r.status === "ok" ? "✓" : r.status === "timeout" ? "⏱" : "✗";
  console.log(`${icon} ${r.id.padEnd(10)} ${r.name.padEnd(18)} ${String(r.duration_ms).padStart(6)}ms  ${r.detail}`);
}
const ok = results.filter((r) => r.status === "ok").length;
const fail = results.filter((r) => r.status !== "ok").length;
console.log(`\n${ok} ok · ${fail} fail/timeout · ${results.length} total\n`);
process.exit(fail > 0 ? 1 : 0);
