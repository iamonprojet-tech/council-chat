# 002 — Routines : exécutions planifiées livrées sur Telegram et push

- **Statut** : proposed
- **Auteur** : Claude (mandat Bibi, session du 13 octobre 2026)
- **Date** : 2026-10-13
- **Lien PR** : <à remplir au merge>
- **Supersedes** : —
- **Veille** : `docs/briefs/VEILLE-FEATURES-2026-10-13.md` §3 ligne 1 (patron présent
  chez Devin Automations, Hermes cron, LibreChat Scheduled Chats, Claude Code Routines,
  Munder Difflin missions ; absent de boby).

---

## Goal

Bibi programme une fois « tous les jours à 8 h, demande au council X » ou « chaque
lundi à 9 h, envoie-moi ce texte », et boby l'exécute seul puis lui livre le
résultat sur Telegram et en notification push, sans Mac allumé ni cron shell.

## Non-goals

- Pas de déclencheurs événementiels (webhook, PR GitHub, fichier modifié) : cron
  seulement. Une spec ultérieure pourra ajouter des déclencheurs.
- Pas d'exécution de workflows, d'ordres de travail ni de jobs : deux actions
  seulement, `council_prompt` (texte) et `notify` (texte sans LLM).
- Pas de chaînage entre routines ni de contexte transmis d'un run au suivant.
- Pas de multi-utilisateur : les routines appartiennent à l'instance.
- Pas de rattrapage multiple après une coupure : au plus **un** run de rattrapage
  par routine au redémarrage.
- Pas de nouvelle dépendance npm : le cron est parsé en interne.

## Constraints

- **Sécurité** : routes sous l'auth session globale (`/api/*`) ; la sortie du
  council est UNTRUSTED et n'est jamais interprétée ; aucune commande shell
  dérivée d'une routine ; `src/server/safety/` non touché.
- **Gouvernance** : gate global `routines.enabled` (défaut **OFF**) ; le kill-switch
  d'autonomie (`autonomy.halt`) saute les ticks ; l'action `council_prompt` passe
  par `assertWithinBudget` / `recordAgentCall` (budget quotidien existant).
- **Robustesse** : un seul run à la fois par routine (verrou en mémoire) ; un
  run qui échoue ne bloque pas les autres ; timer `unref` pour ne pas retenir
  le process ; tick toutes les 60 s.
- **Données** : SQLite via `node:sqlite`, tables créées à l'import du store
  (`CREATE TABLE IF NOT EXISTS`, même patron que `jobs/store.ts`).
- **Plateforme** : Node 22, Fastify 5, React 19. Fuseau par défaut `Europe/Paris`,
  calcul via `Intl.DateTimeFormat` (pas de lib).
- **Temps** : livrable en une PR, tests inclus.

## Inputs

| Source | Forme | Validation | Notes |
|---|---|---|---|
| `POST /api/routines` | JSON `{ name, cron, tz?, action: { kind: "council_prompt", prompt, agents? } \| { kind: "notify", text }, deliver: { telegram?, push? }, enabled? }` | `name` 1-80 car. ; `cron` 5 champs valides (`*`, listes, plages, pas) ; `tz` IANA acceptée par `Intl` ; `prompt`/`text` 1-4000 car. ; `agents` ⊂ {claude, codex} ; sinon 400 | création désactivée si `enabled:false` |
| `PATCH /api/routines/:id` | sous-ensemble des champs ci-dessus | mêmes règles ; 404 si inconnu | recalcule `next_run_at` |
| `DELETE /api/routines/:id` | — | 404 si inconnu | supprime aussi l'historique |
| `POST /api/routines/:id/run` | — | 404 si inconnu ; 409 si déjà en cours ; 403 si gate OFF | run immédiat, hors planning |
| `POST /api/routines/enabled` | `{ enabled: boolean }` | 400 sinon | gate global, audité |
| `POST /api/routines/preview` | `{ cron, tz? }` | 400 si invalide | renvoie les 3 prochaines occurrences |
| Telegram `/routines` | texte | chat whitelisté (existant) | liste nom, cron, prochain run |
| Horloge | tick 60 s | — | une routine est due si `next_run_at <= now` |

## Outputs

| Destination | Forme | Garanties | Notes |
|---|---|---|---|
| `GET /api/routines` | `{ ok, enabled, routines: [...] }` | tri par `name` | `next_run_at` ISO |
| `GET /api/routines/:id/runs` | `{ ok, runs: [...] }` (50 derniers) | statut `ok` / `error` / `skipped` | `output` tronqué à 8 000 car. |
| Telegram | message texte via `notifyInfo` | best-effort, découpé si > 3 800 car. | si `deliver.telegram` et bot prêt |
| Push | `sendPushFireAndForget` | best-effort, `tag` = `routine-<id>` | si `deliver.push` |
| Audit | `routine.created`, `routine.updated`, `routine.deleted`, `routine.run.ok`, `routine.run.error`, `routine.run.skipped`, `routines.enabled` | hash-chain existante | |

## Acceptance

- [ ] `cron.test.ts` : parse `*/15 9-18 * * 1-5`, rejette 4 champs, `60` minutes,
      `13` mois ; `nextRun` depuis une date fixe en `Europe/Paris` donne l'instant
      attendu, y compris la veille d'un passage à l'heure d'été.
- [ ] `store.test.ts` : création, mise à jour, suppression en cascade des runs,
      `listDue(now)` ne renvoie que les routines activées et échues.
- [ ] `scheduler.test.ts` : `runDueRoutines` exécute une routine échue et recalcule
      `next_run_at` ; action `notify` livre via les dépendances injectées ; action
      `council_prompt` enregistre un run `error` sans livrer quand le budget est
      dépassé ; halt actif → run `skipped` ; verrou : deux appels concurrents sur la
      même routine → un seul run.
- [ ] `routes_inject.test.ts` : 400 sur cron invalide, 201 création, 403 `run` quand
      le gate est OFF, 409 double run, 404 inconnu, `preview` renvoie 3 dates.
- [ ] `npm run check` vert ; `npm run build` vert ; `tests/e2e/a11y` : la section
      « Routines » porte un seul `<h1>` (liste `NAV_SECTIONS` mise à jour).
- [ ] Couverture des lignes du diff ≥ 80 %.
- [ ] `/help` Telegram mentionne `/routines`.

## Risques / questions ouvertes

- Le serveur de production est un VPS sous systemd : le tick survit au Mac
  éteint, mais un redémarrage du service décale au plus un run de rattrapage.
- `council_prompt` spawne `claude --print` et `codex exec` comme la commande
  `/council` Telegram : mêmes binaires, même profil d'environnement filtré, même
  timeout. Toute évolution de `telegram/council.ts` s'applique aux routines.
