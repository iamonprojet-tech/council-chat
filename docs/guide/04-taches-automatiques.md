# 04. Les tâches automatiques

boby sait faire travailler les IA sans que vous restiez devant l'écran. Tout ce qui écrit du
code ou dépense passe par une validation ([05](05-validations.md)) et par le garde-fou
([06](06-securite-et-budgets.md)).

## Routines (planifié)

**Gate `routines.enabled`, OFF.** Bouton Actives / Inactives de l'onglet **Routines**, ou
`POST /api/routines/enabled {"enabled": true}`. Pris en compte sans redémarrage.

Une routine se déclenche selon une expression **cron à 5 champs** (minute, heure, jour du
mois, mois, jour de semaine ; `*`, listes, plages et pas `/n`), dans le fuseau
`Europe/Paris`. Exemple : `0 8 * * 1-5` = 8 h du lundi au vendredi. Elle fait l'une de deux
choses :

- **question au council** : la question est posée à Claude et/ou Codex ;
- **notification** : un texte fixe, sans IA.

Le résultat part sur Telegram et/ou en notification push. Une routine ne lance ni code, ni
job, ni mission.

Dans l'onglet : créer, prévisualiser les 3 prochains passages, lancer tout de suite,
consulter les 50 derniers runs. Sur Telegram, `/routines` liste les routines (création
depuis l'interface seulement).

Limites : un seul run à la fois par routine, budget quotidien vérifié avant chaque appel,
run sauté si le kill switch d'autonomie est posé. Après 2 erreurs de suite, vous êtes
prévenu ; après 3, le run suivant est sauté ; après 4, la routine se désactive.

## Ordres de travail (exécution sur un projet)

Disponible. Le chemin le plus contrôlé pour faire modifier un dépôt :

1. Ajouter le dossier du projet dans **Réglages → Exécutant, dossiers autorisés**.
2. Discuter avec le council, puis taper `/wo` (ou onglet **Ordres de travail**) : un
   ordre de travail JSON est rédigé (objectif, tâches, fichiers, critères d'acceptation,
   niveau de risque).
3. **Approuver** ou **Rejeter**. Rien ne s'exécute sans approbation.
4. **Lancer** : Claude Code (par défaut) ou Codex travaille dans une **cage Docker
   rootless** sur un worktree git jetable. L'exécution directe sur la machine n'est permise
   qu'en développement (`NODE_ENV=development`).
5. Relire le diff, puis **appliquer** (fusion vers la branche d'origine) ou **jeter**.
6. **Vérification croisée** (ON par défaut) : l'IA opposée (Codex si Claude a exécuté, et
   inversement) relit les fichiers et poste un verdict PASS / FAIL par critère. Interrupteur
   dans Réglages ou `/verify`.

### Sans cage : copie isolée sur abonnement

**OFF par défaut.** Réglages → IA → « Utiliser mes abonnements, sans cage Docker » (ou
`BOBY_EXECUTOR_HOST_WORKTREE=1` côté serveur). Un dossier cible vide est initialisé en dépôt Git. La cage exige
une clé API (`ANTHROPIC_API_KEY` ou `OPENAI_API_KEY`). Ce mode fait tourner Claude Code ou Codex
sur la machine, avec votre abonnement, dans le même worktree jetable ; le diff attend toujours
votre accord avant fusion.

Ce qui protège : le worktree, le mode de permission du CLI et votre validation. Ce qui ne
protège plus : aucun conteneur. Mesuré le 29 novembre 2026 sur macOS (claude 2.1.332,
codex-cli 0.167.0) : écritures hors worktree et dans `.git/hooks` refusées pour les deux ;
Claude n'a pas de shell (fichiers seulement, donc ni `npm` ni tests) ; Codex a un shell sans
réseau et **peut lire** des fichiers hors du worktree. Ignoré si le daemon Docker dédié est
exigé.

Dans ce mode, un patch de mission ne peut pas recevoir de preuve de tests (elle exige la
cage). `POST /api/patches/:id/apply` l'applique quand même sur accord explicite
`{"allowUnverified": true}` : `git apply` dans un worktree jetable sur la machine, puis
fusion. Le patch reste marqué « non vérifié », l'accord est tracé dans l'audit, et le scan
anti-injection comme le verdict BLOCK du council restent bloquants.

## Missions (moteur « Projet »)

**Gate `engine.enabled`, OFF**, réglable en base seulement. Une fois active : mode
**Projet** du chat, onglet **Missions**, ou `POST /api/engine/run`. Le moteur fait planifier
le council, exécute dans un espace de travail du projet, fait relire par Claude et Codex
(`engine.review.enabled`, ON), vérifie (`engine.verify.enabled`, ON), tente jusqu'à 2
corrections automatiques, puis livre un patch.

- `engine.plan_approval.enabled` (OFF) : la mission s'arrête après le plan et attend votre
  approbation dans l'onglet Missions. Conseillé dès que le moteur est activé.
- Plafond de coût par mission : 6 $ (garde-fou). À 100 %, la mission s'arrête.
- `audit-self` et `evolve-self` (missions sur le code de boby lui-même) exigent
  `engine.enabled` **et** `engine.plan_approval.enabled`.

## Runs agentiques

**Gate `agentic.loop.enabled`, OFF**, réglable en base seulement. Mode **Agentique** du chat
ou `POST /api/agentic/run`. Un agent enchaîne jusqu'à 8 itérations d'outils, plafonné à 2 $
par run (`agentic.cost.max_usd_per_run`). Une action sensible met le run en pause jusqu'à
votre approbation dans l'onglet **Runs agentiques**.

## Propositions et autonomie

- **Propositions** : les workflows proposés (depuis le chat ou par le démon) attendent une
  validation dans l'onglet du même nom. Un workflow proposé depuis le chat et entièrement
  en lecture seule est exécuté sans attendre.
- **Démon d'autonomie** : gate `autonomy.daemon.enabled` (OFF, base seulement,
  **redémarrage nécessaire**). Toutes les 5 minutes, il examine santé, journaux et PRs et
  crée des propositions, annoncées sur Telegram.

## Projets

Onglet **Projets** et `GET /api/projects/templates` : modèles web-vitrine, web-blog,
mobile-expo, cli-node, fine-tune, marketing-campagne, prospection-cold.
`POST /api/projects/launch` crée un dépôt isolé et **lance aussitôt** son workflow, sans
validation initiale. Les projets interrompus se reprennent par
`POST /api/projects/lifecycle/:id/resume`.

## Jobs (depuis Telegram)

Un message libre envoyé au bot Telegram et reconnu comme une tâche crée un **job** :
analyse, validation du plan, worktree, patch, validation de livraison. Points à connaître :

- par défaut l'agent du job est un **bouchon** (`BOBY_AGENT` vide) ; un vrai Claude ou
  Codex exige `BOBY_AGENT=claude|codex` **et** la cage `BOBY_ENABLE_SANDBOX=1` (Docker
  rootless), sinon boby repasse en bouchon ;
- la validation de livraison **ne pousse rien** : le job est gelé avec un reçu, sans PR ;
- plafond par job : 0,50 $ (garde-fou) ;
- si `engine.telegram.enabled` est ON, les tâches Telegram partent au moteur au lieu des
  jobs.
