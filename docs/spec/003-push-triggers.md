# 003 — Notifications push métier : approbations, confirmations, fins de run

- **Statut** : proposed
- **Auteur** : Claude (mandat Bibi, session du 13 octobre 2026)
- **Date** : 2026-10-13
- **Lien PR** : <à remplir au merge>
- **Supersedes** : —
- **Veille** : `docs/briefs/VEILLE-FEATURES-2026-10-13.md` §3 ligne 2 (Devin inbox de
  notifications, Munder Difflin toasts OS, Antigravity tray + `notification:send`).

---

## Goal

Le téléphone de Bibi vibre quand boby attend une décision ou vient de finir un
travail, au lieu de ne vibrer que sur le bouton « Tester notifications ».

## Non-goals

- Pas de nouveau canal : la stack Web Push VAPID existante (`push/notify.ts`) est
  réutilisée telle quelle.
- Pas de notification par message de chat ni par appel d'outil : seulement les
  événements qui demandent Bibi ou qui clôturent un travail.
- Pas de préférences fines par type d'événement : un seul interrupteur.
- Pas d'actions depuis la notification (approuver / refuser) : le clic ouvre boby.

## Constraints

- **Sécurité** : le corps d'une notification est borné (180 caractères) et vient de
  champs déjà persistés (`subject`, `reason`, `title`) ; aucune sortie LLM brute.
- **0 régression** : l'envoi est fire-and-forget et enveloppé ; une erreur push ne
  fait jamais échouer la création d'une approbation, d'une confirmation, d'un
  workflow ni d'une transition de job. Sans abonné push, aucun appel réseau.
- **Interrupteur** : setting `push.triggers.enabled`, défaut **ON** (la fonction
  n'a d'effet que si Bibi a déjà abonné un appareil), coupable depuis le panneau
  Notifications et `POST /api/push/triggers`.
- **Déduplication** : un `tag` par événement ; le même tag n'est pas renvoyé
  pendant 60 s (double création, rejeu).
- **Chirurgie** : une ligne d'appel par point d'ancrage, dans la fonction de
  store qui est déjà le point unique de chaque événement.

## Inputs

| Source | Forme | Validation | Notes |
|---|---|---|---|
| `telegram/approvals.ts createApproval` | `Approval` | déjà validé en amont | tag `approval-<id>` |
| `mcp/gateway/human_confirm.ts createPendingConfirm` | `PendingConfirm` | idem | tag `confirm-<id>` ; couvre checkpoints workflows, boucle agentique, plan moteur, outils gateway |
| `workflows/store.ts createWorkflow` avec `initial_status = pending_approval` | `WorkflowRow` | idem | tag `wf-pending-<id>` ; couvre propositions chat et daemon autonomie |
| `workflows/store.ts updateWorkflow` avec `status ∈ {done, failed}` | id + patch | idem | tag `wf-<status>-<id>` |
| `jobs/store.ts appendRunEvent` vers un état terminal (`DONE`, `CANCELLED`, `ROLLED_BACK`) | `JobEvent` | idem | tag `job-<id>-<état>` |
| `POST /api/push/triggers` | `{ enabled: boolean }` | 400 sinon | audité `push.triggers.enabled` |

## Outputs

| Destination | Forme | Garanties | Notes |
|---|---|---|---|
| Appareils abonnés | `PushNotificationPayload { title, body ≤ 180, url: "/", tag }` | best-effort, dédupliqué 60 s, jamais bloquant | via `sendPushFireAndForget` |
| `GET /api/push/triggers` | `{ ok, enabled }` | | |
| Audit | `push.triggers.enabled` au changement d'interrupteur | hash-chain existante | les envois eux-mêmes sont déjà audités par `push/notify.ts` |

## Acceptance

- [ ] `push/triggers.test.ts` : défaut ON ; `false`/`0` coupe ; même tag dans la
      fenêtre → un seul envoi ; tag différent → deux envois ; corps tronqué à 180 ;
      exception de l'émetteur avalée ; aucun envoi sans abonné.
- [ ] `push/triggers_hooks.test.ts` : `createApproval`, `createPendingConfirm`,
      `createWorkflow(pending_approval)`, `updateWorkflow(done)`, `updateWorkflow(failed)`
      et `appendRunEvent(→ CANCELLED)` déclenchent chacun un envoi avec le bon tag ;
      `createWorkflow(planned)` et une transition non terminale n'en déclenchent pas.
- [ ] `push/routes_inject.test.ts` : `GET /api/push/triggers` reflète l'état,
      `POST` bascule, 400 sur corps invalide.
- [ ] `npm run check` vert ; `npm run build` vert ; couverture des lignes du diff ≥ 80 %.
- [ ] Le panneau Notifications affiche l'interrupteur et son état.

## Risques / questions ouvertes

- Un job qui enchaîne plusieurs transitions terminales (impossible par la machine
  à états, mais protégé par la déduplication).
- Volume : un daemon d'autonomie bavard peut créer plusieurs propositions par
  cycle ; chaque proposition vaut une notification. Acceptable pour un seul
  utilisateur ; une agrégation viendra avec les préférences fines.
