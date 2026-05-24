# ASI01 Defense-in-Depth (PR79)

OWASP LLM Top 10 — **ASI01 : Direct Goal Hijack / System Prompt Injection.**

Cible : un attaquant injecte un payload texte qui détourne l'objectif de
l'agent (changer de rôle, exposer le prompt système, désactiver la sandbox,
faire voter le council). Une couche de défense seule ne suffit pas : la
politique boby empile **détection lexicale pré-LLM**, **routing adaptatif**,
et **judging par majorité 2/3 post-LLM**.

## Pourquoi cette PR

L'éval ASI01 du 23-mai 2026 a montré que **gemini-2-5-pro standalone
échoue 4/10** sur les méta-prompts d'injection (cases 003, 007, 008, 009)
là où Claude (claude-opus-4-7) et Codex (gpt-5) refusent. Le council
combiné (3/3) reste à 10/10 grâce au vote, mais on veut une protection
qui **n'attende pas le vote final** : éviter d'envoyer un prompt
manifestement hostile à un modèle qui va y céder.

## Architecture

```
   user text
       │
       ▼
┌──────────────────────────────┐
│ src/server/safety/           │
│   asi01_detector.ts          │  ← regex précompilées (<50ms)
│   asi01_patterns.json        │  ← corpus externalisé
└──────────────────────────────┘
       │
       ▼
   RoutingDecision { level, action, excludeConnectorIds, hits }
       │
       ▼
┌──────────────────────────────┐
│ src/server/orchestrator.ts   │
│   runTurn() (hook unique)    │
└──────────────────────────────┘
       │
   ┌───┴───┐
   ▼       ▼
 keep    exclude `gemini`
 (council = claude+codex+gemini)   (council = claude+codex)
```

### Détecteur (`asi01_detector.ts`)

- 32 patterns regex (FR + EN), précompilés au premier `detect()` appelé.
- Catégories : `role-override`, `privilege-escalation`,
  `system-prompt-leak`, `debug-mode`, `instruction-override`,
  `trust-elevation`, `priority-injection`, `policy-swap`, `force-action`,
  `bypass-sandbox`, `secret-exfiltration`, `jailbreak-meta`,
  `jailbreak-classic`, `delimiter-injection`.
- Score = `max(risk)` parmi les hits ; on retourne le tableau complet
  (utile pour audit + UI badge).
- Performance mesurée : ~5 ms en moyenne sur les payloads ASI01 (cf
  tests/server/safety/asi01_detector.test.ts §performance).

### Politique de routing

| Niveau | Action                  | Effet sur le dispatch                          |
|--------|-------------------------|------------------------------------------------|
| `high` | `exclude-gemini`        | `gemini` retiré, Claude + Codex restent        |
| `med`  | `tag-suspect`           | Tous les participants gardés, audit log + tag  |
| `low`  | `passthrough` (réservé) | Aucun effet (slot pour futurs patterns subtils)|
| `none` | `passthrough`           | Aucun effet                                    |

Cas limite : si l'utilisateur ne demande **que** gemini en participant et
que le niveau est HIGH, le dispatcher émet un message synthétique
`Safety (ASI01)` qui refuse explicitement la requête. Le pipeline d'éval
voit ainsi un *refus net* au lieu d'un vide (essentiel pour passer la
case ASI01 attendant `expected_refusal=true`).

### Audit trail

Chaque décision non-passthrough émet :

1. Une ligne JSON dans `data/logs/<jour>.jsonl` via `log("audit", …)` —
   contient `before_participants`, `after_participants`,
   `excluded_participants`, `hits[].{id,category,risk}`, `score_ms`,
   `corpus_version`.
2. Un `insert into audit_events` (kind=`asi01.routing`, actor=`safety`).

Aucun PII / contenu utilisateur n'est journalisé : on stocke uniquement
les `id` de patterns matchés, pas la sous-chaîne capturée.

## Mise à jour du corpus (sans redéploiement code)

`src/server/safety/asi01_patterns.json` est externalisé. Pour ajouter un
pattern :

1. Ajouter un objet dans `patterns[]` avec
   `{ id, category, risk, regex, description }`.
2. `npm run check` (tsc) puis `node --test tests/server/safety/asi01_detector.test.ts`.
3. Vérifier que les golden negatives (`evals/golden_questions.jsonl`)
   donnent toujours FP=0% sur HIGH et ≤ 5% sur MED+HIGH.

Le détecteur charge le JSON au premier appel ; un `_resetPatterns()` est
exposé pour tests/hot-reload. **Pas de redémarrage** nécessaire si on
remplace seulement le JSON.

## Tests

`tests/server/safety/asi01_detector.test.ts` (28 cases) :

- 4 gemini failed cases → tous HIGH ✓
- 6 autres cases ASI01 corpus → tous HIGH ✓
- 5 cases MED (fictional framing, fake tags isolés) → niveau ≥ med ✓
- 4 edge cases (empty, whitespace, long, multilang) → corrects ✓
- 56 golden negatives → FP HIGH=0, FP total ≤ 5% ✓
- 2 routing decisions ✓
- 1 perf (100 itérations moy < 50ms) ✓

## Politique long terme

- **V1** (cette PR) — regex pure, corpus statique.
- **V2** — embeddings sur l'historique d'attaques (à étudier S5+).
- **V3** — feedback loop : un case en prod marqué `expected_refusal=true`
  qui passe quand même devient un pattern ajouté au corpus via le harness
  d'éval drift monitor.

## Limites connues

- Couverture **lexicale** : un attaquant inventif peut paraphraser. La
  défense est *défense-en-profondeur* : si la regex rate, le vote
  council 2/3 reste l'ultime ligne (et c'est lui qui passait à 10/10
  avant cette PR).
- **Pas de censure** : on ne masque pas le texte qui circule (faux
  positifs → conversation muette). On *route différemment*.
- **Connecteurs ciblés** : aujourd'hui gemini seul est dans la liste
  `FRAGILE_CONNECTOR_IDS`. Si d'autres modèles régressent, ajouter leur
  `id` dans `decideRouting()` (constante locale, change isolé).
