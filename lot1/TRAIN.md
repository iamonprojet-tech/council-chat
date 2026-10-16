# Train audit lot 1 — corrections après revue

Branche `train/audit-l1-20261017`, PR #341. Base de cette intervention : `3bbffef1af32ccba1614aee538eeb0c700ed37b7`. Travail limité à ce worktree, aucune fusion ni production.

## Trois échecs CI

Les trois tests ont échoué seuls avant correction. Le code produit conserve les contrats voulus par l’audit :

- **Kill switch** : L01 remplace 503 par un refus métier 403 explicite avant stockage, comme les autres routes bloquées. Le test exige désormais aussi `ok=false`, le message du kill switch et l’égalité des tables serveurs MCP, clés et activations avant/après. Aucun verrou contourné.
- **Marketplace** : les anciennes réponses 200 pour Fly.io sans adaptateur et GitHub natif décrivaient précisément les défauts L01. Les assertions demandent 409 et leurs erreurs explicites ; Fly.io ne doit rien enregistrer. E2B, réellement adapté, reste attendu fonctionnel.
- **Annonce des fichiers** : le test utilisait un débat à une seule IA, désormais refusé par L35 avant appel. Deux participants entièrement simulés remplacent cette fixture invalide. Les deux doivent recevoir les fichiers désignés, dans la limite de taille ; rattachement, non-répétition et isolation restent vérifiés.

Commandes isolées avant/après, chacune code 1 puis code 0 :

```sh
node --test --test-force-exit --test-timeout=30000 --test-name-pattern='kill switch off : bloque' src/server/mcp/external/kill_switch.test.ts
node --test --test-force-exit --test-timeout=30000 --test-name-pattern='annonce dans le tour' src/server/conversation_files_annonce.test.ts
node --test --test-force-exit --test-timeout=30000 --test-name-pattern='marketplace — inconnu' tests/server/coverage_99_backend.test.ts
```

Les trois fichiers complets passent : 3/3, 9/9 et 9/9, soit 21/21. Chaque processus utilise sa base temporaire isolée et nettoyée. Détails locaux : `preuves-train/SERVEURS.md` et journaux `*-avant.log`, `*-apres.log`, `*-fichier-complet.log`.

## Courses d’interface

**A — Exécution après A → B → A.** État d’exécution conservé par identifiant d’ordre, y compris journaux et statuts reçus hors écran. Le retour restaure le run et son bouton Arrêter sans dépendre d’un nouvel événement. Une réponse de lancement tardive est rattachée à son ordre. Les événements d’un autre ordre ne déclenchent ni affichage ni son dans le panneau courant. La conservation est en mémoire de la page : un rechargement intégral n’est pas couvert par ce cache ; aucune API de lecture des runs n’a été ajoutée.

**B — Plusieurs fichiers et réconciliation tardive.** Reproduction navigateur : deux dépôts réussis mais un seul ID dans le message WebSocket. Les IDs calculés par `sendWithFiles` sont désormais transmis explicitement jusqu’au payload, sans relire un store remplacé entre-temps. Les seuls IDs envoyés sont retirés du store. Le retrait d’un fichier déjà déposé est verrouillé pendant l’envoi, comme celui d’un fichier local, pour ne pas contredire cette liste figée. Le test retarde une lecture vide jusqu’après le premier dépôt, puis vérifie les deux IDs et le rattachement des deux documents au même message.

## Vérifications

Environnement mesuré : macOS/Darwin, Node 26.3.0. Aucun compte ni fournisseur réel utilisé. Les journaux et captures restent locaux sous `lot1/preuves-train/`, exclus du commit.

| Commande | Résultat |
|---|---|
| `npx tsc --noEmit` | code 0 sur le code final (`p2a-tsc-definitif.log`) |
| `npm run test:web` (`node --test src/web/lib/*.test.ts`) | 449/449 (`web.log`) |
| `npm run check` | code 0 |
| `node --test --test-force-exit --test-timeout=30000 <chacun des trois fichiers serveur ci-dessus>` | 21/21 au total |
| `TMPDIR=/tmp node --test --test-timeout=180000 tests/e2e/audit_l1_l00.e2e.test.mjs tests/e2e/audit_l1_l37.e2e.test.mjs` | 29/29 (`p2a-suite-definitive.log`) |
| `TMPDIR=/tmp node --test --test-timeout=120000 tests/e2e/audit_l33.e2e.test.mjs tests/e2e/audit_l34.e2e.test.mjs` | 9/9 (`fichiers-e2e.log`) |
| `TMPDIR=/tmp node --test --test-timeout=180000 tests/e2e/audit_l01.e2e.test.mjs tests/e2e/audit_l02.e2e.test.mjs` | 6/6 (`catalogue-integration-apres.log`) |
| `TMPDIR=/tmp node --test --test-timeout=180000 tests/e2e/audit_l01.e2e.test.mjs tests/e2e/audit_l02.e2e.test.mjs tests/e2e/audit_l35.e2e.test.mjs` | L35 1/1 ; anciens tests catalogue rouges avant adaptation (`catalogue-debat-e2e.log`) |

Total des parcours corrigés et concernés : **45 E2E verts** (29 + 9 + 6 + 1). Une relance du parcours visuel L01, après stabilisation du fondu du dialogue, passe aussi 1/1. Captures locales L01 : 12 ; L02 : 4, dont mobiles inspectées.

Le premier essai de la course B échouait sur un sélecteur de test incorrect ; il est conservé dans `p2b-rouge.log` et ne constitue pas la preuve du défaut. La vraie reproduction est `p2b-rouge-assertion.log` : un seul ID reçu pour deux dépôts réussis. Le retrait concurrent d’un fichier déjà déposé a aussi une assertion rouge dédiée (`p2b-retrait-rouge.log`).

## Contrôles de dépôt et limites

- Pré-commit ciblé sur les 12 fichiers du changement : code 0, y compris formatage, gitleaks et les trois configurations Semgrep (`precommit-final.log`). La première exécution chevauchait les dernières éditions de tests et a signalé un changement de fichiers ; elle a été refaite une fois le code figé.
- `gitleaks git --staged --redact .` : code 0, aucune fuite.
- `semgrep --config=p/security-audit --error --timeout=60 --jobs=2` sur les neuf fichiers code/tests modifiés : code 0, 22 règles, zéro finding (`semgrep.log`).
- Analyse globale en lecture : `SKIP=trailing-whitespace,end-of-file-fixer,mixed-line-ending pre-commit run --all-files` échoue sur des findings hors diff (dont `desktop/scripts/stage-server.mjs` et `tests/eval/skills_library/scenarios.ts`). Les trois hooks de réécriture sont exclus de cette seule passe globale pour préserver les fichiers hors périmètre ; ils passent sur le diff ciblé. Aucun scan de sécurité sauté. **Ce résultat ne valide pas le contrôle global complet.**
- `TMPDIR=/tmp make test BASE_REF=3bbffef1af32ccba1614aee538eeb0c700ed37b7 TARGET_REF=INDEX` : code 2, build isolé impossible car `/usr/bin/bwrap` absent (`make-test-index.log`). Couverture du diff non mesurée. Le premier essai, avant indexation, avait été refusé pour worktree non indexé ; journal conservé.
- Relecture indépendante du diff final favorable : `preuves-train/revue.md`. Les changements produit portent sur l’état client et le passage des IDs existants ; aucune modification d’authentification, SQL serveur, parsing d’entrée ou lancement de processus. Pas de nouvelle revue croisée CLI pour ce diff. Les réserves historiques des PR parentes ne sont pas effacées par cette intervention.
- Persistance du suivi executor : mémoire de la page uniquement. Retour A → B → A prouvé ; restauration du run après rechargement complet non implémentée dans ce correctif.
- Validation Linux/Node 22 et résultat de la nouvelle CI distante non certifiés par ces campagnes locales.

## Publication et nettoyage

Corrections réparties en deux commits directs sur le train : `b5fea11b` aligne les tests sur les contrats audités ; le commit suivant corrige les courses et contient ce bilan. Publication vers `train/audit-l1-20261017` uniquement ; PR existante [#341](https://github.com/iamonprojet-tech/council-chat/pull/341). Aucune fusion, aucun déploiement, aucune modification de `src/server/safety/`.

Les harnais ont fermé navigateurs et serveurs puis supprimé leurs bases jetables. Contrôle final des ports 9100–9106 : aucun listener. Les bases explicites des tests serveur ont été nettoyées. Les reproductions négatives et les journaux de contrôles bloqués restent conservés.
