// Test live du connecteur Perplexity — appelle réellement l'API.
// Usage : npm run test:perplexity
//
// Lit la clé via le fallback automatique (env → Keychain). Si la clé
// est absente, le script affiche un message clair et exit 0 (pas
// d'erreur — c'est juste qu'il n'y a rien à tester).
//
// Ce script reste dans le périmètre AUDITÉ du connecteur Perplexity
// (security layer non bypassé — appel direct du connecteur).

import { PerplexityMCPServer } from "./perplexity.ts";

const QUESTIONS = [
  "En une phrase : quelle est la version stable la plus récente de Node.js en mai 2026 ?",
  "En une phrase : qui a remporté la Coupe d'Europe de football en 2024 ?",
  "En une phrase : quel est le dernier modèle Claude sorti par Anthropic en 2026 ?",
];

async function main(): Promise<void> {
  const server = new PerplexityMCPServer();
  const health = await server.healthCheck();
  if (!health.ok) {
    console.error(`❌ Perplexity non configuré : ${health.detail}`);
    console.error(`   Set ${health.expectedEnv ?? "PERPLEXITY_API_KEY"} ou ajoute la clé dans le Keychain.`);
    process.exit(0); // pas un échec — juste rien à tester
  }
  console.log(`✓ Clé Perplexity détectée — lancement de ${QUESTIONS.length} test(s)\n`);

  const results: Array<{ q: string; latencyMs: number; costUsd?: number; ok: boolean; preview: string }> = [];

  for (let i = 0; i < QUESTIONS.length; i++) {
    const q = QUESTIONS[i];
    console.log(`[${i + 1}/${QUESTIONS.length}] ${q}`);
    const r = await server.call("ask", { query: q, model: "sonar", maxTokens: 200 });
    if (r.ok) {
      const content = typeof r.content === "string" ? r.content : JSON.stringify(r.content);
      console.log(`  ✓ ${r.latencyMs}ms | $${(r.estimatedCostUsd ?? 0).toFixed(6)}`);
      console.log(`  ${content.slice(0, 200).replace(/\n/g, " ")}...`);
      results.push({
        q,
        latencyMs: r.latencyMs,
        costUsd: r.estimatedCostUsd,
        ok: true,
        preview: content.slice(0, 150),
      });
    } else {
      console.log(`  ✗ ERROR : ${r.error}`);
      results.push({ q, latencyMs: r.latencyMs, ok: false, preview: r.error ?? "" });
    }
    console.log();
  }

  // Synthèse
  const ok = results.filter((r) => r.ok);
  const totalCost = ok.reduce((s, r) => s + (r.costUsd ?? 0), 0);
  const latencies = ok.map((r) => r.latencyMs).sort((a, b) => a - b);
  const median = latencies.length > 0 ? latencies[Math.floor(latencies.length / 2)] : 0;

  console.log("=== Résultats ===");
  console.log(`Succès : ${ok.length}/${results.length}`);
  console.log(`Latence médiane : ${median}ms`);
  console.log(`Coût total : $${totalCost.toFixed(6)}`);
  console.log(`Coût moyen / appel : $${(totalCost / Math.max(ok.length, 1)).toFixed(6)}`);
  console.log(`Extrapolation 1000 appels : ~$${(totalCost / Math.max(ok.length, 1) * 1000).toFixed(2)}`);

  process.exit(ok.length === results.length ? 0 : 1);
}

main().catch((err) => {
  console.error("Test échoué :", err);
  process.exit(2);
});
