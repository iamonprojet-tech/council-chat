# Demande d'audit croisé — Codex

Council Chat est conçu par Claude Code. Conformément au workflow de délégation,
une revue contradictoire est demandée à **Codex**.

## Lancer l'audit

```bash
codex exec --sandbox read-only --skip-git-repo-check -C ~/council-chat "$(cat docs/CODEX_AUDIT_REQUEST.md)"
```

Si Codex n'est pas disponible, l'audit est marqué « Codex review unavailable »
et ce prompt reste à lancer manuellement.

## Prompt d'audit

Tu es un reviewer technique contradictoire. Audite le projet Council Chat
(cockpit local de chat multi-IA, MVP personnel, non commercial). Le code est
dans `src/server` (backend Node/TS, Fastify + WebSocket, `node:sqlite`) et
`src/web` (React + Vite).

Évalue et liste des problèmes concrets, classés par sévérité (bloquant / majeur
/ mineur), sur :

1. **Sécurité** — l'executor lance `claude`/`codex` sur des dossiers locaux :
   l'allowlist (`src/server/executor.ts`) est-elle contournable ? Injection
   d'arguments ? Le serveur n'écoute-t-il bien que sur `127.0.0.1` ? Secrets ?
2. **Robustesse** — gestion des erreurs des connecteurs, des timeouts, des
   processus zombies, des connexions WebSocket qui tombent.
3. **Architecture** — l'interface `Connector` est-elle saine ? Le découplage
   orchestrateur / connecteurs / executor tient-il ?
4. **Work order** — la validation (`src/server/workorder.ts`) est-elle
   suffisante avant exécution ? L'extraction JSON est-elle fiable ?
5. **Qualité produit** — cohérence de l'UX, états manquants, pièges pour
   l'utilisateur.

Pour chaque problème : fichier concerné, explication, correctif suggéré.
Sois direct et concret. Ne valide pas par politesse.
