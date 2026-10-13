# 03. Le council

Le council, c'est plusieurs IA dans un même fil. On choisit les participants (pastilles,
`@nom` ou `@Tous`), un mode, puis on écrit.

## Les modes

Le sélecteur propose six modes ; une conversation s'ouvre en **Direct**.

| Mode | Ce qui se passe | Disponibilité |
|---|---|---|
| **boby** | boby classe la demande : une question part au council, une action part au moteur « Projet » | disponible ; la partie action exige `engine.enabled`, sinon elle est traitée comme une question |
| **Direct** | Les IA sélectionnées répondent en parallèle, une fois chacune | disponible |
| **Débat** | Round 1 indépendant, lecture du consensus, round 2 de critiques croisées, round 3 : synthèse par un juge choisi dans le composer | disponible |
| **Discussion** | Les IA se donnent la parole à tour de rôle (une `@mention` oriente le tour, une IA peut passer), puis un scrutin de consensus clôt l'échange. Curseur « Prises de parole max » de 1 à 10 | disponible |
| **Agentique** | Un agent seul enchaîne plan, appel d'outil, observation, correction | gate `agentic.loop.enabled` OFF : le mode répond « désactivé » |
| **Projet** | Le moteur : plan par le council, exécution, revue, livraison d'un patch | gate `engine.enabled` OFF : le mode répond « désactivé » |

Les modes **Groupe** (chaque IA répond à son tour en voyant les précédentes) et **Boss**
(un chef propose, des auditeurs critiquent, le chef synthétise) ne sont plus dans le
sélecteur ni dans la palette ⌘K, mais restent actifs pour les conversations existantes. En
Boss, le chef est le chef configuré (Claude par défaut) s'il est sélectionné et disponible,
sinon Claude, Codex puis Gemini, sinon le premier participant disponible ; les autres sont
auditeurs (5 par défaut, 8 au plus).

Le bouton **« Équipe Claude · Codex · Kimi »** du composer sélectionne ces trois IA et passe
en Discussion.

Le bouton **« Partager les pensées entre IAs »** (Groupe, Débat, Discussion) laisse chaque IA
voir le raisonnement des autres. Le mode **Chatham House** (gate
`council.chatham_house.enabled`, OFF) anonymise le round 2 du débat et coupe ce partage.

Avant un envoi coûteux, et toujours en mode Projet, une fenêtre affiche le coût estimé et
demande confirmation.

## Le composer

| Saisie | Effet |
|---|---|
| `@nom`, `@Tous` | sélectionne un ou tous les participants |
| `$nom` | joint une skill au message (voir plus bas) |
| `/wo` | génère un ordre de travail ([04](04-taches-automatiques.md)) |
| `/search <question>` | recherche Perplexity |
| `/verify` | bascule la vérification croisée après exécution |
| `/cost` | coût estimé de la conversation, total et par IA |
| `/clear` | nouvelle conversation |
| `/test-push` | notification de test sur les appareils abonnés |

Entrée envoie, Maj+Entrée va à la ligne.

**Pas de pièce jointe** : on ne peut pas joindre un fichier ni une image. Déposer un chemin
de dossier sur le composer définit le **dossier de contexte**, lu en lecture seule par les
IA ; il doit faire partie des dossiers autorisés de l'exécutant.

## Dictée

Un bouton micro apparaît dans le composer quand le navigateur gère la reconnaissance vocale
(Chrome, Safari iOS). La reconnaissance se fait dans le navigateur, en français par défaut.
Le texte dicté s'ajoute au brouillon et **n'est jamais envoyé tout seul** ; Entrée arrête
l'écoute sans envoyer.

## Vie d'une conversation

- **Repartir d'ici** (sur un message terminé) : crée une conversation « variante » avec les messages
  jusqu'à celui-ci ; l'original n'est pas modifié.
- **Résumer et repartir** : quand le contexte atteint 70 % du budget, un bandeau le propose.
  Le résumé est mécanique (sans IA) et ouvre une conversation « suite ».
- **Renommer**, **Archiver** (réversible) : menu de la conversation. Le titre est tiré
  automatiquement du premier message.

Au-delà de la fenêtre de contexte de chaque mode (120 000 caractères par défaut, 40 000 en
débat), les anciens tours sont condensés.

## Mémoire

- **Mémoire v2** (ON par défaut) : index plein texte du code, de la doc, de git et des
  conversations, réindexé toutes les heures et injecté quand c'est pertinent. Interrupteur
  sur la page Mémoire ; `BOBY_MEMORY_V2_ENABLED=0` la coupe au niveau du serveur.
- **Mémoire projet** : notes attachées à un projet, injectées dans les conversations de ce
  projet (Studio → mémoire projet, ou l'API `/api/projects/:id/memory`).
- **Contexte boby** (ON) : le fichier `BOBY_AGENT_CONTEXT.md` est injecté dans le prompt.

## Skills

Une skill est une procédure écrite dans `data/skills/<nom>/SKILL.md`. La page **Mémoire**
les liste avec leur statut (active, stale après 30 jours sans usage, archived).

- Lire, créer et gérer les skills : disponible.
- **Injection dans les prompts** : gate `skills.enabled` (OFF). Une fois activée, les skills
  marquées `alwaysApply` sont injectées à chaque tour (5 au plus), et `$nom` en joint une à
  la demande (3 par message au plus).
- **Écriture par les IA** : gate `skills.agent_write.enabled` (OFF).
- **Archivage automatique** : gate `skills.auto_archive.enabled` (OFF).

Les trois gates se basculent sur la page Mémoire.

### Bibliothèque fournie avec boby

Au démarrage, boby copie dans `data/skills` douze skills adaptées en français de
[mattpocock/skills](https://github.com/mattpocock/skills) (licence MIT, voir
`THIRD_PARTY_NOTICES.md`). Elles naissent `draft` : une skill n'est injectée qu'une fois activée sur la
page Mémoire, et seulement si `skills.enabled` est ON. Ton fichier gagne toujours : une
skill que tu as modifiée n'est jamais écrasée, une skill dont tu as supprimé le dossier n'est
pas réinstallée. Gate `skills.bundled.enabled` (ON), voir [08](08-reglages-et-gates.md).

Toutes s'utilisent par `$nom` en tête ou au fil du message.

| Skill | Pack | Usage |
|---|---|---|
| `$grill-me` | général | Fait éprouver un plan : questions numérotées par tours, avec ta réponse recommandée, jusqu'à compréhension partagée. Pas de solution avant la fin. |
| `$grilling` | général | Même procédure, pour une idée ou une décision (« challenge-moi »). |
| `$to-questionnaire` | général | Transforme une décision que tu ne peux pas trancher seul en questionnaire Markdown pour la personne qui sait. |
| `$teach` | général | Apprentissage sur plusieurs séances : mission d'abord, puis leçons courtes, ressources, fiches d'apprentissage. |
| `$handoff` | général | Document de passation pour qu'un autre agent reprenne, secrets masqués, skills suggérées. |
| `$tdd` | ingénieur | Rouge → vert : seams convenus, un test qui échoue avant le code, une tranche à la fois. |
| `$diagnosing-bugs` | ingénieur | Diagnostic d'un bug : boucle de reproduction qui rougit d'abord, puis hypothèses, instrumentation, correctif et test de non-régression. |
| `$code-review` | ingénieur | Revue d'un diff sur deux axes séparés : standards du dépôt et conformité à la spec. |
| `$to-spec` | ingénieur | Transforme la conversation en spec (problème, solution, récits utilisateur, décisions, hors périmètre), sans interrogatoire. |
| `$implement-spec` | ingénieur | Orchestration d'une spec découpée en tickets : branche d'intégration, frontière du graphe, `tdd` par ticket, `code-review` final. |
| `$triage` | ingénieur | Triage d'issues et de PR : rôles canoniques, vérification, notes `needs-info`, briefs d'agent. |
| `$pr` | ingénieur | Description de PR : Résumé (schéma ou diff), Preuves avant / après, Danger de merge. |

Une skill pèse entre 1 400 et 12 500 caractères ; le budget est de 3 `$` par message et
32 000 caractères au total, une invocation qui dépasse est refusée et non tronquée. Preuves
d'exécution réelle (avec / sans skill) : `tests/eval/skills_library/results/SYNTHESE.md`.

## Réglages fins du council

Ces gates ne se changent qu'en base (voir [08](08-reglages-et-gates.md)) :

- `council.consensus.enabled` (ON) : bulle de consensus en débat ;
- `council.consensus_gate.enabled` (ON) : scrutin de fin de discussion ;
- `council.fast_pool.enabled` (OFF) : réduit le council à un sous-groupe rapide, sauf si le
  message demande « council complet » ;
- `brain.router.enabled` (OFF) : en mode boby, une IA classe la demande au lieu d'une règle
  par mots-clés.
