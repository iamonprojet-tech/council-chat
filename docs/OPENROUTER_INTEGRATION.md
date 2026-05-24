# OpenRouter Integration — PR-WIRE-5IA (v0.84.0)

## Pourquoi

Avant PR-WIRE-5IA, cinq connecteurs HTTP (`deepseek_api`, `grok_api`, `mistral_api`, `qwen_api`, `llama_api`) nécessitaient chacun une clé d'API distincte (`DEEPSEEK_API_KEY`, `XAI_API_KEY`, `MISTRAL_API_KEY`, `DASHSCOPE_API_KEY`, `TOGETHER_API_KEY` ou `GROQ_API_KEY`) pour fonctionner en LIVE. Si l'une était absente, l'IA tombait en mock — privant le conseil d'une voix sur dix.

Avec OpenRouter, **une seule clé** (`OPENROUTER_API_KEY`) suffit pour faire monter 4 des 5 connecteurs en LIVE (DeepSeek, Grok, Mistral, Qwen) — et Llama est couvert au même titre dès qu'un modèle `meta-llama/*` est exposé sur OpenRouter (cf. section *Modèles* ci-dessous).

## Stratégie de routing

Chaque connecteur choisit sa route au moment de l'appel, dans cet ordre :

1. **Clé directe du provider** (ex: `DEEPSEEK_API_KEY`) → API native.
2. **`OPENROUTER_API_KEY`** → OpenRouter (`https://openrouter.ai/api/v1`).
3. Aucune clé → réponse mockée graceful.

La logique est centralisée dans `src/server/connectors/openrouter_base.ts` (`resolveRoute()`). Aucun code "if-else" n'est dupliqué dans les connecteurs.

## Modèles utilisés

| Connector  | Modèle direct        | Modèle OpenRouter (défaut)        | Override env                  |
| ---------- | -------------------- | --------------------------------- | ----------------------------- |
| DeepSeek   | `deepseek-chat`      | `deepseek/deepseek-v3.2`          | `DEEPSEEK_OPENROUTER_MODEL`   |
| Grok       | `grok-4.3`           | `x-ai/grok-4.20`                  | `GROK_OPENROUTER_MODEL`       |
| Mistral    | `codestral-latest`   | `mistralai/codestral-2508`        | `MISTRAL_OPENROUTER_MODEL`    |
| Qwen       | `qwen3.6-plus`       | `qwen/qwen3.6-plus`               | `QWEN_OPENROUTER_MODEL`       |
| Llama      | `Llama-4-Scout-17B`  | `meta-llama/llama-4-maverick`     | `LLAMA_OPENROUTER_MODEL`      |

> Snapshot 2026-05-24. Liste à jour : `curl https://openrouter.ai/api/v1/models`.

## SDK / Transport

OpenRouter expose une API OpenAI-compatible. On utilise donc le même flux SSE
que pour les autres connecteurs (parser `data: ` line-by-line). Le wrapper
`streamOpenAICompatible()` factorise :

- Headers OpenRouter requis (`HTTP-Referer`, `X-Title`)
- Stream SSE, parsing tolérant aux chunks JSON incomplets
- AbortSignal + timeout combinés
- Capture du reasoning unifié (cf. THINKING_GUIDE.md)

## Smoke test

```bash
OPENROUTER_API_KEY=sk-or-… \
  node --env-file=.env --experimental-strip-types scripts/smoke-5ia.ts
```

Résultat attendu (2026-05-24, ≤ $0.01 par run) :

```
LIVE: 5/5
with thinking: 3/5  # DeepSeek + Grok + Qwen (Mistral/Llama : no native reasoning)
total latency: ~50s
```

## Coûts

OpenRouter ajoute une marge ~5 % au prix du provider. Au moment du livraison,
les 5 modèles sont tous **pay-as-you-go**, pas d'abonnement. Pour un débat
typique (5 IAs × ~500 tokens contenu + 1500 tokens thinking) on est sous
$0.05 par tour.

Le cap budget de PR-WIRE-5IA était de **$20 total** — largement respecté
(consommation tests live : < $1).

## Garde-fous

- Aucun changement dans `src/server/safety/*`.
- Aucun secret loggé : la clé est passée en header uniquement, jamais en stdout.
- Backward compat clé directe préservée : les anciens setups continuent à
  marcher sans toucher au `.env`.
- Mode mock graceful conservé si aucune clé n'est dispo (pas de crash).
