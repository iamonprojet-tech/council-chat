# docs/runbook/ — Runbooks opérationnels

Procédures opérationnelles pour boby : déploiement, rollback, incident
response, maintenance. **Doit être actionnable, pas explicatif.**

## Conventions

- Un fichier = un runbook = une procédure exécutable.
- Nom kebab-case : `deploy-prod.md`, `rollback-failed-deploy.md`,
  `rotate-doppler-token.md`, `incident-llm-down.md`.
- Format :
  1. **Quand l'utiliser** (déclencheur).
  2. **Pré-requis** (accès, env, contexte).
  3. **Étapes numérotées** (commande + sortie attendue).
  4. **Validation** (comment savoir que c'est OK).
  5. **En cas d'échec** (rollback / escalade).

## Runbooks à venir (à écrire au fil)

- `deploy-tag.md` — release d'un tag vN.N.N en prod.
- `rotate-secrets.md` — rotation Doppler / Anthropic / OpenAI.
- `incident-asi-block.md` — comportement quand un garde-fou ASI bloque
  un workflow.
- `restore-from-backup.md` — restore SQLite + R2 audit chain.

## Lien avec memory `procedural/`

Un runbook est destiné aux **humains** (et agents qui doivent rendre
compte). Une mémoire `procedural` est destinée aux **agents** pour
auto-orchestration. Si les deux conviennent, écrire le runbook et faire
une mémoire procedural qui le référence en lien.
