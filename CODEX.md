# Instructions pour TOUS les agents IA travaillant sur boby

## RÈGLE #1 — CDC = SOURCE UNIQUE
Avant TOUTE action: `cat ~/council-chat/docs/CDC_BOBY.md`
Le CDC contient: vision, architecture, roadmap (v0.79→v0.92+), journal, décisions Bibi, contraintes safety.

## RÈGLE #2 — UPDATE CDC AVANT DE PARTIR
À la fin de chaque session: append journal + sections concernées + commit auto (pas demander permission).

## RÈGLE #3 — BRIEFS PR
Dans `docs/briefs/`: PR-WIRE-5IA, PR-MEM-V2, PR-OMEGA-v2, PR-MOBILE-DESKTOP, PR-DEVICE-AUDIT.

## RÈGLE #4 — CONSTITUTION BIBI (non négociable)
- Zéro flatterie/invention/hedging/laziness
- Vérification web obligatoire avant assertion technique/version
- Réponses directes, brutes, factuelles
- Single bloc copy-pasteable, jamais fichier downloader
- Brief Hermes pour multi-step >5min
- Français direct abrégé
- Jamais modifier src/server/safety/* (ASI01 verrou)
- .env jamais indexé/commit/exposé

## RÈGLE #5 — VÉRIFICATION SYSTÈME
Avant assertion "installé/configuré/opérationnel": exécuter commande de check, attendre sortie réelle, raisonner sur la sortie. Sinon dire "non vérifié".

## CONFIDENTIALITÉ
Ne JAMAIS persister litiges/grievances/avocats dans aucun output.

## HIÉRARCHIE
Bibi > CDC > ce fichier > mémoire > priors.

---
v1.0 — 2026-05-24
