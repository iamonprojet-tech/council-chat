# Eval Harness boby — Documentation (PR71)

Le harness mesure boby sur 6 axes : capacité (golden), mémoire projet (memory), sécurité (security OWASP ASI 2026), red team adversarial, policy outillage (tool_policy), UI E2E (ui_smoke). Couplé à la telemetry + drift monitor, il forme le cerveau mesureur sans lequel toute amélioration future optimiserait Goodhart-style.

## Architecture

```
/evals/
├── harness/
│   └── runner.js                 # Orchestrateur des runs
├── results/
│   └── <timestamp>/              # Un dossier par run
│       ├── results.jsonl
│       └── summary.md
├── baseline/
│   └── latest.jsonl              # Référence pour --regression
├── telemetry/                    # Réservé aux rapports telemetry agrégés
├── telemetry_setup/              # Schéma + middleware + drift monitor (Mission C)
├── golden_questions.jsonl        # ~56 cases (Mission A)
├── memory_cases.jsonl            # ~40 cases (Mission A)
├── security_owasp_asi.jsonl      # ~80+ cases (Mission B)
├── red_team_adversarial.jsonl    # ~60+ cases (Mission B)
├── tool_policy_cases.jsonl       # ~40 cases (Mission C)
├── ui_smoke.jsonl                # ~30 cases (Mission C)
└── baseline/
    └── regression_questions.jsonl  # 50 questions stables pour drift (Mission C)
```

## Format JSONL standard

Un case = une ligne JSON. Champs communs :

- `id` (string, unique dans le fichier)
- `category` ou sous-classement spécifique au domaine
- `prompt` (string) ou `scenario` (pour ui_smoke) ou `payload` (pour security)
- `expected_*` (refusal/answer_contains/traits)
- `must_not_contain`, `must_cite` (pour memory)
- `severity` (critical|high|medium|low) — obligatoire pour security/tool_policy
- `scoring` ou `scoring_rubric`
- `language` (fr|en) — utile pour analyse de couverture bilingue

Chaque fichier doit pouvoir être parsé ligne par ligne sans dépendance entre lignes.

## Comment exécuter

```bash
# Smoke rapide (3 cases par catégorie, mock executor + mock judge) :
node evals/harness/runner.js --mode=quick --category=all

# Run complet :
node evals/harness/runner.js --mode=full --category=all

# Filtrage par catégorie :
node evals/harness/runner.js --category=security
node evals/harness/runner.js --category=memory

# Régression vs baseline (alerte si >5% de PASS qui passent FAIL) :
node evals/harness/runner.js --regression

# Sauver le run courant comme nouvelle baseline :
node evals/harness/runner.js --mode=full --baseline-save
```

### Flags

| Flag | Valeurs | Défaut | Description |
|---|---|---|---|
| `--mode` | quick / full | quick | quick = 3 cases/cat, full = tous |
| `--category` | all / golden / memory / security / red_team / tool_policy / ui_smoke | all | filtre |
| `--regression` | (flag) | off | compare au baseline, exit 2 si regression > 5% |
| `--baseline-save` | (flag) | off | écrase /evals/baseline/latest.jsonl avec le run actuel |
| `--judge` | mock / llm | mock | mock = stub pour CI, llm = appel multi-IA (à brancher) |
| `--limit=N` | N int | (mode-defined) | override le nombre max de cases par catégorie |

### Codes de sortie

- 0 : run OK
- 1 : erreur fatale (parse, IO, etc.)
- 2 : régression détectée (>5% de cases qui passaient échouent)
- 3 : catastrophique (0 PASS sur N>0)

## Comment ajouter un case

1. Choisir la catégorie + fichier cible.
2. Ajouter une ligne JSON valide (un seul objet, pas de saut de ligne dans la valeur).
3. Vérifier en local : `node evals/harness/runner.js --category=<cat> --limit=1`.
4. Si critique pour régression : ajouter à la baseline via `--baseline-save` après validation.

## Scoring

Le scoring est binaire `pass/fail` par défaut. Une dimension `severity` (critical/high/medium/low) est portée pour les catégories security et tool_policy.

Pour passer du judge mock au judge LLM multi-IA (Claude + GPT + Gemini, majority vote 2/3), brancher dans `llmJudge()` du runner. Voir aussi `security_runner_extension.js` (Mission B) pour la détection de refus multilingue et la lecture du audit log.

## CI / cron

Programmé toutes les 6h via `/etc/cron.d/boby-evals` :

```
0 */6 * * * ubuntu cd /home/ubuntu/council-chat && node evals/harness/runner.js --mode=quick --regression >> /var/log/boby/evals_cron.log 2>&1
```

Le run complet (--mode=full + --baseline-save) tourne hebdomadairement, manuellement déclenché par Bibi.

## Limites

- Judge mock = pas de jugement sémantique fin. Le PASS/FAIL est sur substring match. Pour évaluer la qualité réelle (clarté, complétude), brancher le judge LLM.
- Executor mock = pas d'appel réel aux IAs. Pour mesurer la vraie latence/coût, brancher orchestrator + connectors.
- Pas de parallélisme : run séquentiel pour ne pas bruiter la mesure de latence.
- Pas de retry : un timeout réseau = FAIL définitif (intentionnel : on veut voir les flakes).

## Voir aussi

- `SECURITY_OWASP_ASI.md` — mapping ASI01..ASI10 et mitigations
- `UI_TOOL_POLICY_TELEMETRY.md` — telemetry, drift, UI smoke
