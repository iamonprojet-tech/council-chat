#!/usr/bin/env node
// L1.4 (frontier P1.x) — Vérifie EN LIVE que le slug du driver agentique
// (BOBY_AGENTIC_DRIVER_MODEL, défaut anthropic/claude-opus-4.8) répond HTTP 200
// sur OpenRouter ET supporte le function-calling natif (renvoie un tool_call).
//
// À exécuter AVANT de flipper agentic.loop.enabled=ON (décision Bibi). Cohérent
// avec la règle "vérifier le slug live" (cf. CDC + feedback_verify_full_catalog).
//
// Usage : node --env-file=.env scripts/check-agentic-driver.mjs
//   exit 0 = slug OK (200 + tool_calls) ; exit 1 = KO (à diagnostiquer).

const MODEL = process.env.BOBY_AGENTIC_DRIVER_MODEL || "anthropic/claude-opus-4.8";
const KEY = process.env.OPENROUTER_API_KEY || "";
const BASE = (process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1").replace(/\/$/, "");

if (!KEY) {
  console.error("✗ OPENROUTER_API_KEY absent (lance avec --env-file=.env).");
  process.exit(1);
}

// 1) Le slug existe-t-il dans le catalogue OpenRouter ? (catalogue COMPLET, pas tronqué)
async function checkCatalog() {
  const r = await fetch(`${BASE}/models`, { headers: { authorization: `Bearer ${KEY}` } });
  if (!r.ok) {
    console.error(`✗ GET /models → HTTP ${r.status}`);
    return { ok: false };
  }
  const j = await r.json();
  const ids = (j.data || []).map((m) => m.id);
  const exact = ids.includes(MODEL);
  const near = ids.filter((id) => id.includes("opus-4") || id.includes("opus/4"));
  console.log(`• catalogue OpenRouter : ${ids.length} modèles. slug "${MODEL}" présent = ${exact}`);
  if (!exact && near.length) console.log(`  variantes opus-4 dispo : ${near.join(", ")}`);
  return { ok: true, exact, near };
}

// 2) Function-calling natif : le modèle renvoie-t-il un tool_call ?
async function checkToolSupport() {
  const body = {
    model: MODEL,
    messages: [
      { role: "system", content: "Tu DOIS appeler l'outil fourni pour répondre. N'écris pas de texte." },
      { role: "user", content: "Quel temps fait-il à Paris ? Utilise l'outil." },
    ],
    tools: [
      {
        type: "function",
        function: {
          name: "get_weather",
          description: "Donne la météo d'une ville.",
          parameters: {
            type: "object",
            properties: { city: { type: "string", description: "Ville" } },
            required: ["city"],
            additionalProperties: false,
          },
        },
      },
    ],
    tool_choice: "auto",
    stream: false,
  };
  const t0 = Date.now();
  const r = await fetch(`${BASE}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${KEY}`,
      "content-type": "application/json",
      "HTTP-Referer": "https://github.com/iamonprojet-tech/council-chat",
      "X-Title": "boby agentic driver check",
    },
    body: JSON.stringify(body),
  });
  const ms = Date.now() - t0;
  if (!r.ok) {
    const txt = await r.text().catch(() => "");
    console.error(`✗ POST /chat/completions → HTTP ${r.status} (${ms}ms) : ${txt.slice(0, 300)}`);
    return false;
  }
  const j = await r.json();
  const msg = j?.choices?.[0]?.message;
  const calls = Array.isArray(msg?.tool_calls) ? msg.tool_calls : [];
  console.log(`• HTTP 200 (${ms}ms) · tool_calls renvoyés = ${calls.length}`);
  if (calls.length > 0) {
    console.log(`  → outil appelé : ${calls[0]?.function?.name} args=${calls[0]?.function?.arguments}`);
    return true;
  }
  console.error(`✗ aucun tool_call (le modèle a répondu en texte) — support function-calling douteux.`);
  console.error(`  contenu: ${(msg?.content || "").slice(0, 200)}`);
  return false;
}

console.log(`=== check-agentic-driver — slug "${MODEL}" ===`);
const cat = await checkCatalog();
const tools = await checkToolSupport();
if (tools) {
  console.log(`✓ DRIVER OK : ${MODEL} répond 200 + supporte les tools. Flip agentic.loop.enabled possible.`);
  process.exit(0);
} else {
  console.error(`✗ DRIVER KO : ${MODEL} — ne pas flipper. (catalogue exact=${cat.exact ?? "?"})`);
  process.exit(1);
}
