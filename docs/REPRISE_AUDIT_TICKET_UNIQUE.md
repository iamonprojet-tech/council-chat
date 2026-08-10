# Reprise — Audit « ticket unique » boby (54 items)

**Dernière mise à jour : 2026-08-10.** Document de passation : il doit suffire
à reprendre le chantier sans relire l'historique de conversation.

---

## Où en est-on

Branche de travail : **`fix/audit-ticket-p0-20260810`** (empilée sur
`feat/audit-ui-p4-20260810`, elle-même non poussée).
Base : `main` au commit de merge `ed6cb84`.

| Bande | Items | État |
|---|---|---|
| **P0** | 1–10 | ✅ **terminé** (commits `619928b`, `f0f0d9a`) |
| **P1** | 11–25 | ✅ **terminé** (commit `4e5d4ca`) |
| **P2** | 26–40 | ⬜ **à faire** — a11y, propreté, données |
| **P3** | 41–47 | ⬜ **à faire** — design et responsive |
| **Budget/tokens** | 48–49 | ⬜ **à faire** — le problème d'origine |
| 50–54 | — | « ce qui marche, ne pas casser » : rien à faire, à ne pas régresser |

Sur les 15 items P1, **8 étaient déjà corrigés** par la passe d'audit
précédente (#11, #12, #13, #14, #15, #16, #18, #19). Vérifier avant de refaire
reste la bonne méthode : plusieurs items du ticket décrivent des symptômes
constatés en **production**, qui tourne encore le code de `main`.

---

## ⚠️ Rien n'est déployé

`boby.service` tourne le code de `main` (démarré le 2026-08-08). **Aucun
correctif de cette branche n'est actif.** Le déploiement demande un `sudo` que
l'agent n'a pas :

```bash
sudo systemctl restart boby.service
```

Conséquence directe : tout re-test « sur myboby.org » observera les bugs
d'origine, pas les correctifs. Ne pas conclure que le travail n'a pas marché.

---

## ⚠️ Chantier « cookie de session » non commité dans l'arbre

Un chantier tiers, **antérieur et étranger à cet audit**, vit en modifications
non commitées :

- `src/server/app.ts` — helpers `sessionCookieSecure()` / `sessionCookieBaseOpts()`
- `src/web/App.tsx` — contrôle `whoami` après login
- `src/web/components/LoginScreen.tsx`
- non suivis : `src/server/session_cookie.test.ts`,
  `src/web/lib/login_attempt.ts`, `src/web/lib/login_attempt.test.ts`

Il **partage deux fichiers** avec le travail d'audit (`app.ts`, `App.tsx`). Il
n'a été ni commité, ni modifié, ni jeté — c'est une décision qui revient à Bibi.

### Procédure pour committer sans l'embarquer

```bash
SCRATCH=/tmp/boby-split && mkdir -p $SCRATCH
git add <tous-mes-fichiers-sauf-app.ts-et-App.tsx>
git diff src/server/app.ts src/web/App.tsx > $SCRATCH/all.patch
# découpe par hunk : « préexistant » = contient sessionCookie|session_not_stored|api.whoami
python3 - <<'PY'
import re, pathlib
SP="/tmp/boby-split/"
txt = pathlib.Path(SP+"all.patch").read_text()
PRE = re.compile(r'sessionCookie|session_not_stored|api\.whoami')
mine, pre = [], []
for f in re.split(r'(?m)^(?=diff --git )', txt):
    if not f.strip(): continue
    he = f.index('@@'); header = f[:he]
    hunks = [h for h in re.split(r'(?m)^(?=@@ )', f[he:]) if h.strip()]
    m  = [h for h in hunks if not PRE.search(h)]
    p_ = [h for h in hunks if PRE.search(h)]
    if m: mine.append(header + "".join(m))
    if p_: pre.append(header + "".join(p_))
pathlib.Path(SP+"mine.patch").write_text("".join(mine))
pathlib.Path(SP+"pre.patch").write_text("".join(pre))
PY
git checkout HEAD -- src/server/app.ts src/web/App.tsx
git apply --3way $SCRATCH/mine.patch && git add src/server/app.ts src/web/App.tsx
npm run test:all && git commit   # puis :
git apply $SCRATCH/pre.patch     # restaure le chantier cookie, non commité
```

**Piège rencontré** : un hunk peut contenir À LA FOIS du code d'audit et du
code cookie s'ils sont adjacents. Toujours revérifier
`grep -c "sessionCookie" mine.patch` → doit valoir 0, puis `npx tsc --noEmit`
sur l'index seul.

**Attendu** : sans le chantier cookie, `src/server/session_cookie.test.ts`
échoue (son implémentation est absente de l'index). C'est normal — ce n'est pas
une régression de l'audit.

---

## Ce qui reste — P2 (items 26 à 40)

Accessibilité, propreté, données. Aucun n'a été commencé.

- **26** un `<h1>` par vue (il n'y en a aucun dans toute l'app)
- **27** landmarks `<main>` / `<nav>` / `<header>`
- **28** régions `aria-live` (streaming, toasts, erreurs sont muets au lecteur d'écran)
- **29** `<label>` / `aria-label` sur les champs (recherche Catalogue, recherche Mémoire, allowlist, composer)
- **30** `<meta name="description">` + `og:image`
- **31** focus visible au clavier (outline actuellement supprimé)
- **32** boutons Approuver/Refuser des ordres de travail : alignement, hauteurs, couleur de l'action destructive
- **33** formulaire « Nouvelle session » de l'Atelier : HTML brut non stylé
- **34** slider « Tours auto » du mode Discussion : `<input type=range>` natif, sans valeur affichée
- **35** pagination + filtres sur Runs agentiques
- **36** état vide utile sur Propositions (« 0 » nu)
- **37** squelettes de chargement
- **38** confirmation avant action coûteuse, avec estimation du coût
- **39** coût en temps réel pendant une génération
- **40** retirer `/api/terminal/status` des appels si la route reste absente — **déjà réglé** (la route existe désormais, cf P1 #12) : à vérifier puis clore

## Ce qui reste — P3 (items 41 à 47)

- **41** mobile 420 px : header cassé, chevauchements, pas de drawer pour la sidebar
- **42** breakpoint tablette 768–1024 px non traité
- **43** contrastes AA 4.5:1 en sombre (textes secondaires, badges)
- **44** hiérarchie typographique trop plate
- **45** badges de statut cohérents (une seule palette réutilisée)
- **46** densité d'espacement homogène entre les 12 sections
- **47** icône + libellé sur les boutons destructifs

Note : la passe d'audit précédente a déjà traité une partie du responsive
(header mobile sous 480 px, cartes projet, drawer terminal) — **vérifier avant
de refaire**, comme pour P1.

## Ce qui reste — budget / tokens (48–49)

C'est le **problème d'origine** de tout le ticket, et le plus structurant.

- **48** une session a atteint 1 989 505 tokens contre 1 000 000 max :
  - fenêtre glissante + résumé automatique des anciens tours ;
  - ne **jamais** injecter les logs de runs agentiques complets dans le
    contexte — les résumer ou les référencer par ID ;
  - compteur de tokens de la conversation dans l'UI, alerte à 70 %, bouton
    « Résumer et repartir » ;
  - plafond configurable **par mode** (le débat multiplie par 7).
- **49** bouton « Nouvelle conversation à partir d'un résumé ».

Points d'entrée : `src/server/orchestrator.ts` (`historyTurns`,
`messagesToHistoryTurns`), `src/web/lib/pricing.ts` (`totalTokenCount`).

---

## Méthode qui a marché — à conserver

1. **Reproduire avant de corriger.** Trois items sur dix avaient une cause
   différente de celle supposée par le ticket (cf ci-dessous).
2. **Test rouge d'abord.** Chaque correctif de bug a un test vérifié en échec
   SANS le correctif.
3. **Vérifier ce que le ticket dit déjà corrigé** — 8 items P1 sur 15 l'étaient.
4. Plancher avant de dire « fait » : `npm run test:all` (34/34 dossiers),
   `npm run smoke` (267/267), `npx tsc --noEmit`, `npm run build`,
   `pre-commit run`.

### Causes racines qui ne sautaient pas aux yeux

- **Atelier (#5)** : `boby.service` tourne sous `ProtectHome=read-only` ;
  seuls `data/` et `.git/` sont accessibles en écriture sous le repo (vérifié
  par `grep -E "home|council-chat" /proc/$(systemctl show boby.service -p MainPID --value)/mounts`).
  Écrire `classroom/reports/` levait un `PermissionError`.
- **Moteur bloqué (#7)** : **même cause que #5**. L'ancien chemin écrivait dans
  un fichier **suivi par git**, donc chaque run salissait le repo — et un repo
  sale fait refuser le clone du moteur.
- **Boucle agentique (#3)** : `callTool` validait l'outil AVANT la connexion de
  l'adaptateur, donc contre `defaultToolsHint()`, une amorce codée en dur de 6
  outils. Comme le rejet précédait la connexion, la vraie liste n'était jamais
  apprise.
- **Débat (#4)** : aucun keepalive WebSocket. Cloudflare Tunnel et Funnel
  Tailscale ferment une socket silencieuse ; le client se reconnectait sans
  jamais resynchroniser.

---

## Réserves à lever (dette assumée, écrite dans les commits)

- **#4 non reproduit en conditions réelles.** La cause est établie par lecture
  du code et de la topologie réseau, pas par un débat 7 agents live (facturé).
  À confirmer après déploiement.
- **#8 (notifications push)** : « Chrome supprime le prompt et rend `default` »
  est une **hypothèse** — pas de navigateur pour la vérifier. Le correctif rend
  le bouton bavard dans tous les cas, mais si la cause est ailleurs il restera
  inopérant.

## Trouvailles hors périmètre, non traitées

- **`npm run test:gateway` : 11 échecs PRÉEXISTANTS** (identiques avant toute
  modification — vérifié par `git stash`). Ils ne sont pas couverts par
  `test:all`, d'où leur survie. À traiter dans un chantier dédié.
- **`src/web/components/WorkOrderPanel.tsx` → `getSimulatedDiff()` fabrique un
  faux diff.** Le panneau « Fichiers impactés → Diff » affiche du code inventé
  présenté comme réel. Plus grave que du code mort ; l'audit ne l'a pas relevé.
  Non touché (règle de chirurgie), mais à décider.
- `executor_allowed_roots` vaut `""` en base de production. `seedAllowedRootsAtBoot`
  l'amorcera au prochain démarrage — **donc au restart cité plus haut**.

---

## Commandes de reprise

```bash
cd /home/ubuntu/council-chat
git branch --show-current          # attendu : fix/audit-ticket-p0-20260810
git log --oneline main..HEAD       # attendu : 3 commits d'audit + 5 de la passe précédente
git status --short                 # attendu : le seul chantier cookie (cf ci-dessus)
npm run test:all                   # attendu : 34/34
```
