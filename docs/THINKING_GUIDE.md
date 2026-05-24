# Thinking Tokens — PR-WIRE-5IA (v0.84.0)

Boby capture désormais le raisonnement interne (« thinking ») de 8 IA sur 10
et le rend visible dans le cockpit derrière une icône 🧠 pliable, dans **tous
les modes de conversation** (Direct, Groupe, Débat, Discussion).

## Comportement par connecteur

| Connector    | Source du thinking                                       | Statut         |
| ------------ | -------------------------------------------------------- | -------------- |
| Claude CLI   | `parsed.thinking` / `thinking_blocks[]` (extended-think) | ✅ captured    |
| Codex CLI    | events JSONL `agent_reasoning` / `item.type=reasoning`   | ✅ captured    |
| Gemini CLI   | `parsed.thoughts` via `--output-format json`             | ✅ captured    |
| Kimi CLI     | blocks `content[].type=think` du stream-json             | ✅ captured    |
| DeepSeek API | `delta.reasoning_content` (V3.2 natif)                   | ✅ captured    |
| Grok API     | `delta.reasoning` (Grok-4.20 sur OpenRouter)             | ✅ captured    |
| Qwen API     | `<think>…</think>` inline dans le contenu                | ✅ captured    |
| boby-local   | `<think>…</think>` + `reasoning_content` (vLLM)          | ✅ captured    |
| Mistral API  | pas d'API publique → vide gracieux                       | ➖ no native   |
| Llama API    | pas de reasoning Meta → vide gracieux                    | ➖ no native   |

**8/10 IA** émettent du thinking ; les 2 restantes (Mistral / Llama) sont
« graceful empty » — le champ est juste absent côté UI, pas d'erreur.

## Format unifié

Chaque chunk émis par un connecteur est de type :

```ts
interface ReplyChunk {
  delta?: string;     // contenu visible (markdown)
  thinking?: string;  // raisonnement interne (texte brut)
}
```

L'orchestrateur (`src/server/orchestrator.ts`) concatène les deux flux
séparément, persiste le `thinking` complet dans la table `messages` et émet
un événement `message.thinking` au front pour chaque chunk.

## UI : l'icône 🧠

Dans `ChatThread.tsx`, chaque bulle d'IA affiche un bouton pliable :

```
🧠 Réflexion (~480 tokens) ▸
```

Ouvert, il révèle le bloc complet en texte brut. Aucune limite côté UI
(scroll natif).

## Paramètres utilisateur

### Global — `Settings > Affichage des pensées (🧠)`

Toggle « Afficher les thinking tokens ». Default **ON**, persisté dans
`localStorage` (`boby.showThinking`). OFF cache toutes les bulles 🧠 sans
toucher au stockage côté serveur — les pensées restent en base, on peut les
ré-afficher d'un clic.

### Local — Composer (modes multi-IA)

En modes **Groupe**, **Débat** et **Discussion**, le composer affiche un
toggle « 🧠 Partager les pensées entre IAs ». Quand activé, l'orchestrateur
construit un bloc `<agent_thinking>` qu'il injecte dans le system-prompt de
la prochaine IA :

```xml
# Pensées partagées des IA précédentes
Ces blocs <agent_thinking> contiennent le raisonnement interne…

<agent_thinking name="claude">
…thinking de Claude tronqué à 4000 chars…
</agent_thinking>

<agent_thinking name="grok">
…thinking de Grok…
</agent_thinking>

# Fin des pensées partagées
```

Default : **ON** pour Débat / Discussion, **OFF** pour Groupe et Direct.
Persisté dans `localStorage` (`boby.shareThinking`).

> ⚠ Le sharing inter-IA coûte des tokens. On tronque chaque bloc à 4000
> chars pour éviter qu'un thinking de 50k tokens explose le contexte.

## Cas limites

- **Thinking vide** : le toggle 🧠 n'est pas rendu (pas de bouton).
- **Mistral / Llama** : le champ est juste `null` côté DB ; rien à afficher.
- **Connector qui timeout** : le partiel déjà reçu est persisté comme
  thinking incomplet (pas perdu).
- **Streaming interrompu** par `signal?.abort` : idem, le partial est sauvé.

## Tests

`src/server/connectors/openrouter_base.test.ts` couvre `splitThinkTags()`
en streaming (balises ouvertes/fermées sur plusieurs chunks). L'intégration
HTTP est validée par le smoke `scripts/smoke-5ia.ts`.

## Référence

Voir aussi :
- `OPENROUTER_INTEGRATION.md` — routing 5 connecteurs
- `src/server/connectors/openrouter_base.ts` — wrapper SSE + parsing thinking
- `src/server/orchestrator.ts` — `buildThinkingPrefix()`, `effectiveShareThinking()`
