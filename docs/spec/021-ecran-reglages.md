# 021 — Écran « Fonctions » : activer les réglages cachés

- **Statut** : draft (spec et code dans la même PR, mandat Bibi « oui corrige tous »)
- **Auteur** : Claude (mandat Bibi, session du 13 octobre 2026)
- **Date** : 2026-10-13
- **Lien PR** : <à remplir au merge>
- **Supersedes** : —

---

## Goal

Bibi (ou un client non technicien) allume ou éteint, depuis Réglages, les fonctions de boby
qui ne se pilotaient jusqu'ici qu'en base SQLite ou par API, avec pour chacune un nom simple,
une phrase d'explication, son état, et une confirmation pour celles qui sont à risque.

## Non-goals

- Aucune valeur par défaut changée : tout reste OFF tant que Bibi n'allume pas.
- Pas d'écriture de clé arbitraire : la route ne connaît qu'une liste fermée de 18 clés.
- Pas de réglages numériques (seuils du garde-fou, plafonds $, membres du conseil rapide) :
  interrupteurs booléens seulement. `POST /api/settings/guard` et
  `POST /api/cli-hooks/settings` restent en place.
- Pas de redémarrage automatique : l'écran dit quand il en faut un.
- Hors périmètre : `autonomy.halt` (kill switch), push des questions, budget, palette ⌘K,
  `.env.example` (traités en parallèle) ; réglages déjà dotés d'un écran (`routines.enabled`,
  `ask_human.*`, `skills.*`, `push.triggers.enabled`) ; `src/server/safety/` intouché.

## Constraints

- **Sécurité** : derrière l'auth de session globale (`/api/*`, `app.ts`) et le contrôle
  d'origine. Corps strict `{ key, value, confirm? }` : champ inconnu, clé hors liste, valeur
  non booléenne → 400 sans écriture ni audit. Les six réglages « avancés » exigent
  `confirm: true` côté serveur (pas seulement dans l'interface).
- **Audit** : chaque changement effectif écrit `settings.features` avec
  `{ key, before, after, session }` (`session` = empreinte `auditSid`, jamais le cookie),
  acteur `user`. Un POST sans changement ne réécrit rien et n'audite rien.
- **Cohérence** : l'état affiché est lu par la fonction que le code utilise vraiment
  (`isEngineEnabled`, `isDaemonEnabled`, `getGuardSettings().hard_stop`, …) ; l'écriture
  stocke `"true"`/`"false"`, accepté par tous les lecteurs.
- **Chirurgie** : un module serveur `src/server/features/` (catalogue + route), une
  fonction `isDaemonRunning()` dans `autonomy/daemon.ts`, un composant web
  `FeatureSettings.tsx` monté dans `SettingsPanel`, une lib pure `web/lib/feature_settings.ts`.
- **Dépendances réelles** (revue Codex) : « Projets depuis Telegram » lançait le moteur sans
  vérifier `engine.enabled` ; `telegram/conversational.ts` exige désormais les deux, comme
  l'écran l'annonce. `useDrawerFocus` laisse Échap et Tab à une modale ouverte dans le tiroir
  (sinon Échap sur la confirmation fermait tout le tiroir).

## Réglages exposés

| Clé | Nom affiché | Groupe | Note |
|---|---|---|---|
| `council.fast_pool.enabled` | Conseil rapide | Essentiel | |
| `council.chatham_house.enabled` | Débat anonyme | Essentiel | |
| `brain.router.enabled` | Aiguillage par IA | Essentiel | |
| `answer.search_grounding.enabled` | Recherche web avant de répondre | Essentiel | |
| `engine.plan_approval.enabled` | Valider le plan avant d'agir | Essentiel | dépend de `engine.enabled` |
| `engine.telegram.enabled` | Projets depuis Telegram | Essentiel | dépend de `engine.enabled` |
| `cli_hooks.enabled` | Suivi en direct de Claude Code et Codex | Essentiel | |
| `workorder.policy.enabled` | Avis de la politique de sécurité | Essentiel | avis écrit dans le journal, ne bloque rien |
| `day.screen.enabled` | Ma journée | Essentiel | |
| `packs.enabled` | Packs métier | Essentiel | |
| `tools.catalog.enabled` | Catalogue d'outils | Essentiel | lecture seule |
| `ui.v2.enabled` | Nouvelle interface | Essentiel | interface v2, s'applique en quittant Réglages |
| `engine.enabled` | Mode Projet (plusieurs IA) | Avancé | confirmation |
| `agentic.loop.enabled` | Mode Agentique | Avancé | confirmation |
| `autonomy.daemon.enabled` | Surveillance autonome | Avancé | confirmation, redémarrage |
| `cli_hooks.enforce` | Bloquer les actions dangereuses des agents | Avancé | confirmation, dépend de `cli_hooks.enabled` |
| `guard.hard_stop` | Arrêt dur des runs qui dérapent | Avancé | confirmation |
| `cyber_mode.enabled` | Mode cyber | Avancé | confirmation |

## Inputs

| Source | Forme | Validation | Notes |
|---|---|---|---|
| `GET /api/settings/features` | — | session | |
| `POST /api/settings/features` | `{ key: string, value: boolean, confirm?: boolean }` | liste fermée, types stricts, `confirm:true` si avancé | 400 sinon, 401 sans session |

## Outputs

| Destination | Forme | Garanties |
|---|---|---|
| HTTP 200 GET | `{ ok, features: [{ key, label, description, group, restart_required, requires, enabled, restart_pending }] }` | état effectif lu par le code |
| HTTP 200 POST | `{ ok, changed, feature }` | audit `settings.features` si `changed` |
| Interface | section « Fonctions » de Réglages, groupes Essentiel / Avancé | `AppDialog` de confirmation pour l'avancé, mention « redémarrage nécessaire » |

## Acceptance

- [ ] `features/routes_inject.test.ts` : 401 sans session (GET et POST) ; 400 sur clé inconnue,
      clé de prototype (`__proto__`, `constructor`), champ en trop, valeur `"true"`/`1`, `confirm`
      absent ou non booléen sur un réglage avancé ; aucune écriture ni audit sur refus ; 200 +
      audit avant/après + empreinte de session ; lecteur réel cohérent après écriture ;
      POST sans changement → `changed:false`, pas d'audit ; démon : `restart_pending`.
- [ ] `web/lib/feature_settings.test.ts` : regroupement, besoin de confirmation, message de
      dépendance et de redémarrage.
- [ ] `telegram/conversational.test.ts` : `engine.telegram` ON et `engine.enabled` absent →
      pipeline legacy, jamais le moteur.
- [ ] e2e tiroir historique : Échap sur la confirmation ne ferme que la confirmation.
- [ ] e2e : la section Fonctions s'affiche, un interrupteur essentiel bascule, un avancé
      demande confirmation (Annuler n'écrit rien, Confirmer écrit).
- [ ] `npm run check` vert ; couverture des lignes ajoutées ≥ 80 % ;
      `git diff --stat -- src/server/safety/` vide.
