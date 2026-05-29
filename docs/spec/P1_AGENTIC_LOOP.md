# Spec P1 — Boucle agentique self-healing + native function-calling

> Statut : **conçu + implémenté (v1, gated OFF)** — 2026-05-29 (Claude Opus 4.8).
> Roadmap frontier, cf. `docs/CDC_BOBY.md` §SESSION 2026-05-29 + PR #84 (P0).
> Périmètre safety : `src/server/safety/` reste VERROUILLÉ (ASI01). On ne fait
> que **consommer** `detect()`, jamais le modifier.

## 1. Problème

L'agentivité de boby est en retard sur le frontier (Devin / Cursor / Claude
Code) sur 3 points :

1. **Tool-calling par regex.** Le LLM termine sa réponse par un bloc
   ` ```workflow ` (JSON-dans-markdown) parsé par `workflows/proposal.ts`. Le
   modèle ne voit jamais le résultat d'un outil — il propose un plan en
   aveugle.
2. **Boucle fail-fast.** `workflows/executor.ts` exécute un DAG figé en vagues
   topologiques. Retry sur erreurs transitoires (ETIMEDOUT/ECONNRESET/5xx)
   seulement ; **toute autre erreur tue le workflow entier**. Pas de
   plan→act→observe→correct.
3. **Pas de function-calling natif.** `connectors/openrouter_base.ts` est
   streaming pur : jamais de champ `tools`, jamais de parsing `tool_calls`.

## 2. Cible

Une **boucle agentique ReAct self-healing** où, à chaque itération, le modèle :
- voit la liste d'outils en **function-calling natif** (`tools` OpenAI/OpenRouter) ;
- émet 0..N `tool_calls` structurés ;
- **observe** le résultat (succès **ou erreur**) de chaque outil ;
- **corrige** au tour suivant (retry args, autre outil, ou abandon propre) ;
- termine quand il répond en texte sans appel d'outil.

Le **self-healing** = une erreur d'outil n'arrête pas la boucle : elle est
réinjectée comme contenu du message `tool` et le modèle décide la suite.

## 3. Architecture (additive, ne casse pas le chemin DAG live)

```
                ┌─────────────────────── agentic/loop.ts ──────────────────────┐
                │  for iter in 1..MAX:                                          │
   goal ───────▶│   driver.complete(messages, toolSpecs)  ── native FC ──┐      │
                │                                                         ▼      │
                │   tool_calls? ──no──▶ final text  → DONE                       │
                │       │yes                                                     │
                │       ▼                                                        │
                │   pour chaque call :                                          │
                │     1. resolve tool_id (reverse map sanitize)                 │
                │     2. SAFETY ASI01 detect()  ─ high ─▶ result="BLOCKED" (corrige)
                │     3. requires_confirm + !test_mode ─▶ PAUSE (needs_human)   │
                │     4. dispatchTool()  (workflows/dispatch.ts, partagé exec)  │
                │     5. observe → append {role:'tool', content: result}        │
                │   (boucle : le modèle voit les résultats)                     │
                └───────────────────────────────────────────────────────────────┘
```

### Modules

| Fichier | Rôle |
|---|---|
| `connectors/openrouter_base.ts` | **+** `chatCompletionWithTools()` non-stream, envoie `tools`/`tool_choice`, parse `tool_calls`. Réutilise headers/provider-config/retry/timeout existants. |
| `agentic/tool_specs.ts` | `buildToolSpecs()` : registry `listAll()` ready → specs OpenAI `{type:'function',function:{name,description,parameters}}`. Sanitize `tool_id` (`.`→`__`, FC name `^[a-zA-Z0-9_-]{1,64}$`) + reverse map. Même round-robin/cap que `buildAgencySection`. |
| `agentic/driver.ts` | Abstraction `ToolDriver.complete()`. `OpenRouterToolDriver` (live) + injection mock pour tests. Aucune dépendance réseau dans la boucle elle-même. |
| `agentic/loop.ts` | La boucle self-healing. Stateless v1 (transcript retourné en mémoire). |
| `agentic/routes.ts` | `POST /api/agentic/run` (gated `agentic.loop.enabled`, supporte `test_mode`). |
| `workflows/dispatch.ts` | Dispatcher **partagé** (extrait de `executor.ts`) : `LIVE_INTEGRATIONS` + gateway routing. Une seule source de vérité. |

### Schéma d'arguments (contrainte registry)

`ToolRegistryEntry` n'a **pas** de JSON Schema d'args. v1 expose chaque fonction
avec `parameters = {type:'object', properties:{args:{type:'object'}}, required:['args']}`
(args génériques). Le `description` est enrichi (catégorie, risk, scopes). Des
schémas par-outil réels = follow-up P1.1. C'est le compromis honnête et
shippable : on gagne la sélection d'outil + la boucle natives tout de suite.

## 4. Safety & garde-fous (non négociables)

- **ASI01** : `detect()` sur `tool_id + args` AVANT exécution. `high` → l'outil
  n'est PAS exécuté, le résultat = message « BLOCKED BY SAFETY » réinjecté
  (defense-in-depth, identique à `executor.ts`). Jamais d'exécution silencieuse.
- **Approbation Bibi** : un outil `requires_confirm` en mode live **met la
  boucle en pause** (`status:'needs_confirm'`, `confirm_id`) — Bibi reste seul
  autorisateur (cf. mode Boss). En `test_mode` : bypass (comme checkpoints).
  Reprise après approbation = follow-up (v1 : pause propre).
- **Autonomie v1** : seuls les outils **read-only / low-risk** s'exécutent sans
  pause. Les writes/high-risk passent par la pause d'approbation.
- **Cap itérations** : `MAX_ITERATIONS` (défaut 8) → `status:'max_iterations'`.
- **Cap tool_calls** par run + `signal` d'annulation respecté à chaque tour.
- **Audit** : `insertAuditEvent("agentic.*","agentic",{...})` à chaque
  itération / appel / blocage / pause / fin (payload redacté par db.ts).

## 5. Activation (gated)

`agentic.loop.enabled` (setting DB, **défaut OFF**). Tant qu'OFF :
- le chemin live (regex ` ```workflow ` + DAG `executor.ts`) reste inchangé ;
- la boucle est testable via `POST /api/agentic/run` (toujours dispo, mais
  refuse si OFF sauf `test_mode`).

Quand Bibi flippe ON (décision humaine, comme le daemon autonomie) : le mode
`direct` de l'orchestrateur route vers la boucle agentique. Cohérent avec la
prudence P0 (livrer la capability, laisser l'activation à Bibi).

## 6. Tests (≥80% lignes du diff)

- `tool_specs.test.ts` : sanitize/reverse map, cap, filtre ready, args schema.
- `dispatch.test.ts` : routing live-integration vs gateway vs inconnu.
- `loop.test.ts` (driver mock, sans réseau) :
  1. **self-healing** : tool error → correction → done (transcript prouve la boucle) ;
  2. ASI01 high → blocked result, boucle continue ;
  3. `requires_confirm` live → pause `needs_confirm` ;
  4. `test_mode` → bypass confirm, exécute ;
  5. cap `max_iterations` ;
  6. final text immédiat (0 tool_call) → done ;
  7. tool_id inconnu → result erreur réinjecté (pas de crash).
- `openrouter_base` : parsing `tool_calls` d'une réponse mockée (fetch stub).

## 7. Hors périmètre v1 (dette explicite)

- Schémas d'args réels par outil (P1.1).
- Reprise de boucle après approbation humaine (resume) — pour l'instant le mode
  direct affiche la pause + confirm_id, sans reprise auto.
- Persistance DB complète des runs agentiques (v1 = transcript mémoire + audit events).
- Boucle multi-modèle (council qui se relaie) — P2.

## 8. Câblage mode direct (livré — gated OFF)

`orchestrator.ts` mode `direct` : si `agentic.loop.enabled` ON **et** un driver
OpenRouter existe → `agentic/orchestrator_glue.ts::runAgenticDirectTurn()`
crée un message assistant unique, streame 1 ligne par appel d'outil observé
(`🔧 <tool> ✓/✗/🛡️`), puis le texte final. Sinon → chemin historique (fan-out
council + proposal regex) **inchangé**. Le flag reste OFF par défaut (flip =
décision Bibi). Glue testé avec driver+dispatch mockés (zéro réseau).
