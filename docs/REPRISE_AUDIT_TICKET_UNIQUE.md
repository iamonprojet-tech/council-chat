# Reprise — Audit « ticket unique » boby (54 items)

**Dernière mise à jour : 2026-08-10 (fin de la campagne).** Document de
passation : il doit suffire à reprendre le chantier sans relire l'historique de
conversation.

---

## Où en est-on

**Les 54 items sont traités, fusionnés et construits.** Il ne reste que le
redémarrage du service (`sudo`, non délégable à un agent).

| Bande | Items | État |
|---|---|---|
| **P0** | 1–10 | ✅ commits `619928b`, `f0f0d9a` |
| **P1** | 11–25 | ✅ commit `4e5d4ca` |
| **P2** | 26–40 | ✅ commit `4640dab` |
| **P3** | 41–47 | ✅ commit `d2f5ba1` |
| **Budget/tokens** | 48–49 | ✅ commit `c85bc87` |
| **Fusion** | — | ✅ merge `5398086` sur la branche déployée |
| 50–54 | — | « ce qui marche » : rien à faire, non régressé (e2e) |

### Où vit le code

Tout est fusionné dans **`fix/audit-ticket-p0-20260810`** (merge `5398086`),
la branche que `boby.service` exécute. Le worktree temporaire
`/home/ubuntu/council-chat-p2p3` a servi à isoler le travail pendant la
campagne ; il a été supprimé une fois la fusion faite.

### Incident de concurrence — à retenir

Pendant la session, **un autre agent (codex) écrivait dans le même dépôt, sur
la même branche**. Deux conséquences :

1. à 15:48 il a commité le chantier cookie de session (`a095903`) — décision
   que ce document réservait à Bibi — et remis l'arbre à plat au passage,
   effaçant tout le travail non commité en cours ;
2. il a commité `96e20c6` (logout public) juste avant d'être arrêté, ce qui a
   transformé le fast-forward prévu en vraie fusion. Les deux côtés touchaient
   `src/server/app.ts` : la fusion automatique était propre, mais elle a été
   vérifiée (logout public et route summarize-restart coexistent, suites des
   deux côtés vertes) avant d'être commitée.

**Avant d'écrire dans ce dépôt : vérifier qu'aucun autre agent n'y tourne.**
`ps aux | grep -E "claude|codex"`.

---

## ⚠️ Rien n'est déployé

`boby.service` tourne le code de `main` (démarré le 2026-08-08). **Aucun
correctif de cette campagne n'est actif.** Le déploiement demande un `sudo` que
l'agent n'a pas :

```bash
sudo systemctl restart boby.service
```

Conséquence : tout re-test « sur myboby.org » observera les bugs d'origine.

**Piège de vérification** : le serveur sert `dist/web`, c'est-à-dire le
**build**, pas les sources. Modifier un `.tsx` sans relancer `npm run build` ne
change rien à ce que voient les tests e2e ou le navigateur.

---

## Ce qui a été fait, bande par bande

### P2 (26–40) — commit `4640dab`

- **26–29, 31 (a11y)** : 7 panneaux sur 12 n'avaient aucun `<h1>`, le fil de
  conversation non plus ; la colonne centrale du shell était un `<div>` sans
  landmark `<main>` ; toasts et état de génération n'étaient annoncés par
  aucune région live ; 5 champs n'avaient qu'un placeholder. **#31 était déjà
  corrigé** (l'anneau de focus existait) — verrouillé en non-régression.
- **30, 32–34** : ni description ni og:image. `.btn--success`,
  `.btn--danger-ghost` et `.btn--xs` étaient **utilisés sans avoir jamais été
  définis** — « Approuver » tombait sur le style neutre pendant que « Rejeter »
  s'affichait en aplat rouge. `.bclaude .btn` fixe `height: 36px`, ce qui
  neutralise toute variante compacte définie au seul padding. Formulaire de
  l'Atelier en HTML brut. Curseur « Tours auto » natif, libellé non lié.
- **35–39** : pagination et filtre des runs agentiques passés **en SQL** ;
  squelettes de chargement ; confirmation avant envoi coûteux avec estimation ;
  `messageCost` ignorait les messages en streaming, donc le coût affiché ne
  bougeait pas pendant une génération. **#36 et #40 étaient déjà corrigés.**

### P3 (41–47) — commit `d2f5ba1`

- **41 était déjà traité** (mesuré à 420 px : pas de débordement, tiroir
  fonctionnel).
- **42 était un vrai trou, et pire que décrit** : sous 900 px le panneau
  système est masqué et la conversation dispose de 607 px ; dès 901 px la
  grille desktop reprend ses trois colonnes et n'en laisse plus que **412 px à
  1024 px**. Élargir l'écran *rétrécissait* la lecture. Entre 901 et 1200 px le
  panneau passe en survol.
- **43** : `--fg-subtle` à 2,9:1 sur `--surface-2` en sombre. Recalibré par la
  mesure (0.540 → 0.680). Deux autres cas : bouton « Chercher » de la Mémoire
  en blanc sur l'accent (2,6:1), heure d'une conversation active à 3,7:1.
- **44–45, 47** : échelle de titre unique pour les 12 écrans ; palette de badges
  commune dont la couleur de texte tire vers `--text` (contraste tenu dans les
  deux thèmes sans écrire deux palettes) ; icône ajoutée sur Supprimer,
  Archiver, Annuler la session et Stop.

### Budget / tokens (48–49) — commit `c85bc87`

Le problème d'origine : **1 989 505 tokens contre 1 000 000 au plafond**. La
cause n'est pas un message géant — `historyTurns()` renvoyait tout l'historique,
et celui-ci repart en entier à *chaque* appel de modèle, multiplié par le
nombre de participants et de tours (débat 7 agents × 3 tours = 22 appels).

- Fenêtre glissante dans `src/server/council/history_window.ts` : tours anciens
  condensés en un tour de résumé, récents intacts, éviction si ça déborde
  encore. Le résumé est **borné au tiers du budget** — sans cette borne,
  condenser 500 tours produit un résumé de plusieurs dizaines de milliers de
  caractères et le plafond ne tient plus.
- Résumé **extractif**, pas généré par un modèle : un résumé LLM à chaque tour
  ajouterait un appel facturé à chaque envoi, et rendrait la fonction non
  déterministe donc intestable.
- Traces de runs tronquées et **référencées par identifiant**, jamais
  réinjectées en entier.
- **Plafond par mode**, réglage `context.window` (JSON). Réglage illisible ou
  absurde → valeurs par défaut, jamais un historique vide.
- UI : pourcentage de remplissage sur le compteur, alerte à 70 %, bouton
  « Résumer et repartir ».
- `POST /api/conversations/:id/summarize-restart` (#49) : conversation neuve
  amorcée par le résumé, l'ancienne intacte. Mesuré à moins d'un dixième du
  volume.

---

## Méthode qui a marché — à conserver

1. **Vérifier avant de refaire.** Sur 54 items, **6 étaient déjà corrigés**
   (#31, #36, #40, #41, et 8 des 15 P1 lors de la passe précédente). Les
   vérifier a coûté bien moins cher que les refaire, et les tests les
   verrouillent désormais.
2. **Test rouge d'abord**, y compris pour l'UI : le harnais Playwright
   (`tests/e2e/harness.mjs`) rend mesurable ce qu'on croyait subjectif —
   contraste, largeur de colonne, débordement, nom accessible.
3. **Vérifier qu'un test SAIT ÉCHOUER.** La première version du test de
   contraste passait au vert en ne mesurant **rien** : l'app définit ses
   couleurs en `oklch()`, qu'un parseur `rgb()` rejette en silence. Sonde de
   contrôle : compter les éléments réellement mesurés. La conversion passe
   désormais par un canvas.
4. Plancher avant de dire « fait » : `npm run test:all` (34/34),
   `npm run smoke` (267/267), `npx tsc --noEmit`, `npm run build`,
   `pre-commit run`, `npm run test:e2e` (56/56).

---

## Réserves assumées (écrites dans les commits)

- **#4 non reproduit en conditions réelles** (héritage P0) : cause établie par
  lecture du code et de la topologie réseau, pas par un débat 7 agents live.
- **#8 (notifications push)** : « Chrome supprime le prompt » reste une
  hypothèse, pas de navigateur pour la vérifier.
- **#48, seuil de 70 %** : le franchissement n'est pas joué en e2e. Il faudrait
  ~84 000 caractères d'historique, donc de vrais tours facturés ou une route de
  seed réservée aux tests — surface d'API non justifiée. Le calcul est couvert
  côté serveur, le câblage budget → UI par un test de bout en bout.
- **Estimation de coût (#38)** : la confirmation avant envoi est couverte par 7
  tests unitaires ; son déclenchement réel dépend des connecteurs sains, qui
  varient selon l'environnement — non joué en e2e.

## Trouvailles hors périmètre, toujours non traitées

- **`npm run test:gateway` : 11 échecs PRÉEXISTANTS** (vérifié par `git stash`
  avant toute modification). Non couverts par `test:all`, d'où leur survie.
  Chantier dédié.
- **`WorkOrderPanel.tsx` → `getSimulatedDiff()` fabrique un faux diff.** Le
  panneau « Fichiers impactés → Diff » affiche du code inventé présenté comme
  réel. Non touché (règle de chirurgie), à décider.
- `executor_allowed_roots` vaut `""` en base de production.
  `seedAllowedRootsAtBoot` l'amorcera au prochain démarrage.

---

## Commandes de vérification

```bash
cd /home/ubuntu/council-chat
git branch --show-current              # fix/audit-ticket-p0-20260810
git log --oneline -1                   # 5398086 (merge)
git status --short                     # vide
npm run build && npm run test:all      # 34/34
npm run test:e2e                       # 56/56
```

Le dépôt a un `main` LOCAL périmé : comparer à `origin/main`, jamais à `main`.

---

## Reste à faire (hors périmètre de cette campagne)

| Sujet | État |
|---|---|
| **`npm run test:gateway` : 11 échecs PRÉEXISTANTS** | Vérifiés par `git stash` avant toute modification, donc antérieurs à la campagne. Non couverts par `test:all`, d'où leur survie. Chantier dédié. |
| **`WorkOrderPanel.tsx` → `getSimulatedDiff()`** | Le panneau « Fichiers impactés → Diff » affiche un diff FABRIQUÉ, présenté comme réel. Plus grave que du code mort. Non touché (règle de chirurgie) — à décider : brancher sur le vrai diff, ou retirer le panneau. |
| **Seuil de 70 % (#48) non joué en e2e** | Il faudrait ~84 000 caractères d'historique, donc de vrais tours facturés ou une route de seed réservée aux tests. Le calcul est couvert côté serveur, le câblage budget → UI par un test de bout en bout ; le franchissement lui-même, non. |
| **Estimation de coût (#38) non jouée en e2e** | 7 tests unitaires couvrent la décision ; le déclenchement réel dépend des connecteurs sains, qui varient selon l'environnement. |
| **#4 et #8 (héritage P0)** | #4 (keepalive WebSocket) établi par lecture du code et de la topologie réseau, jamais reproduit en débat live. #8 (notifications push) repose sur une hypothèse Chrome non vérifiable sans navigateur. |
