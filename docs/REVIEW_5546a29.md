# Review — `5546a29` Dashboard projet

**Date** : 2026-05-20 (session nuit autonome)
**Branche** : `feature/v0.2.1-audit-fixes`
**Commit** : `5546a29` — `feat(ui): dashboard projet — vue d'accueil`
**Reviewer attendu** : Codex (à valider par Bibi avant push)

## Contexte

Deuxième brique de la v3 UI. Mémoire flaggait dashboard 🔥🔥, ~45 min.
Réalisé en autonome après la sidebar (`68cb0ce`).

## Surface des changements

| Fichier | Δ | Rôle |
|---|---|---|
| `src/server/db.ts` | +138 | `listActiveRuns`, `listPendingWorkOrders`, `dashboardStats` (4 fonctions + 3 interfaces) |
| `src/server/index.ts` | +35 | `GET /api/dashboard?projectId=…` |
| `src/web/lib/api.ts` | +60 | Types `ActiveRunSummary`, `PendingWorkOrderSummary`, `DashboardStats`, `DashboardData` + méthode `api.dashboard()` |
| `src/web/components/Dashboard.tsx` | +270 (nouveau) | Vue complète : hero + stats + grille 4 cards |
| `src/web/components/Sidebar.tsx` | +25 | Bouton "Tableau de bord" + version collapsed |
| `src/web/App.tsx` | +60 | `view` state, `showDashboard`, boot/switchProject ouvre dashboard si pas de conv, ⌘J |
| `src/web/styles.css` | +240 | `.dashboard*`, `.dash-*`, `.stat*`, `.conn-tile*`, `.run-status*` |

## Self-audit type Codex

### 🟢 Sécurité

- `GET /api/dashboard` n'expose **aucune nouvelle donnée** : les
  endpoints unitaires existaient déjà (/api/conversations,
  /api/workorder/:id, /api/connectors). On agrège côté serveur pour
  économiser des round-trips. Pas d'élévation de privilège.
- Tous les helpers DB clampent `limit` (max 200 pour runs, max 50 pour
  dashboard items). Pas de query unbounded.
- Les JOIN sur `work_orders.conversation_id → conversations.id` ne
  fuitent rien : ces tables sont déjà accessibles via l'API.
- Compteurs `dashboardStats` : ne renvoient que des entiers, aucun
  payload sensible.
- Le client `api.dashboard()` encode `projectId` via
  `encodeURIComponent` (defense-in-depth contre query injection).
- `Dashboard.tsx` lit défensivement `error` pour ne pas crasher si
  l'API renvoie un objet d'erreur en HTTP 4xx/5xx.

### 🟡 Edge cases gérés

- Project null (vue globale) : query SQL passe par la branche "sans
  projet" sans JOIN, donc aucun `c.project_id = ?` non lié.
- Runs vides / WO vides / convs vides : empty state explicite avec CTA
  pour les convs.
- Connecteurs : utilise `c.health?.detail` (champ correct du type)
  pour le tooltip. La couleur du logo suit l'attribut `data-conn`
  (cohérent avec la palette par IA déjà en place).
- ConvId actif quand on est en dashboard : la sidebar ignore
  `conversationId` (passe `null` comme currentConversationId quand
  `view === "dashboard"`), donc pas de highlight fantôme.
- Switch projet : ouvre dashboard par défaut (UX : on a un aperçu du
  nouveau projet avant de plonger dans une conv).
- ⌘J ne conflit pas avec un raccourci macOS courant (Cmd+J est libre).

### 🟠 Dette / Limitations connues

1. **Pas de refresh auto** du dashboard : la page se rafraîchit
   uniquement au montage et au changement de projet. Si Bibi lance un
   run depuis le dashboard, il faut revisit pour voir l'update. À
   améliorer avec WebSocket events ou un polling 5s léger.
2. **Pas de pagination** sur les cards : on tronque à 6 convs / 50
   runs / 50 WO. Suffisant en usage perso, mais opaque sur les vieux
   projets.
3. **Compteur `messages` global** sans filtre projet : on compte tous
   les messages en mode "vue globale". Acceptable (informatif), mais
   le coût SQL pourrait grimper sur une base très chargée → à
   surveiller avec un `EXPLAIN`.
4. **Logos connecteurs** : `AILogo` ne gère que les IDs connus. Un
   nouveau connecteur exotique ne s'afficherait pas avec son logo
   custom.
5. **Pas de bouton "rafraîchir"** explicite — il faut switcher projet
   ou recharger la page. À ajouter pour le polish v0.2.2.
6. **Layout responsive** : grille `auto-fit minmax(310px, 1fr)` tient
   bien jusqu'à ~600px. En dessous (mobile), faut un layout dédié
   (out of scope, v0.2.5).

### 🔴 Risques résiduels

- **Aucun risque de sécurité.**
- **Performance** : sur > 10 000 messages, `dashboardStats` peut
  prendre quelques ms (index `idx_messages_conv` aide, mais le COUNT
  global est un seq scan). Bénin en usage perso.
- **UX** : si `currentProject = null` (boot avant qu'un projet ne
  soit chargé), le dashboard affiche "Tableau de bord boby" en titre.
  Cohérent mais peut surprendre.

## Questions ouvertes

1. **Refresh** : pousser via WS `dashboard.refresh` chaque fois qu'une
   conv/run/WO change ? Ou simple polling 10s côté client tant qu'on
   est sur cette vue ?
2. **Drill-down** : la card "Runs en cours" ne permet pas de cliquer
   pour ouvrir le run en détail. Faut-il un drawer dédié, ou rediriger
   vers le WO panel ?
3. **Statistiques** : ajouter un graphe (sparkline) sur les 7
   derniers jours ? Petite valeur ajoutée, mais peut être joli.
4. **Tri** dans les cards : actuellement "plus récent en haut". Faut-il
   un toggle ASC/DESC ?

## Tests passés

- `npx tsc --noEmit` → 0 erreur.
- `npm run build` → `index-wXNr8rat.js` 395.41 kB / `index-BqNGSdTe.css`
  30.70 kB.
- `npm run smoke` → 29/29 PASS.
- API live après reload LaunchAgent.

## Tests manuels NON couverts (à faire avec Bibi le matin)

- Naviguer Dashboard ↔ Chat via sidebar + ⌘J.
- Vérifier les compteurs sur un projet réel (avec runs/WO).
- Vérifier les tuiles connecteurs (couleur, status OK/KO).
- Click sur une "Conversation récente" depuis le dashboard → load
  correct + view passe à "chat".
- Switch projet → dashboard du nouveau projet, sans flash.

## Recommandation

Mergeable après validation Bibi. Backward-compatible (un seul nouvel
endpoint, aucun changement breaking sur les existants).
