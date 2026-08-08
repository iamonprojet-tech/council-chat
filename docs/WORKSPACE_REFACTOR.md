# Boby Workspace — architecture V1

## Objectif

Transformer Council Chat en espace de travail multi-IA local, durable et sobre :
les modèles assistent la conception, le code, les revues, l'apprentissage et les
projets sans créer de facturation API cachée ni injecter l'historique complet à
chaque appel.

## Principes non négociables

1. **Abonnements et OAuth uniquement par défaut.** Claude, Codex, Gemini et Kimi
   passent par leurs CLI officielles déjà authentifiées. Les adaptateurs API à
   la demande ne sont pas instanciés par le registre du workspace.
2. **Modèles locaux explicites.** Ollama et boby-local n'apparaissent que si leur
   variable de configuration est présente. Leurs modules sont chargés
   paresseusement au premier usage réel.
3. **Contexte borné, archive intacte.** Le serveur conserve l'historique complet
   en base mais n'envoie qu'une fenêtre récente déterministe aux modèles. Le
   premier objectif utilisateur est réinjecté comme ancre lorsque des tours
   anciens sont omis.
4. **Validation avant action.** Allowlist, sandbox, kill switches, approbation
   humaine, journaux d'audit et revue croisée restent obligatoires.
5. **Aucun GPU de grande taille pour cette phase.** L'orchestration, la mémoire,
   la salle de classe, les données et les modèles proxy doivent être validés
   avant toute location de B200.

## Roster du workspace

| Connecteur | Authentification | Chargement |
|---|---|---|
| Claude | abonnement via `claude` | immédiat |
| Codex | abonnement ChatGPT via `codex` | immédiat |
| Gemini / Antigravity | compte Google via CLI | immédiat |
| Kimi | OAuth Kimi Code | immédiat, environnement filtré |
| boby-local | vLLM local | seulement si `BOBY_LOCAL_VLLM_URL` est défini |
| Ollama | runtime local | seulement si `BOBY_ENABLE_OLLAMA=1` ou `OLLAMA_MODEL` est défini |
| Mock | aucun | caché, tests seulement |

Les variables `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `KIMI_API_KEY` et
`MOONSHOT_API_KEY` ne sont pas transmises aux CLI du conseil.

## Context OS V1

Valeurs par défaut :

- 24 tours au maximum ;
- 48 000 caractères au maximum ;
- priorité aux échanges les plus récents ;
- messages surdimensionnés conservés en tête et en fin ;
- objectif initial conservé sous forme d'ancre ;
- aucune mutation de l'historique persistant.

Réglages optionnels :

```bash
BOBY_CONTEXT_MAX_TURNS=24
BOBY_CONTEXT_MAX_CHARS=48000
BOBY_CONTEXT_ANCHOR_CHARS=2000
BOBY_DEFAULT_CONNECTOR=claude
```

Cette V1 réduit les coûts et l'effet « lost in the middle ». Elle ne remplace
pas la future mémoire structurée : décisions, faits, preuves, risques et leçons
devront ensuite être compilés en context packs par projet.

## Interface principale

La navigation est recentrée sur :

- Conversations ;
- Projets ;
- Construction et exécutions ;
- Code ;
- Salle de classe ;
- Mémoire ;
- Réglages.

L'ancien tableau de modèles de projets est remplacé par le véritable
`ProjectWorkspace`. Le compositeur affiche les modes utiles et le conseil
principal sans commandes expérimentales ni indicateurs de coût API trompeurs.
Les agents internes comme le connecteur mock restent cachés, et la disponibilité
sépare désormais les IA configurées des IA réellement vérifiées par health-check.

## Sécurité des dépendances

Les dépendances transitives vulnérables sont contraintes vers les versions
corrigées signalées le 8 août 2026 :

- `brace-expansion` : correctifs appliqués aux séries majeures 1 à 5 ;
- `fast-uri` : 3.1.5 pour la série 3 et 4.1.2 pour la série 4 ;
- `hono` : 4.12.34 ;
- `nanoid` : 3.3.17 ;
- `undici` : 7.29.0 pour la série 7 ;
- alias E2B `undici8` : 8.9.0.

Le lockfile est régénéré et compatible avec `npm ci`. Le rapport
`docs/NPM_AUDIT_REPORT.md` indique **0 vulnérabilité npm audit**. Trivy,
Gitleaks et Semgrep restent actifs sans exclusion locale des alertes.

## Conditions avant fusion

```bash
npm run check
npm run test:all
npm run build
```

Puis, sur la machine où les abonnements sont connectés :

1. canari Claude ;
2. canari Codex ;
3. canari Gemini / Antigravity ;
4. canari Kimi ;
5. revue croisée d'une tâche réelle par au moins deux IA ;
6. vérification qu'aucune clé API n'est consommée ;
7. validation humaine avant fusion dans `main`.

La PR reste en brouillon tant que ces contrôles ne sont pas tous verts.
