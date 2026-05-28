# CLAUDE.md — Instructions Claude Code (référence AGENTS.md + spécifique Claude)

@AGENTS.md

> **AGENTS.md** (à la racine) est la source de vérité unique cross-IA :
> conventions code, règles sécu, workflow avant "task complete", Conventional
> Commits, périmètres par dossier. **Lis-le en entier avant toute action.**
>
> Le présent fichier ajoute les règles **spécifiques Claude Code** au-dessus
> d'AGENTS.md, plus les règles **produit boby** (CDC, confidentialité).

---

## RÈGLE #1 — CDC = SOURCE UNIQUE DE VÉRITÉ PRODUIT

Avant TOUTE action dans ce repo, lis le CDC :

```bash
cat ~/council-chat/docs/CDC_BOBY.md
```

Le CDC contient :
- Vision boby (OS IA personnel omni-capable)
- Architecture cible et décisions techniques validées
- Roadmap PR par PR avec tags
- Journal chronologique de toutes les sessions
- Décisions Bibi à respecter absolument
- Contraintes safety (ASI01, GUARDRAILS.md)

## RÈGLE #2 — UPDATE CDC AVANT DE PARTIR

À la fin de chaque session (avant le tag/merge final), append au CDC :
- Livré (fichiers, endpoints, tests)
- Décisions prises pendant la session
- Limites / dette technique
- Prochaine étape suggérée

Commit auto, pas demander permission (règle Bibi).

## RÈGLE #3 — BRIEFS DISPONIBLES

Briefs PR persistés dans `docs/briefs/` (PR-WIRE-5IA, PR-MEM-V2,
PR-OMEGA-v2, PR-MOBILE-DESKTOP, PR-DEVICE-AUDIT, PR-ROCKET-25MAI, …).

## RÈGLE #4 — VÉRIFICATION SYSTÈME

Avant toute affirmation sur l'état d'un système (installé, configuré,
opérationnel) :

1. Exécuter commande de vérification
2. Attendre sortie réelle
3. Raisonner sur la sortie

Sans sortie shell concrète → dire "non vérifié", jamais "rapporté" /
"installé" / "configuré".

## RÈGLE #5 — CONFIDENTIALITÉ

Ne JAMAIS mentionner ni ré-injecter dans aucun output (briefs, recaps,
fichiers) : litiges, grievances, avocats, procédures juridiques. Si évoqué
par Bibi, rester dans la conv immédiate sans persister.

---

## Spécifique Claude Code

### Sélection de modèle

| Tâche                               | Modèle             |
|-------------------------------------|--------------------|
| Planning, architecture, audit       | `claude-opus-4-7`  |
| Exécution multi-fichiers, refactor  | `claude-sonnet-4-6`|
| Passes mécaniques (lint, renames)   | `claude-haiku-4-5` |

### Plugins activés

Marketplace `@claude-plugins-official` :

- `security-guidance` — garde-fous sécu intégrés au workflow
- `code-review` — review automatique de diff
- `feature-dev` — scaffolding feature avec spec + tests
- `commit-commands` — Conventional Commits assisté
- `sonatype-guide` — vérification deps tierces
- `frontend-design` — review patterns UI/a11y

Installation (à exécuter dans la session interactive) :

```text
/plugin marketplace add @claude-plugins-official
/plugin install security-guidance
/plugin install code-review
/plugin install feature-dev
/plugin install commit-commands
/plugin install sonatype-guide
/plugin install frontend-design
```

### Agent Teams

Activation : `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` (déjà dans
`.claude/settings.json`).

Agents disponibles (cf `.claude/agents/` si présent, sinon par défaut) :
explore (recherche read-only), plan (architecte), code-reviewer,
security-reviewer.

### Variables d'env attendues

- `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`
- `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318`
- `OTEL_SERVICE_NAME=boby-claude-code`
- `ANTHROPIC_API_KEY` (pour cross-review.sh et calls API directs)

### Permissions deny — voir `.claude/settings.json`

`.claude/settings.json` interdit en automatique : `rm -rf /*`, `rm -rf ~`,
`curl|sh`, `wget|sh`, fork bombs, `chmod 777`, `WebFetch` vers
`127.0.0.1` / `localhost` / `169.254.*`.

### Garde-fous sécu détaillés

Voir `.claude/claude-security-guidance.md` et `.claude/security-patterns.yaml`
pour les patterns regex bloqués (hardcoded_secret, dangerous_flag,
shell_injection, sql_injection_fstring, pii_at_info_log, dom_injection,
pickle_unsafe, eval_function).

---

Maintenu à jour automatiquement par les agents IA. Version : v2.0 —
2026-05-27 (post-bootstrap cross-IA prod).
