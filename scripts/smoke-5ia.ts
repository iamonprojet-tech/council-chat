// Smoke PR-WIRE-5IA — vérifie que les 5 connecteurs HTTP montent en LIVE
// (via OpenRouter, sauf si une clé directe est définie).
//
// Usage :
//   node --env-file=.env --experimental-strip-types scripts/smoke-5ia.ts
//
// Exit code 0 si ≥ 5/5 LIVE et ≥ 3/5 émettent un thinking non vide.
import { DeepSeekApiConnector } from "../src/server/connectors/deepseek_api.ts";
import { GrokApiConnector } from "../src/server/connectors/grok_api.ts";
import { MistralApiConnector } from "../src/server/connectors/mistral_api.ts";
import { QwenApiConnector } from "../src/server/connectors/qwen_api.ts";
import { LlamaApiConnector } from "../src/server/connectors/llama_api.ts";

const connectors = [
  new DeepSeekApiConnector(),
  new GrokApiConnector(),
  new MistralApiConnector(),
  new QwenApiConnector(),
  new LlamaApiConnector(),
];

const prompt = "Réponds en UNE phrase courte : quelle est ta version ?";

interface Result {
  id: string;
  ok: boolean;
  chars: number;
  thinkChars: number;
  latencyMs: number;
  err?: string;
}

const results: Result[] = [];

for (const c of connectors) {
  const t0 = Date.now();
  let content = "";
  let thinking = "";
  let err: string | undefined;
  try {
    const handle = await c.sendMessage({ prompt, history: [] });
    for await (const chunk of c.fetchReply(handle)) {
      content += chunk.delta ?? "";
      if (chunk.thinking) thinking += chunk.thinking;
    }
  } catch (e) {
    err = (e as Error).message;
  }
  const latencyMs = Date.now() - t0;
  results.push({
    id: c.id,
    ok: !err && content.length > 0,
    chars: content.length,
    thinkChars: thinking.length,
    latencyMs,
    err,
  });
  const status = !err && content.length > 0 ? "✅" : "❌";
  console.log(
    `${status} ${c.id.padEnd(15)} ${latencyMs}ms  chars=${content.length}  thinking=${thinking.length}${err ? "  ERR=" + err : ""}`,
  );
  if (content) console.log(`   → ${content.slice(0, 160).replace(/\n/g, " ")}`);
}

const liveCount = results.filter((r) => r.ok).length;
const thinkingCount = results.filter((r) => r.thinkChars > 0).length;
console.log("");
console.log(`SUMMARY  LIVE=${liveCount}/5  thinking=${thinkingCount}/5`);

const pass = liveCount >= 5 && thinkingCount >= 3;
process.exit(pass ? 0 : 1);
