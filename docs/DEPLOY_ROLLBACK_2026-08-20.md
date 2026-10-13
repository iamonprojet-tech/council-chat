# Contexte applicatif de la bascule

Révision 3.

> **La bascule de cette release est exécutée par un RUNBOOK OPÉRATEUR EXTERNE,
> qualifié et audité séparément.** Ce dépôt ne fournit aucune commande de
> déploiement ni de rollback, et ce document n'en décrit aucune.
>
> Une révision précédente livrait un orchestrateur (`driver_cli.ts` et ses
> briques) présenté ici comme le moyen d'arrêter et de basculer Boby. Il a été
> **retiré du candidat** : il était structurellement inapte à cette release —
> il basculait par `git checkout` d'un commit alors que le candidat qualifié
> est un *tree* d'index sans commit autorisé ; son `repoPath` désignait
> contradictoirement le candidat et la production ; il ne faisait ni
> sauvegarde, ni build, ni installation systemd/Docker, ni restauration des
> données ; son retour arrière ne stoppait pas le processus candidat avant de
> remettre l'ancien code ; et il exposait le candidat avant vérification.
> Le décrire comme un rollback opérationnel aurait été un mensonge outillé.

Ce qui suit est donc uniquement le **contexte applicatif** que l'opérateur doit
connaître : comment la dégradation est calculée, ce que le boot rattrape, et ce
que le runbook externe doit constater. Les critères ci-dessous sont des
constats à faire, pas des commandes fournies par le dépôt.

## 1. Ce qui a échoué, et ce qui manquait à la première correction

### 1.1 Boucle des jobs

Cinq jobs historiques en `AWAITING_DEPLOY_APPROVAL` portent un payload sans reçu
deploy v2. Relevés en lecture seule sur `data/council.sqlite`, ils ne sont **pas
identiques** — la première version de ce document l'affirmait à tort :

| job | `diff_bytes` | `council_run` | worktree |
|---|---|---|---|
| `1e0e2151-…` | 600 | absent | `?? boby-task.md` |
| `34f2e8a0-…` | 601 | absent | `?? boby-task.md` |
| `774d1f0f-…` | 508 | `true` | `A  boby-task.md` |
| `dd234f2e-…` | 364 | `true` | `A  boby-task.md` |
| `e67e5645-…` | 371 | `true` | `A  boby-task.md` |

Sur leurs cinq `boby.deploy.gate`, **trois sont déjà `approved`** et deux
`pending` ; les cinq portent un `tg_message_id`, donc un clavier inline encore
vivant côté Telegram.

`advanceAwaitingDeployNotification` levait pour chacun, à chaque tick de 100 ms :
~49 erreurs/seconde, sans issue. La première correction a fermé cette boucle mais
a publié la dégradation **en RAM**, ce qui produisait un faux vert après crash,
un vert systématique après redémarrage, et jamais de vert après résolution.

### 1.2 Course du rollback systemd

`boby.service` sort avec le statut 255 pendant l'arrêt → `failed` → `OnFailure`
→ `boby-docker-reset.service` → `systemctl start boby.service`.
`systemctl --runtime mask` n'y pouvait rien : il écrit dans
`/run/systemd/system`, moins prioritaire que `/etc/systemd/system`. Et le script
posait `reset_masked=1` **sans jamais l'observer**.

L'incident est établi et reste d'actualité : **un `systemctl stop` nu sur
`boby.service` peut se solder par un redémarrage automatique.** C'est une
contrainte que le runbook opérateur doit traiter, et qu'aucun code de ce dépôt
ne traite plus : la barrière systemd qui l'adressait a été retirée avec
l'orchestrateur, faute d'avoir jamais été éprouvée sur un systemd réel.

## 2. Santé et politique de bascule

**La dégradation est DÉRIVÉE, jamais publiée.** `degraded` est calculé à la
demande depuis `jobs.current_state='FROZEN'` + le payload du dernier event,
confronté aux acquittements durables (`src/server/health/degradation.ts`). Il
n'existe donc plus de fenêtre entre « c'est vrai » et « c'est signalé ».

Conséquences directes, toutes couvertes par des tests :

| Situation | Comportement |
|---|---|
| crash entre l'écriture `FROZEN` et la santé | reste **dégradé** — l'event EST le signal |
| redémarrage, quarantaines non résolues | reste **dégradé** |
| résolution humaine (`/resume`) | **reverdit sans redémarrage** |
| quarantaine attendue et acquittée | non dégradant, mais toujours **comptée et visible** |
| acquittement au motif divergent, ou périmé | **redevient dégradant** |

**Les cinq jobs historiques sont déclarés** dans
`deploy/release/quarantine-policy.json` : job par job, avec le motif attendu et
les payloads observés. Le boot applique cette politique de façon idempotente
(`src/server/jobs/boot.ts`). Un acquittement est nominatif, lié au motif, et
**expire** — une politique absente ou périmée n'acquitte rien, et la gate refuse.

Les compteurs `maxDeployAdvanceAttempts` sont **durables**
(table `job_advance_state`) : la borne vaut désormais entre redémarrages.

## 3. Reprise d'un job

`/resume` ne repart plus d'un worktree hérité. `createJobWorktree` exige un
worktree **propre**, sinon il le détruit et le recrée, puis **prouve** la
propreté (`git status --porcelain=v1` vide) ; `WORKTREE_READY` porte
`worktree_clean`, `worktree_recreated` et `worktree_dirty_before`.

C'est nécessaire parce que `freezePatchForApproval` photographie le disque avec
`git add -A` sur un index temporaire : un `?? boby-task.md` laissé par un run
précédent entrerait sinon dans le tree, le diff et le reçu, indiscernable d'un
patch neuf — et le commit figé étant une fonction pure de (tree, base, jobId),
deux cycles rendraient un reçu bit-à-bit identique.

`advancePatchReady` a désormais le même backoff borné et la même quarantaine que
l'avancement deploy : un gel de patch structurellement impossible ne peut plus
être retenté toutes les 100 ms avec un `git fsck --strict --full` à chaque tour.

## 4. Approvals Telegram

L'ordre du clic est inversé : **pré-validation → décision → application → et
seulement alors** édition du message et « enregistré ».

- `describeApprovalAction` refuse en amont, sans rien consommer : job en
  quarantaine, reçu v2 absent, identité périmée, transition illégale. L'approval
  reste `pending`, les boutons restent en place, et l'utilisateur reçoit le motif.
- Un échec d'application n'est plus avalé : ni retrait de boutons, ni
  « enregistré » ; le message dit « décision enregistrée mais NON appliquée ».
- La mise en quarantaine **expire** les approvals encore ouvertes du job, et le
  boot rattrape celles qu'un crash aurait laissées.

### 4.1 « Enregistrée » ne voulait pas dire « appliquée »

Le clic faisait deux écritures dans deux transactions distinctes :
`decideApproval` (`UPDATE … WHERE status='pending'`) puis la transition du job.
Entre les deux, rien. Si la transition échouait — ou si le process mourait —
l'approval était **brûlée** : le clic suivant tombait sur « Déjà décidée », et
plus aucun chemin ne pouvait produire l'effet demandé par l'humain.

`appendRunEvent` ouvrant son propre `BEGIN IMMEDIATE`, et SQLite refusant les
transactions imbriquées, envelopper les deux écritures aurait voulu dire
réécrire la primitive d'écriture la plus critique du dépôt pour un correctif de
bordure. On prend l'autre voie : un **état durable de réconciliation**
(`src/server/jobs/approval_application.ts`, table `approval_applications`),
écrit AVANT que l'approval soit consommée.

| État | Signification | Effet d'un nouveau clic | Effet du boot |
|---|---|---|---|
| `intended` | intention durable, application jamais tentée | rattrape | rejoue le chemin d'application |
| `applying` | **verrou** : une tentative est en cours | refusé (« déjà en cours ») | rouvert — son détenteur est mort |
| `failed` | application tentée et refusée, motif écrit | rattrape | rejoue, ou redit le refus |
| `applied` | transition écrite | **rien** — « Déjà appliquée » | ligne non examinée |

`applying` n'est pas cosmétique : la prise de tentative est un **CAS**
(`UPDATE … SET state='applying' WHERE state IN ('intended','failed')`), donc de
deux processus concurrents un seul obtient la tentative. La version précédente
se contentait d'un `attempts + 1` : les deux l'obtenaient. Le prix de ce verrou
est qu'un process mort en `applying` le laisserait fermé pour toujours — d'où le
rattrapage au boot, qui est **obligatoire** et non optionnel.

**Rien ne reste silencieux.** `reconcileApprovalApplicationsAtBoot()` tourne à
chaque démarrage, avant `pipeline.start()`, et ne laisse en sortie que `applied`
ou `failed` avec un motif ; les refus sont journalisés en `error` et tracés dans
l'audit. Une décision humaine enregistrée sans effet est donc redite à chaque
démarrage jusqu'à ce qu'elle aboutisse ou soit annulée.

**La preuve « déjà appliqué » porte sur l'HISTORIQUE**, pas sur l'état courant.
Exiger `currentState === target` faisait qu'un job approuvé puis passé de
`ROUTED` à `WORKTREE_READY` n'était plus reconnu comme appliqué : la reprise
aurait tenté de réécrire une transition déjà faite, l'aurait trouvée illégale,
et l'aurait signalée comme un échec. Un job qui a AVANCÉ est au contraire la
preuve la plus forte que la décision a produit son effet. `approve` et `defer`
d'une gate deploy visant tous deux `FROZEN`, l'identité de la décision est
vérifiée en plus de la cible.

**Le clavier inline est un fait durable.** Son retrait est un appel réseau : il
échoue. `keyboard_cleared` porte le constat, retenté au clic suivant et à chaque
démarrage (`clearPendingApprovalKeyboards()`, après `initTelegram`). Un clavier
vivant sur une approval consommée invite un clic qui ne peut plus rien produire.

`receipt_key` scelle l'identité de ce qui a été approuvé (id, kind, sujet,
payload canonique — donc `diff_sha256`, `commit_sha`, `tree_sha` pour un reçu
deploy). Une reprise n'est acceptée que sur le **même** reçu et la **même**
décision ; un bouton portant une autre décision est refusé sans consommer de
tentative. `claimApplicationAttempt` refuse dès l'état `applied` : c'est ce qui
fait « exactement une fois » et non « au moins une fois ».

Deux avalements ont disparu du bridge :

- `onApprovalDecided` ne rend plus un booléen que l'appelant ignorait. Il rend
  `{transitioned, alreadyApplied}` — ou il **lève** ;
- une `IllegalTransitionError` n'est un succès que si le job porte **déjà** la
  décision, posée par **cette** approval (prouvé sur l'`approval_id` de
  l'event). Sinon elle est propagée. L'ancienne version rendait `true` pour
  toute transition refusée « par idempotence » : un job annulé par une autre
  voie, un job en quarantaine ou un graphe qui a évolué étaient tous annoncés
  « enregistré ».

## 5. Bascule : runbook opérateur externe

Le dépôt ne fournit **aucune** commande de bascule ni de rollback. La séquence
est celle du runbook opérateur, qualifié et audité hors de ce dépôt.

Ce que le candidat impose au runbook, et qui n'est pas négociable :

| Contrainte | Pourquoi |
|---|---|
| Le candidat est un **tree d'index staged**, sans commit autorisé | aucune bascule ne peut donc se faire par `git checkout <commit>` |
| **Sauvegarde complète avant tout geste**, données comprises | le rollback de cette release est une **restauration des données pré-bascule**, pas une simple permutation d'arbre |
| **Arrêter le processus candidat avant** de remettre l'ancien code | sinon l'ancien arbre est servi par un processus qui exécute encore le nouveau |
| **Ne pas exposer le candidat avant vérification** | l'ingress ne s'ouvre qu'après le constat de santé du §6 |
| `boby.service` peut **redémarrer tout seul** à l'arrêt | cf. §1.2 : `OnFailure` → `boby-docker-reset.service` → `systemctl start` |
| Build, installation systemd/Docker et migration de données sont **à la charge du runbook** | rien de tout cela n'existe dans le dépôt |

Les §6 à §8 énumèrent les **constats** que le runbook doit faire. Ce sont des
critères, pas des outils.

## 6. Gate post-bascule

Un HTTP 200 ne suffit pas :

```
GET /api/health  →  200  ET  body.ok === true  ET  body.degraded === false
```

sur les quatre chemins (local, `myboby.org`, `www`, Funnel). Le détail est sur
`/api/health/degradation` (authentifié). Un `degraded:true` est un motif de
rollback.

C'est le seul point où le dépôt aide vraiment : `degraded` est **dérivé** de
l'état durable (§2), donc ce constat est fiable même après un crash. Le relevé
lui-même est à la charge du runbook.

## 7. Prérequis Docker — à constater par l'opérateur

Ces contrôles étaient portés par `docker_preflight.ts` / `docker_collect.ts`,
retirés avec l'orchestrateur : **aucun code du dépôt ne les exécute plus**. Ils
restent la liste de ce que le runbook doit vérifier, parce que chacun a été
établi sur une observation réelle de cet hôte :

- `DOCKER_IGNORE_BR_NETFILTER_ERROR` **interdit**, quelle que soit sa valeur ;
- identité **et signature** du module : empreinte du `.ko.zst`, `srcversion`,
  `vermagic`, `sig_id`/`signer`/`sig_key`/`sig_hashalgo`, et surtout l'égalité
  entre la `srcversion` du fichier et celle du module **chargé** ;
- configuration daemon qualifiée : `iptables=true`, `ip6tables=true`,
  `userland-proxy=false` ;
- daemon lancé avec `--bridge=none` ou `--iptables=false` **refusé** : c'est la
  configuration de la gate P0, elle ne qualifie pas le réseau réel ;
- sysctls `bridge-nf-call-*` **par namespace** à `1`, lus dans le netns du
  daemon dédié — à ne pas confondre avec l'hôte (`1`) ni avec le netns du Docker
  partagé (`0`) ;
- options `nf_call_*` **par pont** à `0`, et **liste vide REFUSÉE** : sur cet
  hôte, `ip -d -j link show type bridge` rend `[]` dans le namespace hôte alors
  que le namespace enfant du rootlesskit en porte vingt. Un collecteur qui se
  trompe de namespace produit exactement `{}` ;
- runtime Docker **partagé** comparé avant/après sur les dix champs du relevé
  archivé, inventaire trié des conteneurs compris.

La lecture des ponts se fait par
`nsenter -t <pid> -U -n ip -details -json link show type bridge`. La voie
`/sys/class/net/<br>/bridge/nf_call_*` est inapplicable : `sysfs` est lié au
netns au moment du montage et ne suit pas `nsenter -n`. Une liste de ponts vide
n'est pas un succès, c'est le symptôme d'une lecture faite dans le mauvais
namespace.

## 8. Rétro-migration de la base — à constater par l'opérateur

Ces contrôles étaient portés par `db_collect.ts` / `db_rollback_policy.ts`,
retirés avec l'orchestrateur : **aucun code du dépôt ne les exécute plus**. Le
rollback de cette release passe de toute façon par la **restauration de la
sauvegarde de données prise avant la bascule**, ce qui est plus fort que toute
rétro-migration. Ce que le runbook doit constater : `integrity_check` =
`ok`, `foreign_key_check` = 0, aucune table métier `continuity_*`, aucun trigger
continuity — le filtre sur `engine_runs` porte sur `sql LIKE '%boby_continuity_%'`
pour ne pas rejeter un trigger légitime de l'ancien code — et aucune migration
appliquée. Un retour arrière qui détruirait des données doit être refusé, pas
subi.

**`continuity_schema_migrations` est CONSERVÉE**, vide et de schéma exact.
Compatibilité empirique : la production tourne sur l'ancien code avec cette table
depuis le 2026-08-20T14:24Z, `NRestarts=0`.

Trois tables sont ajoutées par ce candidat : `job_advance_state`,
`job_quarantine_acks` et `approval_applications`. Comme le journal continuity,
elles sont **compatibles avec un retour à l'ancien code** : aucune n'a de clé
étrangère, de trigger, ni de référence dans l'arbre déployé de l'ancienne
version, qui les ignore purement et simplement. Un rollback par restauration de
la sauvegarde pré-bascule les fait disparaître avec le reste ; un rollback par
simple remise en place de l'ancien arbre les laisse en place, inertes. Les deux
issues sont sûres, et c'est ce que verrouille le test de compatibilité.

## 9. Limite de preuve

Ce candidat est **applicatif**. Ce qu'il prouve : la dégradation dérivée, la
reprise des jobs, la quarantaine acquittable, et le registre durable des
décisions Telegram (§4). Ce qu'il ne prouve pas, et ne prétend plus prouver :

- **aucun systemd réel n'a jamais été modifié ni éprouvé** par ce dépôt ;
- **aucun préflight Docker ni base n'est exécuté** par le code livré ;
- **aucune commande de bascule ou de rollback n'est fournie**.

Tout cela relève du runbook opérateur externe. Le dépôt ne doit pas être lu
comme un outil de déploiement.
