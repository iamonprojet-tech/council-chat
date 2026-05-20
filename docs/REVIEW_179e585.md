# Review — `179e585` Command palette ⌘K

**Date** : 2026-05-20 (session nuit autonome)
**Branche** : `feature/v0.2.1-audit-fixes`
**Commit** : `179e585` — `feat(ui): command palette ⌘K`
**Reviewer attendu** : Codex (à valider par Bibi avant push)

## Contexte

Troisième brique v3. Mémoire flaggait Cmd+K 🔥🔥 ~30 min. Aucune
nouvelle surface backend ; tout le filtrage est client-side sur les
données déjà chargées.

## Surface des changements

| Fichier | Δ | Rôle |
|---|---|---|
| `src/web/components/CommandPalette.tsx` | +245 (nouveau) | Overlay + filtrage + navigation clavier |
| `src/web/App.tsx` | +25 | `paletteOpen` state, raccourci ⌘K, branchement props |
| `src/web/styles.css` | +85 | `.cmdk*` overlay + animation `cmdk-in` |

## Self-audit type Codex

### 🟢 Sécurité

- Pas de nouvelle requête réseau — filtrage purement client.
- Aucune injection : la palette manipule des labels qu'elle a elle-même
  composés (`MODE_LABELS`, etc.). Les titres conv + preview viennent
  de la DB, déjà sanitized en amont.
- Pas de `dangerouslySetInnerHTML` côté palette.
- Le `setTimeout(..., 0)` avant exécution sert juste à laisser le DOM
  fermer la modale ; pas de race condition exploitable.

### 🟡 Edge cases gérés

- ⌘K toggle (ouverture / fermeture sur même touche).
- Esc, backdrop click, et exécution d'un item ferment la palette.
- ↑↓ clampés (`Math.min/max`). Hover souris met aussi le curseur.
- `scrollIntoView(block: nearest)` pour suivre le curseur dans les
  longues listes.
- Match subsequence : tape "tdb" trouve "Tableau de bord".
- Mode courant exclu de la liste Modes (sinon l'item est inutile).
- Projet courant exclu de la liste Projets (idem).
- Pas de doublons d'items même si on tape rapidement (memo recalcule
  via `useMemo`).

### 🟠 Dette / Limitations

1. **Pas de recherche dans le contenu des messages** — uniquement le
   titre + last_message_preview (160 chars de fenêtre). À étendre avec
   un endpoint `/api/conversations/search` (FTS5 SQLite ?) plus tard.
2. **Pas de "récents"** : les items récents ne sont pas privilégiés
   en l'absence de query. La liste est ordonnée par groupe puis ordre
   d'insertion. Ajouter un MRU local si nécessaire.
3. **Pas d'icônes** sur les items (juste du texte). Un emoji par
   groupe aiderait au scan visuel. Volontairement minimaliste pour
   v1.
4. **Pas de support trackpad swipe** pour scroller (CSS native gère
   via `overflow-y: auto`, mais sans animation de momentum custom).
5. **Affichage** : le hint affiche le raccourci (⌘⇧O, etc.) mais
   PAS la touche modificateur sur clavier non-Mac (Ctrl). Ergonomie
   acceptable car projet macOS-only.

### 🔴 Risques résiduels

- **Aucun**.

## Questions ouvertes

1. **MRU** (most recently used) : tracker les actions exécutées et
   les remonter en tête sans query ? Petit fichier localStorage.
2. **Searchable history** : indexer les messages full-text. À faire
   quand Bibi aura un volume significatif (> 500 messages).
3. **Actions custom** : permettre à l'utilisateur de définir ses
   propres commandes (ex : "Lancer le smoke test"). Trop spéculatif
   pour cette version.

## Tests passés

- `npx tsc --noEmit` → 0 erreur.
- `npm run build` → bundle 400 kB / CSS 33 kB. +5 kB JS, +2 kB CSS.
- `npm run smoke` → 29/29 PASS.
- API live.

## Tests manuels NON couverts

- ⌘K depuis le dashboard, depuis une conv, depuis le composer focus.
- Naviguer ↑↓ et exécuter Enter sur chaque type d'item.
- Esc depuis input focus vs depuis liste focus.
- Recherche fuzzy : "tdb" → Tableau de bord ; "nv" → Nouvelle conv.

## Recommandation

Mergeable. Pas de surface réseau ni de modification de schéma.
