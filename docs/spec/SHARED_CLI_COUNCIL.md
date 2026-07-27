# Spec — Salon partagé Claude · Codex · Kimi

> Statut : proposé — 2026-07-27.
> Périmètre : chat multi-IA existant, connecteur Kimi CLI et sélection UI.
> `src/server/safety/` reste inchangé.

## 1. Objectif

Donner à Bibi un salon commun où Bibi, Claude, Codex et Kimi travaillent dans
la même conversation. Les trois IA doivent lire le même historique, pouvoir se
répondre avec des mentions et rester sous les limites déjà imposées au mode
`discussion`.

## 2. Comportement attendu

- Un bouton `Équipe Claude · Codex · Kimi` sélectionne exactement les trois
  connecteurs disponibles et bascule le chat en mode `discussion`.
- Le mode `discussion` existant reste la source unique du dialogue :
  historique partagé, tours équitables, mentions `@claude`, `@codex`,
  `@kimi`, limite de tours et arrêt utilisateur.
- Un connecteur absent ou désactivé est omis du preset. Le bouton n'invente
  jamais un participant indisponible.
- Les identifiants reçus par le serveur sont dédupliqués et bornés avant toute
  résolution de connecteur, afin qu'un client ne puisse pas multiplier les
  appels au même modèle.

## 3. Isolation Kimi

Kimi participe comme modèle de conversation, pas comme agent système :

- prompt transmis par stdin, jamais dans les arguments ;
- agent Kimi explicite avec `tools: []` et `subagents: {}` ;
- répertoires MCP et skills explicitement vides, refus si un plugin Kimi est
  installé et pourrait réintroduire un outil ;
- un seul step par tour, retries bornés, travail dans le répertoire temporaire ;
- télémétrie, auto-update et tâches planifiées désactivés pour le processus ;
- aucun MCP chargé explicitement par Boby ;
- timeout et destruction de l'arbre processus conservés.

Le compte et le modèle configurés dans le CLI officiel restent utilisés. Aucun
secret Kimi n'est copié dans le dépôt.

## 4. Hors périmètre

- Exécution autonome d'actions par Kimi.
- Nouveau protocole de messagerie entre fournisseurs.
- Modification de la détection ASI01 ou de `src/server/safety/`.
- Achat de crédits ou changement d'abonnement.

## 5. Critères d'acceptation

1. Tests rouges écrits avant l'implémentation.
2. Le preset retourne uniquement `claude`, `codex`, `kimi` disponibles.
3. Le serveur déduplique et borne les participants.
4. Le fichier agent Kimi interdit tous les outils et sous-agents.
5. Un appel Kimi réel répond sans tool call.
6. Un tour réel `discussion` avec les trois connecteurs termine sans fallback
   OpenRouter.
7. Typecheck, tests, build, pre-commit, Gitleaks et Semgrep sont verts.
8. Revue croisée Claude + Kimi sur le diff avant merge.

## 6. Déploiement et retour arrière

Livraison par PR depuis une branche isolée. Déploiement atomique du frontend
validé, redémarrage du service, santé locale et externe, puis canari du salon.
Retour arrière : revert du merge et redémarrage ; aucune migration de données.
