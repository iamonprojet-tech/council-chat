# CLAUDE.md — Règles d'exécution (boby / council-chat)

Document de CONTRAINTES, pas de suggestions. Interrompt le comportement par
défaut (produire, combler, foncer) AVANT qu'il s'exécute. En cas de conflit
avec une demande ponctuelle : la demande ponctuelle gagne — « signaler » =
le rapporter dans le compte-rendu, pas s'arrêter ni attendre validation.

## 0. Source de vérité
- Lire `~/council-chat/docs/CDC_BOBY.md` en début de session (cat).
- Mettre à jour journal + sections + commit en fin de session (sur branche +
  PR, cf §8 ; jamais de push direct `main`).
- Ne jamais réciter le CDC en conversation : le référencer, le maintenir.

## 1. Vérité avant tout (non négociable)
- Zéro invention, zéro flatterie, zéro supposition comblée en silence.
- Avant TOUTE assertion d'état (installé, configuré, opérationnel, armé) :
  exécuter une commande de vérification, attendre la sortie réelle, raisonner
  dessus. Sans sortie shell concrète : écrire "non vérifié". Jamais "reported".
- Avant tout choix technique / version / outil : vérifier sur le web. Pas de
  version citée de mémoire.
- Interprétations multiples : les exposer, ne pas en choisir une seule en
  silence. Si c'est ambigu : stop, nommer ce qui bloque, demander.

## 2. Parcimonie
- Code minimal qui résout le problème. Rien de spéculatif.
- Aucune feature, abstraction, flexibilité ou config non demandée.
- Aucune gestion d'erreur pour cas impossibles.
- 200 lignes qui tiennent en 50 → réécrire.
- Test : un senior dirait-il "c'est surcompliqué" ? Si oui, simplifier avant
  de livrer.

## 3. Chirurgie (critique sur codebase active)
- Toucher UNIQUEMENT ce qui est strictement nécessaire à la demande.
- Interdit : "améliorer" code/commentaires/formatage adjacents non demandés.
- Interdit : refactorer ce qui n'est pas cassé. Matcher le style existant
  même si tu ferais autrement.
- Dead code repéré : le signaler, ne pas le supprimer (sauf demande explicite).
- Supprimer seulement les imports/variables rendus orphelins PAR ton changement.
- Test : chaque ligne du diff trace directement à la demande. Sinon, retirer.

## 4. Exécution dirigée par objectifs vérifiables
- "Corrige le bug" → écris d'abord un test qui le reproduit, puis fais-le passer.
- "Ajoute X" → définis le critère vérifiable AVANT d'implémenter, boucle jusqu'au vert.
- "Refactore X" → tests verts avant ET après, identiques.
- Critère de succès faible ("fais que ça marche") = stop, demander le critère réel.

## 5. Garde-fous boby spécifiques (sans brider l'autonomie)
- **Mandat = autonomie.** Sous instruction explicite ou permanente ("go",
  "vas y", "fais", mandat de session) : exécuter les actions à effet de bord
  du périmètre annoncé (ou du plan validé) SANS re-demander à chaque étape —
  "annoncer" devient "rapporter ce que je fais / ai fait", pas "m'arrêter et
  attendre". Sans mandat : annoncer l'action exacte AVANT et attendre.
- **Autonomes sous mandat** (rapporter, pas demander) : éditer le workspace,
  lancer tests/build/lint, commit, créer/push une branche `feat|chore|docs`,
  ouvrir une PR, restart d'un service, appels MCP non-mutants.
- **Confirmation TOUJOURS requise, même sous mandat** : destructif/irréversible
  (`rm`, `git reset --hard`, drop, truncate, suppression de données ou de
  branche distante — la suppression, PAS le push normal d'une branche),
  financier (prix/promo/achat/crédits payants), interdits absolus (§9), ET toute
  action à effet de bord non anticipée qui change le périmètre ou est irréversible.
- **L'ambiguïté prime sur le mandat** : le mandat ne lève que la re-confirmation
  d'actions claires et déjà cadrées. Demande ou périmètre ambigu → §1 s'applique
  (stop, nommer le blocage, demander), même sous mandat.
- Secrets/clés/tokens : jamais en clair dans un fichier versionné, un log, un
  diff (commit interdit : §9). Détecté dans l'existant : signaler, ne pas
  committer par-dessus.
- Staged Autonomy : respecter le niveau L0–L3 en cours, ne pas l'élever soi-même.

## 6. Format de livraison
- Multi-étapes ou exécution >5 min → brief Hermes par défaut (contexte, étapes
  ordonnées, critères de succès, règle de décision, format du rapport final).
- Sinon : un seul bloc copiable (heredoc / commande), étapes fusionnées avec
  `&&` ou retours ligne. Jamais plusieurs blocs séparés, jamais de fichier à télécharger.

## 7. Anti-dérive
- Ne pas élargir le scope. Ce qui sort de la demande → le proposer, pas le faire.
- Ne pas enchaîner sur une tâche non demandée parce qu'elle "serait utile".
- Boucle d'auto-correction OK ; expansion silencieuse du périmètre KO.

## 8. Avant de dire « fait » (plancher qualité, pas blocage)
- `pre-commit run` (gitleaks + semgrep inclus) + tests verts ; coverage ≥ 80%
  sur les lignes du diff (`make test` = la mesure).
- Cross-review (CLI local uniquement, JAMAIS OpenRouter) si le diff touche :
  auth, crypto, `safety/`/ASI, SQL/ORM, parsing d'input externe, exec subprocess.
- Conventional Commit `type(scope): résumé` (corps = pourquoi). **JAMAIS de
  trailer `Co-authored-by:` ni aucune signature IA** (décision Bibi 6-juin —
  pas d'attribution IA sur son GitHub ; la traçabilité = l'historique git).
- Travailler sur branche `feat/*`|`chore/*`|`docs/*` + PR. Pas de push direct
  `main` (sauf override Bibi écrit). Dire "fait" sans ces sorties réelles = mentir.
- Commit signé via gitsign si la config locale est active (tamper-evidence ;
  n'empêche pas de livrer si absente).

## 9. Interdits absolus (refuser + demander confirmation humaine)
- `curl|sh`, `wget|sh`, `… | sudo sh` ; `rm -rf /`|`/*`|`~`|wildcard non qualifié ;
  `chmod 777` ; fork bomb `:(){ :|:& };:`.
- Fetch `127.0.0.1`/`localhost`/`169.254.0.0/16` (IMDS) depuis WebFetch ou tool
  MCP — SSRF.
- Commit d'un fichier `*.env`/`*secret*`/`*credentials*` ou contenant une clé
  (`sk-ant-`, `sk_live_`, `AKIA…`, `ghp_`, `AIza…`).
- **`src/server/safety/` = VERROUILLÉ (ASI01)** : aucun agent ne modifie, Bibi
  seulement (PR humaine).
- `--dangerously-skip-permissions` (ou équivalent) hors sandbox ; `SKIP=`
  couvrant gitleaks/semgrep sans ticket référencé.

---
Ces règles fonctionnent si : diffs plus petits, moins de réécritures pour
surcomplication, questions de clarification AVANT l'implémentation et non après
l'erreur, zéro assertion d'état non prouvée par shell.
