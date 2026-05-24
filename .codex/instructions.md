# Instructions pour TOUS les agents IA (Claude Code, Codex CLI, agy, etc.) travaillant sur boby

## RÈGLE #1 — CAHIER DES CHARGES = SOURCE UNIQUE DE VÉRITÉ

**Avant TOUTE action dans ce repo**, lis le CDC :

```bash
cat ~/council-chat/docs/CDC_BOBY.md
```

Le CDC contient :
- Vision boby (OS IA personnel omni-capable)
- Architecture cible et décisions techniques validées
- Roadmap PR par PR avec tags (v0.79 → v0.92+)
- Journal chronologique de toutes les sessions
- Décisions Bibi à respecter absolument
- Contraintes safety (ASI01, GUARDRAILS.md, etc.)

## RÈGLE #2 — UPDATE CDC AVANT DE PARTIR

À la fin de chaque session (avant le tag/merge final), append au CDC :
- Ce qui a été livré (fichiers, endpoints, tests)
- Décisions prises pendant la session
- Limites identifiées / dette technique
- Prochaine étape suggérée

Commit auto (pas demander permission, c'est la règle Bibi).

## RÈGLE #3 — BRIEFS DISPONIBLES

Les briefs PR sont persistés dans `docs/briefs/` :
- PR-WIRE-5IA.md (v0.84.0)
- PR-MEM-V2.md (v0.85.0)
- PR-OMEGA-v2.md (v0.86 → v0.90, master)
- PR-MOBILE-DESKTOP.md (v0.91.0, futur)
- PR-DEVICE-AUDIT.md (v0.92.0, futur)

## RÈGLE #4 — STYLE BIBI (constitution non négociable)

- Zéro flatterie, zéro invention, zéro hedging, zéro laziness
- Vérification web obligatoire avant toute affirmation technique/version/produit
- Réponses directes, brutes, factuelles
- Single bloc copy-pasteable executable, jamais fichier downloader
- Brief Hermes pour multi-step > 5 min
- Français direct abrégé pour les messages avec Bibi
- Ne jamais modifier src/server/safety/* (ASI01 v0.79.0 verrou absolu)
- .env jamais indexé en memory, jamais commit, jamais exposé via terminal

## RÈGLE #5 — VÉRIFICATION SYSTÈME

Avant toute affirmation sur l'état d'un système (installé, configuré, opérationnel) :
1. Exécuter commande de vérification
2. Attendre sortie réelle
3. Raisonner sur la sortie
Sans sortie shell concrète → dire "non vérifié", jamais "rapporté" / "installé" / "configuré".

## CONFIDENTIALITÉ

Ne JAMAIS mentionner ou ré-injecter dans aucun output (briefs, recaps, fichiers) : litiges, grievances, avocats, procédures juridiques. Si évoqué par Bibi, rester dans la conv immédiate sans persister.

---
Maintenu à jour automatiquement par les agents IA. Version : v1.0 — 2026-05-24
