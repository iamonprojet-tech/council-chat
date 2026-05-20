# Review — `68cb0ce` Sidebar gauche

**Date** : 2026-05-20 (session nuit autonome)
**Branche** : `feature/v0.2.1-audit-fixes`
**Commit** : `68cb0ce` — `feat(ui): sidebar gauche — historique conversations par projet`
**Reviewer attendu** : Codex (passe à valider par Bibi avant push)

## Contexte

Première brique de la "v3 UI" demandée par Bibi pour le petit matin du
2026-05-20. Mémoire `boby-cockpit.md` flaggait la sidebar comme reste UI
le plus impactant (🔥🔥🔥, ~45 min estimés). Réalisé en autonome, smoke
+ tsc + build verts.

## Surface des changements

| Fichier | Δ | Rôle |
|---|---|---|
| `src/server/db.ts` | +96 | `listConversations(opts)`, `listConversationsWithPreview`, `renameConversation`, `deleteConversation` |
| `src/server/index.ts` | +38 | `GET /api/conversations` étendu (`?projectId=`, `?preview=1`), `PUT`, `DELETE /api/conversations/:id` |
| `src/web/lib/api.ts` | +56 | Helpers `jput` / `jdelete`, type `ConversationPreview`, méthodes client |
| `src/web/components/Sidebar.tsx` | +251 (nouveau) | Composant principal + sous-composant `ConvRow` |
| `src/web/App.tsx` | +213 | State + handlers `loadConversation`, `createNewConversation`, `renameConv`, `deleteConv`, `toggleSidebar`, raccourcis ⌘B / ⌘⇧O |
| `src/web/styles.css` | +159 | `.sidebar`, `.sidebar__*`, `.conv-row`, `.conv-row__menu`, `.conv-group` |

## Self-audit type Codex

### 🟢 Sécurité

- `DELETE /api/conversations/:id` → log `conversation.delete` dans
  `audit_events` (append-only).
- `PUT /api/conversations/:id` → `title.trim()` + clip 200 chars,
  retourne 400 si vide.
- `listConversationsWithPreview` :
  - `limit` clampé `[1, 500]` (Math.max + Math.min) avant binding SQL.
  - `substr(m.content, 1, 120)` côté DB → bornage du payload renvoyé.
  - Le content stocké est déjà redacté à l'ingestion par `redactDeep`
    (cf. `redact.ts`) — pas de risque de fuite de secret via le preview.
- Pas de nouvelle surface exposée au réseau (l'API était déjà sur
  127.0.0.1 + auth cookie).
- Pas de `git add -A` (paths explicites lors du commit).

### 🟡 Edge cases gérés

- Sidebar collapsée (Cmd+B persisté) : bouton ＋ accessible, lien
  réouverture par ☰.
- Suppression de la conv active : bascule sur la suivante de la liste,
  sinon `createNewConversation()` (toujours une conv courante).
- Renommer : trim + escape (Enter commit, Esc annule, blur commit).
- Loading state pour ne pas afficher "Aucune conversation" pendant le
  fetch initial.
- Switch projet : charge la conv la plus récente du projet plutôt que
  d'en créer une nouvelle systématiquement (sinon pollution de la base
  par des convs vides). Crée seulement si projet vierge.
- Charger une conv d'un autre projet via la sidebar synchronise
  `currentProject` automatiquement.
- `currentProjectIdRef` pour éviter le piège du closure stale dans
  `refreshConversations` (callback stable, lit la valeur fraîche).

### 🟠 Dette / Limitations connues

1. **Confirmation suppression** = `window.confirm()` natif. UX médiocre
   mais zéro dépendance. À remplacer par une modale custom (v0.2.2+).
2. **Pas de drag-and-drop** pour déplacer une conv entre projets.
   Out-of-scope nuit.
3. **Pas de recherche** dans la sidebar — délégué à la Cmd+K palette
   (commit suivant).
4. **Pas de pagination** : limit hard 200 par défaut, 500 max. Suffisant
   pour usage perso (Bibi). Si > 200 convs sur un projet, on tronque
   silencieusement les plus anciennes.
5. **Double pattern** `listConversations` / `listConversationsWithPreview`
   : peut être consolidé en un seul query qui renvoie l'enrichissement
   en option. Pas critique.
6. **`groupByDate` côté client** : recalculé via `useMemo` à chaque
   changement, OK pour ≤ 500 items. Au-delà, à pré-calculer côté
   serveur ou faire un tri/groupage incrémental.
7. **Refresh après turn.complete** : déclenche un fetch complet de la
   liste. À ~200 convs c'est négligeable (~50 KB JSON), mais sur le
   long terme une mise à jour optimiste serait propre.

### 🔴 Risques résiduels

- **Aucun connu de sécurité.**
- **UX** : si Bibi a beaucoup de convs vides historiques, la sidebar
  va les afficher tant qu'elles ne sont pas supprimées. Le preview
  affichera "Conversation vide" — propre mais bruit visuel.

## Questions ouvertes pour Bibi / Codex

1. **`Toutes conversations`** quand `currentProject = null` : on
   affiche tout. Acceptable, ou faut-il forcer un projet courant et
   ne plus avoir ce mode "vagabond" ?
2. **Suppression définitive** vs archivage : actuellement DELETE est
   irréversible (CASCADE messages). Faut-il un soft-delete
   (`archived_at`) plutôt ? Décision Bibi.
3. **Permissions** : DELETE conv ne demande pas d'idempotency-key,
   contrairement aux décisions WO. C'est cohérent pour une action
   utilisateur, mais à challenger si on veut blindage maximal.
4. **Sidebar mobile** : pas pensée pour < 768px (le projet est macOS
   desktop). À planifier pour le commit mobile (v0.2.5).

## Tests passés

- `npx tsc --noEmit` → 0 erreur.
- `npm run build` → bundle `index-BcLxuVEK.js` 387.87 kB / `index-DH4QF1Ti.css` 23.94 kB.
- `npm run smoke` → 29/29 PASS (aucune régression backend).
- API live après reload LaunchAgent (`com.hermes.api`).

## Tests manuels NON couverts (à faire avec Bibi le matin)

- Création / sélection / renommage / suppression d'une conv depuis l'UI.
- Switch entre 2 projets — la sidebar doit refléter le bon scope.
- Cmd+B (toggle) et Cmd+⇧+O (new) en présence d'un input focus actif.
- Comportement quand on supprime la dernière conv d'un projet.

## Recommandation

Mergeable après validation Bibi. Pas de breaking change backend (les
endpoints existants sont rétrocompatibles : nouveaux params optionnels).
