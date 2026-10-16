# 026 : Le bureau multi-sièges (voir le vrai travail de chaque salarié dans boby, et rien d'autre)

- **Statut** : draft, **à valider par Bibi**, puis **à faire relire par un juriste avant la vente**
  de l'offre Équipe. Spec seule : aucun code tant que cette spec, la note juridique (PR B0 de la
  spec 023) et la spec 014 (comptes et sièges) ne sont pas validées.
- **Auteur** : session 7 « Le bureau v3 », 15 octobre 2026.
- **Date** : 2026-10-15
- **Lien PR** : <à remplir au merge>
- **Prolonge** : spec 023, **Partie B « Bureau d'entreprise (offre Équipe) »** (B.1 à B.8, C.3,
  C.4, Gates, Ordre de livraison B0 à B6). Cette spec ne remplace pas la 023 : elle précise le
  modèle de comptes et de droits, réécrit la table des niveaux de B.2 en rôles explicites comme
  la décision D17 l'exige (023, B.2 et « Décisions de Bibi », D17), ajoute les projets partagés
  (décision 4 du 15 octobre) et fournit les livrables juridiques pour le client. Chaque écart avec
  la 023 est signalé par **« Écart avec la 023 »**.
- **Dépend de** : spec 014 (non rédigée : aucun fichier `docs/spec/*014*` sur `origin/main` au
  commit `7a66b42`, vérifié le 15/10/2026 ; le plan `docs/PLAN_ATTAQUE_BOBY_2026-2027.md` §4-E la
  décrit comme « packaging et onboarding », multi-sièges compris), specs 011 (budgets et
  validations par un responsable) et 017 (quotas par siège).
- **Code lu** : `origin/main` au commit `7a66b42` (fichier:ligne plus bas, section 8).

---

## Goal

Dans une entreprise abonnée, chacun voit le vrai travail fait dans boby, projet par projet (IA et
humains), selon des droits explicites et le plus restrictifs par défaut, sans jamais rien du poste
de travail et dans le respect du Code du travail et du RGPD.

Sections obligatoires du format (`docs/spec/README.md`) : **Goal** ci-dessus ; **Non-goals** =
section 2 ; **Constraints** = sections 4, 5 et 6, et la « Porte » de la section 9 ; **Inputs** =
les événements réels des travaux (023, A.3 et C.1), les réglages et attestations de l'entreprise
(section 5), les sièges, rôles, rattachements et membres de projets (section 3) ; **Outputs** =
les projections minimisées par destinataire (matrice 3.3), le miroir et le journal du salarié
(023, B.3), les livrables de la section 7 ; **Acceptance** = section 13 et 023 B.8.

## 1. Contexte : la décision 4 de Bibi (15 octobre 2026)

Décision 4 (`DECISIONS_BIBI_V3_20261015.md`, hors dépôt), reprise telle quelle : « Vie de bureau :
pas d'activité inventée. Elle doit être reliée à chaque projet, en temps réel, aux IA ; et pour une
entreprise multi-sièges, chaque salarié : ce qu'il fait. » Traduction retenue : **la scène montre
le vrai travail, projet par projet, IA et humains** ; pour une entreprise, chaque salarié abonné a
son poste et l'on voit **ce qu'il fait dans boby**.

Le même document ajoute un « point d'attention légal » : montrer ce que fait chaque salarié est un
dispositif de suivi de l'activité des salariés ; il faut l'information préalable de chacun, la
consultation du CSE, la proportionnalité, et pas de surveillance permanente. La conception
proposée y est déjà : seule l'activité dans boby, jamais le poste de travail, visible par le
salarié lui-même, réglable par l'entreprise, mention et modèle de note fournis au client.

Cette spec respecte aussi la précision de Bibi du 13 octobre (023, en-tête et B.1) : « ce n'est
pas une IA pour gérer des salariés, mais un outil où l'on peut voir où en est chaque salarié dans
boby, et pas autre chose ».

## 2. Non-goals (ce que le bureau multi-sièges ne fera jamais)

- **Rien du poste de travail** : ni frappes, ni souris, ni captures d'écran, ni liste
  d'applications ouvertes, ni navigation web hors boby, ni présence (« en ligne », « absent »,
  « inactif depuis »), ni heures de connexion, ni temps passé, ni localisation, ni webcam, ni
  micro. boby n'installe aucun agent de surveillance sur l'ordinateur du salarié.
- **Aucune IA n'évalue un salarié** (023, B.1 point 1) : pas de score, de note, de classement, de
  comparaison, de moyenne, de résumé par IA de la journée d'un salarié, de déduction d'humeur ou
  d'émotion (023, B.2 « Jamais »). La vue d'équipe est calculée par du code déterministe.
- **Pas d'indicateur d'inactivité ni de productivité par personne** (023, B.6, sanctions CNIL).
- **Pas d'historique de l'activité d'un salarié dans la vue d'équipe**, pas d'export, pas de
  webhook, pas d'accès des IA à ces données (023, B.5).
- **Pas de nouvelle activité inventée** pour « faire vivant » (023, Non-goals ; décision 4).

## 3. Modèle

### 3.1 Objets

| Objet | Définition | Où il est créé |
|---|---|---|
| **Compte d'entreprise** | l'abonnement Équipe d'une entreprise ; porte ses réglages (section 5), ses attestations (023, B.5) et la liste de ses sièges | spec 014 |
| **Siège** | une personne nommée de l'entreprise, avec son compte de connexion personnel (jamais partagé : la CNIL a sanctionné un compte administrateur partagé, section 6), ses propres IA, clés et quotas (023, B.7 ; plan §8 : boby ne mutualise jamais un abonnement) | spec 014 |
| **Rôle** | un ou plusieurs par siège : **salarié** (tous), **responsable**, **administrateur** | section 3.2 |
| **Rattachement** | lien explicite « responsable → salariés », posé par un administrateur | écran Équipe (023, B.4) |
| **Projet personnel** | projet créé par un salarié pour lui ; privé, toujours | existant (table `projects`), à rattacher à un siège |
| **Projet partagé** | projet dont les **membres** sont désignés par un responsable ou un administrateur ; ses travaux sont visibles des membres (section 3.4) | nouveau |
| **Travail** | une tâche lancée dans boby (run agentique, mission, workflow, ordre de travail, conversation de council), avec l'IA ou les IA qui y travaillent | existant (023, A.5) |

### 3.2 Rôles

- **Salarié** : son bureau complet (023, partie A), ses projets personnels, les projets partagés
  dont il est membre, son miroir « Ce que voit mon responsable » et le journal « Qui a consulté
  mon poste » (023, B.3).
- **Responsable** : en plus, la vue d'équipe des **seuls** salariés qui lui sont rattachés, au
  niveau de détail en vigueur, et les validations qui l'attendent (023, B.2). Il ne voit pas les
  salariés d'un autre responsable.
- **Administrateur** : réglages de l'entreprise, sièges, rattachements, membres des projets
  partagés, attestations (023, B.4, B.5). **Il ne voit aucun poste** s'il n'est pas aussi
  responsable (023, C.4).
- L'éditeur de boby (Bibi) n'a accès à aucun poste d'aucune entreprise **par le produit** (aucun
  rôle, aucune route, aucune vue). Si boby héberge l'instance, l'exploitant de l'hôte garde un
  accès technique (base, fichiers) : il est exceptionnel, journalisé, limité à la maintenance et
  décrit dans le contrat de sous-traitance (art. 28) ; installé chez le client, l'éditeur n'a
  aucun accès. La matrice 3.3 décrit l'accès par le produit.

### 3.3 Qui voit quoi (matrice ; par défaut, le plus restrictif)

Cette matrice remplace la table des niveaux de 023 B.2 par des rôles explicites (décision D17).
**Écart avec la 023** : le niveau 3 de B.2 (« un travail que le salarié a lui-même partagé ») est
conservé, mais il n'est plus le seul moyen de rendre un travail visible : les **projets partagés**
(section 3.4) organisent l'accès par rôle, comme D17 le demande.

Légende : **oui** ; **non** ; **N1/N2** = selon le niveau de détail choisi par l'entreprise
(section 5 ; N1 par défaut) ; **partagé** = seulement si le salarié a partagé ce travail.

| Donnée | Le salarié lui-même | Membre d'un même projet partagé | Responsable rattaché | Administrateur (non responsable) | Autres salariés | Éditeur boby ; IA (hors exécution, voir règle 5) |
|---|---|---|---|---|---|---|
| Nom affiché et avatar choisi par le salarié (initiales par défaut) | oui | selon réglage (défaut : « un membre du projet ») | oui | oui (liste des sièges) | non | non |
| État présent de ses travaux, par IA (au repos, en cours, attend une validation, bloqué, terminé) | oui | oui, pour les travaux **de ce projet** | oui (N1) | non | non | non |
| Nombre de travaux par état (un travail « terminé » sort de la vue d'équipe à la fin de la plage horaire du jour, dans le fuseau du compte : aucun cumul) | oui | non | oui (N1) | non | non | non |
| Titre du travail en cours et numéro d'étape | oui | oui, pour les travaux de ce projet | N2 seulement | non | non | non |
| Détail d'**un** travail (plan, étapes, fichiers et outils, coût de ce run) | oui | oui, pour les travaux de ce projet seulement | partagé seulement | non | non | non |
| Reste du panneau A.5 de la 023 (historique des 20 dernières tâches de l'IA, quota et solde globaux, liens vers les autres surfaces) | oui | **non** | **non** | non | non | non |
| Budget du mois utilisé / plafond, quotas par fournisseur | oui | non | oui, si l'entreprise l'affiche (023, B.4) | non | non | non |
| Validations qui attendent le responsable | oui | non | oui, avec l'effet résolu (spec 011) | non | non | non |
| Conversations, réponses des IA, mémoire, brouillons, fichiers personnels | oui | non | **non, jamais** | non | non | non |
| Projets personnels | oui | non | **non, jamais** | non | non | non |
| Horodatage de ses actions, historique de son activité | oui (dans son espace) | non | **non, jamais** (seul l'âge d'une validation en attente) | non | non | non |
| Journal des consultations de son poste | oui | non | non | non | non | non |
| Niveau en vigueur, notice d'information, date d'information, préavis en cours | oui | oui | oui | oui | oui | non |
| Ses rôles et son rattachement (qui est son responsable) | oui | non | oui (les siens) | oui | non | non |
| Projets partagés dont il est membre, et leurs membres | oui | oui (ce projet) | non | oui | non | non |
| Attestations de l'entreprise (dates d'information, de consultation du CSE, registre) | oui | oui | oui | oui | oui | non |

Règles :

1. **Par défaut, le plus restrictif** : niveau N1, aucun projet partagé, aucun travail partagé,
   quotas affichés (ils servent au coût, finalité déclarée), vue d'équipe **désactivée** tant que
   les attestations de 023 B.5 manquent.
2. **Ce que voit le salarié de lui-même** : toujours **au moins** tout ce que n'importe qui d'autre
   voit de lui, au même instant, au même niveau, champ pour champ (miroir de 023 B.3, critère
   « Miroir » de 023 B.8). Une donnée qu'il ne pourrait pas voir ne peut être montrée à personne.
3. **Minimisation à la source** : le serveur ne calcule et n'envoie que les champs autorisés par
   la matrice pour le destinataire (023, B.5 et C.3) ; un client web modifié n'obtient rien de plus.
4. **Pas de réutilisation du panneau A.5 par IA** pour un autre que le salarié : ce panneau agrège
   tous les travaux d'une IA (023, A.5 : historique, quota global, liens). Les membres d'un projet
   et les responsables reçoivent une projection **par travail**, limitée à ce travail et à ce
   projet ; test d'isolement : un travail personnel ou d'un autre projet de la même IA n'apparaît
   jamais.
5. **IA qui exécutent un travail** : quand un salarié confie un travail à une IA, elle reçoit ce
   qu'il lui confie (consigne, conversation, fichiers autorisés, mémoire de son siège : 023 A,
   fonctionnement existant) ; le fournisseur de cette IA, et celui de chaque outil ou connecteur
   externe utilisé par le travail (Slack, GitHub, recherche web, serveur MCP…), est destinataire
   de ces données pour
   l'exécution seulement ; c'est hors de la vue d'équipe, que **aucune** IA ne reçoit (023 B.1,
   C.4). La notice (7.2) et le registre (7.4) le disent.
6. Les droits sont **relus à chaque émission**, pas seulement à l'abonnement (023, C.3) : un
   rattachement retiré coupe l'accès tout de suite.

### 3.4 Projets partagés (« projet par projet », décision 4)

- Un projet partagé a une liste de membres ; la scène du projet montre les IA qui y travaillent et,
  pour chaque travail, « un membre du projet » par défaut ; l'entreprise peut choisir d'afficher le
  nom de la personne qui l'a lancé (pour savoir à qui demander), avec la même information
  préalable et le même délai que tout élargissement (section 5).
- Ce que voient les membres, c'est le **travail du projet**, pas l'activité d'une personne : aucune
  vue « tout ce que fait Paul » n'est reconstruite à partir des projets partagés (pas de filtre par
  personne, pas de compteur par personne, pas de tri par personne).
- Un salarié voit toujours la liste des projets partagés dont il est membre et qui peut y voir
  ses travaux.
- **Retrait d'un membre** : il perd tout de suite l'accès aux travaux des autres ; tant que ses
  propres travaux restent visibles des membres, il garde sur eux une vue en lecture seule (règle 2
  de 3.3 : il voit toujours au moins ce que les autres voient de lui).
- Lancer un travail dans un projet partagé est un choix visible : le sélecteur de projet affiche
  « visible par les membres de ce projet » avant l'envoi.
- **Question ouverte** (section 11, Q2) : ce défaut prudent est-il le bon ?

## 4. Périmètre : seulement l'activité dans boby

**Entre dans le bureau multi-sièges** (et nulle part ailleurs) : les travaux lancés dans boby, leur
état présent, les IA qui y travaillent et ce qu'elles font (événements réels de 023 A.3), les
décisions en attente dans « À valider », les projets, les budgets et quotas.

**N'y entre jamais** : tout ce qui est listé en section 2, et en particulier tout ce qui concerne
le poste de travail ou la présence de la personne. Une IA « au repos » sur le poste d'un salarié
ne dit **rien** du salarié : le libellé est celui de l'IA (« au repos »), jamais « inactif ».

**Aucune IA n'évalue un salarié** (023, B.1) : le module de la vue d'équipe n'importe aucun
connecteur, aucun pilote d'IA, ni la petite IA de la spec 020 (critère « Aucune IA » de 023 B.8).

## 5. Réglages par l'entreprise, information préalable et délai

Réglages (écran Équipe, administrateur seulement, 023 B.4) :

| Réglage | Valeurs | Défaut |
|---|---|---|
| Vue d'équipe | désactivée / activée (seulement après attestations, 023 B.5) | désactivée |
| Niveau de détail pour les responsables | N1 (états et nombres) / N2 (N1 + titre et étape) ; le détail d'un travail reste « partagé seulement » | N1 |
| Afficher budgets et quotas aux responsables | oui / non | oui |
| Plage horaire d'affichage (hors plage : postes « hors service », sans état) | fuseau IANA du compte (ex. `Europe/Paris`), jours ouvrés (jours de la semaine choisis, jours fériés déclarés par l'entreprise), heures de début et de fin le même jour (plage à cheval sur minuit refusée) ; tout est calculé dans ce fuseau, jamais celui du serveur ; tests aux changements d'heure | `Europe/Paris`, lundi à vendredi, 8 h à 19 h (proposé, à valider) |
| Projets partagés | membres par projet ; nom de qui a lancé un travail affiché ou non | aucun ; nom non affiché |
| Conservation du journal des consultations | en mois | 12 mois (023 B.5, à valider) |

**Écart avec la 023 (journal des consultations)** : 023 B.5 range chaque consultation dans
l'audit chaîné. Or cet audit refuse toute suppression et toute modification (déclencheurs
`audit_events_no_update` et `audit_events_no_delete`, `src/server/db.ts:116-121`) : une durée de
conservation y serait impossible à tenir (RGPD art. 5.1.e). Le journal nominatif des
consultations va donc dans une **table dédiée, purgée** à l'échéance réglée ; l'audit chaîné ne
reçoit qu'un événement **sans aucune donnée personnelle** : acteur technique non personnel
(« bureau.team »), type, niveau et jour. **Intégrité du journal nominatif pendant sa
conservation** : chaque ligne de la table est chaînée par HMAC avec une **clé propre à la
période** de conservation ; l'audit chaîné enregistre la tête de cette chaîne **dans la même transaction que chaque ajout**
(valeur de HMAC, non recalculable sans la clé). Garantie, **limitée** : la modification ou la
suppression d'une ligne au milieu du journal casse la vérification ; une troncature de la fin du
journal **et** de l'audit (réécriture complète de la base) n'est détectable qu'en deçà du dernier
ancrage externe de l'audit (point de contrôle WORM horaire décrit par `AGENTS.md`, module
`src/server/audit_worm_anchor.ts` : désactivé par défaut dans le code ; `AGENTS.md` le décrit
actif en production depuis le 7 juin avec `WORM_R2_ENABLED=true` ; état de production non
vérifié par cette spec). Les consultations postérieures au dernier
ancrage peuvent disparaître sans trace : fenêtre de détection documentée, pas de promesse
au-delà. Tests : modification d'une ligne détectée ; troncature d'une ligne déjà ancrée
détectée. À la purge d'une période, ses lignes **et sa clé** sont
détruites : les têtes restées dans l'audit ne permettent plus de retrouver qui a vu qui.

**Écart avec la 023** : le niveau « 3 » de B.2 n'est plus un réglage de l'entreprise ; c'est
toujours le choix du salarié, travail par travail, retirable (« Partager avec mon responsable »).

**Information préalable et délai** (reprend 023 B.5, décision D18) :

1. L'activation est refusée tant que l'administrateur n'a pas attesté : la date d'information des
   salariés et la notice remise (modèle en 7.2) ; l'effectif ; au moins 50 salariés : la date de
   consultation du CSE (éléments en 7.3) ; la mise à jour du registre (fiche en 7.4). boby
   enregistre, horodate et audite ces déclarations, et les montre aux salariés ; il ne peut pas
   les vérifier.
2. **Délai avant entrée en vigueur** : l'activation, un niveau plus détaillé, l'affichage des
   quotas, l'élargissement de la plage, **l'attribution du rôle responsable et tout nouveau
   rattachement responsable → salarié** ne prennent effet qu'après un délai affiché à chaque
   salarié concerné : **15 jours proposés** (valeur de 023 B.5, à valider par le juriste). Pendant
   ce délai, le salarié voit la date d'effet et le nouveau texte de la notice.
3. Un réglage plus restrictif s'applique tout de suite (dont le retrait d'un rôle ou d'un
   rattachement). Test : un nouveau rattachement ne donne aucun accès avant la date d'effet ; son
   retrait coupe l'accès immédiatement.
4. **Projets partagés** : créer un projet partagé, y ajouter un membre ou y afficher le nom de
   qui a lancé un travail est un élargissement : mêmes attestations, information des salariés
   dont les travaux deviennent visibles, et même délai, **même si la vue d'équipe est
   désactivée**. Retirer un membre s'applique tout de suite.
5. Chaque élargissement redemande les attestations (D18 : un préavis ne remplace pas une nouvelle
   vérification).

## 6. Cadre légal français (vérifié sur le web le 15 octobre 2026)

Sources consultées le **15/10/2026** sur Légifrance et sur le site de la CNIL. Citations courtes
et exactes ; ce qui n'a pas pu être vérifié ce jour est marqué **non vérifié**. Cette section
complète 023 B.6 (vérifiée le 13/10/2026), qui reste valable. **Ce n'est pas un avis juridique.**

| Texte | Citation exacte (source, consultée le 15/10/2026) | Conséquence pour boby |
|---|---|---|
| Code du travail **L1222-4** (version en vigueur depuis le 01/05/2008) | « Aucune information concernant personnellement un salarié ne peut être collectée par un dispositif qui n'a pas été porté préalablement à sa connaissance. » https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000006900861 | activation bloquée sans attestation d'information ; notice toujours visible ; délai avant entrée en vigueur (section 5) |
| Code du travail **L2312-38**, 3e alinéa (en vigueur depuis le 01/01/2018) | le comité est informé et consulté, préalablement à la décision de mise en œuvre, « sur les moyens ou les techniques permettant un contrôle de l'activité des salariés ». https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000035610275 ; l'article est rangé dans la section « Attributions du comité social et économique dans les entreprises d'au moins cinquante salariés » (même page) | au moins 50 salariés : consultation du CSE attestée avant activation ; boby fournit les éléments (7.3). On traite la vue d'équipe comme un moyen de contrôle de l'activité, même sans IA (comme 023 B.6) |
| Code du travail **L1121-1** (en vigueur depuis le 01/05/2008) | « Nul ne peut apporter aux droits des personnes et aux libertés individuelles et collectives de restrictions qui ne seraient pas justifiées par la nature de la tâche à accomplir ni proportionnées au but recherché. » https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000006900785 | une seule finalité (suivre l'avancement des travaux boby et leurs coûts) ; N1 par défaut ; rien du poste de travail |
| **RGPD art. 5.1.c** (minimisation) | données « adéquates, pertinentes et limitées à ce qui est nécessaire au regard des finalités pour lesquelles elles sont traitées » https://www.cnil.fr/fr/reglement-europeen-protection-donnees/chapitre2 | matrice 3.3, minimisation côté serveur |
| **RGPD art. 5.1.e** (conservation) | conservées « pendant une durée n'excédant pas celle nécessaire au regard des finalités pour lesquelles elles sont traitées » (même page) | vue d'équipe = état présent, sans historique ; journal des consultations purgé selon le réglage |
| **RGPD art. 6.1** (base légale) | 6.1.f : « le traitement est nécessaire aux fins des intérêts légitimes poursuivis par le responsable du traitement ou par un tiers » (même page) | base légale probable : intérêt légitime de l'employeur. **Non vérifié** : la page CNIL sur le contrôle de l'activité ne nomme pas de base légale ; à confirmer par le juriste |
| **RGPD art. 13** (information) | informations à fournir « Lorsque des données à caractère personnel relatives à une personne concernée sont collectées auprès de cette personne », dont « la durée de conservation » (13.2.a) https://www.cnil.fr/fr/reglement-europeen-protection-donnees/chapitre3 | contenu du modèle de notice (7.2) |
| **RGPD art. 15** (droit d'accès) | « La personne concernée a le droit d'obtenir du responsable du traitement la confirmation que des données » la concernant sont traitées (même page) | miroir et journal des consultations (023 B.3) ; la demande d'accès formelle reste à traiter par l'entreprise |
| **RGPD art. 21.1** (opposition) | droit de « s'opposer à tout moment, pour des raisons tenant à sa situation particulière, à un traitement » fondé sur l'intérêt légitime (même page) | à mentionner dans la notice ; traitement par l'entreprise |
| **RGPD art. 30.1** (registre) | les responsables « tiennent un registre des activités de traitement effectuées sous leur responsabilité. » https://www.cnil.fr/fr/reglement-europeen-protection-donnees/chapitre4 | fiche de registre fournie (7.4) |
| **RGPD art. 35.1 et 35.4** (AIPD) | AIPD quand un traitement « est susceptible d'engendrer un risque élevé pour les droits et libertés des personnes physiques » ; « L'autorité de contrôle établit et publie une liste des types d'opérations de traitement » soumis à AIPD (même page) | voir ligne suivante |
| **CNIL, liste des traitements soumis à AIPD** (délibération n° 2018-327 du 11/10/2018) | vise les « Traitements ayant pour finalité de surveiller de manière constante l'activité des employés concernés » https://www.cnil.fr/sites/cnil/files/atoms/files/liste-traitements-aipd-requise.pdf | boby ne vise pas une surveillance constante (état présent dans boby seulement, plage horaire, pas de poste de travail), mais une scène en temps réel peut être lue comme telle : **AIPD recommandée par prudence** ; boby fournit les éléments (7.4) ; à trancher par le juriste |
| **RGPD art. 28.1** (sous-traitant) | recours seulement à « des sous-traitants qui présentent des garanties suffisantes » https://www.cnil.fr/fr/reglement-europeen-protection-donnees/chapitre4 | si boby est hébergé par l'éditeur, contrat de sous-traitance (023 B.6, spec 016) |
| **CNIL, « Travail, ressources humaines : le contrôle de l'activité des personnes employées »** (page datée du 09/07/2026) | « Une surveillance constante est excessive » ; l'employeur doit « définir clairement l'objectif du contrôle et son périmètre » ; un outil « ne doit pas poursuivre un autre objectif caché » ; s'assurer qu'« il n'existe pas de moyen moins intrusif » ; dispositif « porté à la connaissance des personnes concernées, préalablement à sa mise en place » ; CSE consulté « dans les entreprises privées de 50 salariés et plus ». https://www.cnil.fr/fr/controle-de-lactivite-des-personnes-employees | pas de surveillance permanente : état présent, plage horaire, aucun poste de travail ; finalité unique écrite dans la notice et les CGV |
| **CNIL, sanction de 40 000 €** (SAN-2024-021 du 19/12/2024, publiée le 04/02/2025) | logiciel servant à « mesurer nominativement les temps qu'elle considérait comme des temps « d'inactivité » des salariés » ; manquements : minimisation, base légale, information, sécurité (compte administrateur partagé), absence d'AIPD https://www.cnil.fr/fr/surveillance-excessive-des-salaries-sanction-de-40-000-euros-entreprise-secteur-immobilier | rien d'« inactivité » nulle part ; comptes nominatifs ; AIPD fournie |

**Non vérifié ce jour** (à faire par le juriste) : le droit à la déconnexion et la plage horaire
(déjà signalé par 023 B.6, point 5) ; les durées de conservation recommandées par la CNIL pour ce
type de journal ; les règles des autres pays de l'UE ; l'analyse AI Act de 023 B.6 (non refaite ici,
inchangée : la vue n'utilise aucune IA).

## 7. Livrables pour le client

Textes à relire par le juriste avant la vente. Ils s'adressent au client : vouvoiement.

### 7.1 Mention dans l'écran

- **Dans le bureau du salarié** (permanente, discrète, cliquable), **calculée depuis le réglage
  en vigueur**, jamais un texte figé :
  - vue d'équipe désactivée : « Aucun autre membre de votre entreprise ne voit vos travaux{, sauf
    les membres des projets partagés}. Les IA que vous utilisez reçoivent ce que vous leur
    confiez. » ;
  - activée : « Votre responsable voit {N1 : l'état de vos travaux dans boby et leur nombre | N2 :
    l'état de vos travaux dans boby, leur nombre, le titre du travail en cours et son étape}
    {et votre budget et vos quotas}. Il ne voit ni vos conversations, ni vos projets personnels,
    ni rien de votre ordinateur. » ;
  - toujours : « [Ce que voit mon responsable] [Qui a consulté mon poste] [Notice de
    l'entreprise] » ; un changement en attente ajoute la ligne de délai ci-dessous.
- **Dans la vue d'équipe du responsable** (en tête) : « Vous voyez l'état présent des travaux boby
  des personnes qui vous sont rattachées. Cette vue sert à suivre l'avancement et les coûts ; elle
  ne doit pas servir à évaluer, noter ou sanctionner. Chaque consultation est visible par la
  personne concernée. »
- **Pendant un délai avant entrée en vigueur** : « À partir du {date}, votre responsable verra
  aussi {changement}. [Lire la notice] »
- **Dans un projet partagé**, au lancement : « Ce travail sera visible par les {n} membres de ce
  projet. »

### 7.2 Modèle de note d'information aux salariés

Le modèle est **conditionnel** : boby le remplit selon ce qui est réellement activé (vue d'équipe,
projets partagés, ou les deux) ; un paragraphe ne figure que si la fonction correspondante est
activée.

> **Objet : information sur {la vue d'équipe | les projets partagés | la vue d'équipe et les
> projets partagés} de boby**
>
> Madame, Monsieur,
>
> À partir du {date d'effet}, {entreprise} utilise {…} dans boby. Nous vous en informons avant sa
> mise en place, conformément à l'article L1222-4 du Code du travail.
>
> **À quoi elle sert** : suivre l'avancement des travaux réalisés dans boby et leurs coûts. Elle
> ne sert pas à évaluer, noter, classer ou sanctionner. Aucune IA ne produit cette vue ni ne
> vous évalue : elle est calculée par un programme simple à partir de l'état de vos travaux. Les
> IA de boby n'utilisent vos consignes et vos fichiers que pour réaliser les tâches que vous leur
> confiez ; leurs fournisseurs et ceux des outils et connecteurs utilisés ({liste}) les reçoivent
> pour cela seulement.
>
> **Ce que voit votre responsable ({nom ou fonction})** : {niveau 1 : l'état présent de vos
> travaux boby (en cours, en attente, bloqué, terminé) et leur nombre / niveau 2 : en plus, le
> titre du travail en cours et son étape} ; {votre budget et vos quotas boby} ; les validations
> que vous lui soumettez ; le détail d'un travail seulement si vous le partagez vous-même.
>
> **Ce qu'il ne voit jamais** : vos conversations avec les IA, vos projets personnels, l'heure de
> vos actions, votre historique, et rien de votre ordinateur (ni frappes, ni écran, ni
> applications, ni navigation, ni présence).
>
> **Projets partagés** {si activés} : quand vous lancez un travail dans un projet partagé, les
> membres de ce projet ({liste ou « affichée dans boby »}) voient, pour ce travail seulement : son
> état, son titre, son plan et ses étapes, les chemins de fichiers et les outils utilisés, son
> coût, et {votre nom | « un membre du projet »}. Vos autres travaux et vos projets personnels ne
> leur sont pas visibles. boby vous l'indique avant chaque envoi dans un projet partagé.
>
> {Si la vue d'équipe n'est pas activée : supprimer les paragraphes « Ce que voit votre
> responsable », « Ce qu'il ne voit jamais » et « Quand », et ne garder que les variantes
> « projets partagés » des paragraphes suivants.}
>
> **Quand** : de {heure} à {heure} (heure de {fuseau}), les {jours ouvrés retenus}, hors jours
> fériés déclarés ; en dehors, votre poste apparaît « hors
> service ».
>
> **Conservation** : {si vue d'équipe : la vue montre l'état présent, sans historique ; le
> journal des consultations de votre poste est conservé {n} mois, puis effacé.} {si projets
> partagés : les travaux d'un projet partagé restent visibles des membres tant qu'ils font partie
> du projet ; si vous êtes retiré d'un projet, vous n'avez plus accès au travail des autres, mais
> vous gardez une vue en lecture seule de vos propres travaux restés visibles des membres ; ils sont conservés tant que le projet existe,
> puis {n} mois après son archivage ou sa suppression.}
>
> **Vos droits** : {si vue d'équipe : vous voyez à tout moment, dans boby, exactement ce que voit
> votre responsable et qui a consulté votre poste.} {si projets partagés : vous voyez dans boby
> la liste des projets partagés dont vous êtes membre et qui peut y voir vos travaux.} (Les deux
> phrases figurent si les deux fonctions sont activées.) Vous
> pouvez exercer vos droits d'accès, de rectification et
> d'opposition (articles 15, 16 et 21 du RGPD) auprès de {contact / DPO}, et saisir la CNIL.
>
> **Base légale** : {intérêt légitime de l'entreprise : suivi des travaux et maîtrise des coûts —
> à confirmer par votre conseil}.
>
> {CSE consulté le {date} / entreprise de moins de 50 salariés}.

### 7.3 Éléments pour la consultation du CSE (au moins 50 salariés)

Dossier fourni par boby, à compléter par l'entreprise : finalité unique (7.2) ; liste exhaustive
des données affichées et des données jamais affichées (matrice 3.3, section 2) ; qui y accède
(rôles 3.2, rattachements) ; plage horaire ; niveau choisi et procédure d'élargissement (délai,
nouvelles attestations) ; garanties techniques (minimisation côté serveur, miroir, journal des
consultations, aucune IA, pas d'export) ; durée de conservation ; hébergement et sous-traitance ;
interdiction contractuelle d'usage évaluatif (CGV, 023 B.5) ; date prévue de mise en œuvre,
postérieure à l'avis du CSE.

### 7.4 Fiche de registre des traitements (modèle)

| Champ (RGPD art. 30) | Contenu proposé |
|---|---|
| Nom du traitement | Vue d'équipe boby (suivi des travaux réalisés dans boby) |
| Responsable du traitement | {entreprise cliente} |
| Sous-traitant | {éditeur de boby, si hébergé ; sinon néant} |
| Finalité | suivre l'avancement des travaux boby et leurs coûts ; exclut toute évaluation des personnes |
| Base légale | {intérêt légitime, art. 6.1.f — à confirmer} |
| Personnes concernées | salariés titulaires d'un siège boby |
| Données | nom affiché, avatar choisi, état présent des travaux, nombre par état, {titre et étape (N2)}, budget et quotas, validations soumises, détail des travaux partagés par le salarié, journal des consultations ; **projets partagés** : pour les travaux du projet, état, titre, plan et étapes, chemins de fichiers et outils utilisés, coût du run, {nom de qui a lancé le travail, si l'entreprise l'affiche} |
| Destinataires | fournisseurs d'IA et des outils et connecteurs externes utilisés par le salarié, pour l'exécution de ses travaux seulement (hors vue d'équipe) ; responsables rattachés (selon le niveau) ; membres des projets partagés (travaux du projet seulement) ; administrateurs (liste des sièges : nom affiché et avatar, rôles, rattachements ; aucun poste) |
| Durées | vue d'équipe : projection de l'état présent, non conservée ; **données sources** (travaux, leurs états et événements, dans l'espace du salarié) : conservées selon les durées de l'espace du salarié (à fixer, spec 014), jamais exposées en historique dans la vue d'équipe ; journal des consultations : {n} mois puis effacé ; travaux d'un projet partagé : tant que le projet existe, puis {n} mois après son archivage ou sa suppression (à fixer, spec 014) ; un membre retiré perd tout de suite l'accès aux travaux des autres et garde une vue en lecture seule de ses propres travaux encore visibles des membres ; attestations : {durée à fixer} |
| Transferts hors UE | {selon hébergement et fournisseurs d'IA du salarié — à compléter} |
| Sécurité | comptes nominatifs, rôles, droits relus à chaque envoi, audit chaîné, minimisation côté serveur |
| AIPD | {réalisée le … / non requise, motif} — boby fournit description, matrice et garanties |

## 8. Ce qui existe aujourd'hui (mono-utilisateur)

Vérifié sur `origin/main` au commit `7a66b42` :

- **Un seul secret de connexion** : un token maître (`src/server/auth.ts:1-3`, `ensureAuthToken`
  l.27), rangé selon la plateforme par `src/server/keychain.ts:1-11` : Keychain sur macOS, mais
  **simple fichier** `~/.config/council-chat/secrets.json` en mode 0600 sur Linux (cas du VPS) ;
  S1 remplace ce secret unique par une connexion par personne ; il est vérifié par `POST /api/auth/login`
  (`src/server/app.ts:979-984`). Les sessions (`auth_sessions`, `src/server/db.ts:138-143`) n'ont
  **aucune colonne utilisateur**.
- **`user_id` présent mais figé** : des tables ont une colonne `user_id` (`tools_credentials`,
  `workflows`, `agentic_runs`, `media_generations`…, `db.ts:528`, `636`, `721`), mais sa valeur vaut
  `"bibi"` en dur (`src/server/orchestrator.ts:325`) ou vient d'un **en-tête envoyé par le client**
  `x-boby-user`, avec `"bibi"` par défaut (`src/server/workflows/routes.ts:38-42`). Liste complète
  des fichiers serveur qui lisent cet en-tête (`grep -rln x-boby-user src/server`, tests exclus,
  12 fichiers) : `agentic/routes.ts:59`, `broker/routes.ts:14`, `connectors_marketplace/routes.ts:52`,
  `day/routes.ts:215`, `engine/routes.ts:67`, `integrations/routes.ts:7`, `mcp/gateway/routes.ts:118`,
  `mcp/gateway/routes_v2.ts:109`, `media/routes.ts:19`, `oauth/routes.ts:22`,
  `projects/routes.ts:71`, `workflows/routes.ts:39`.
- **Identité « bibi » codée en dur ailleurs** (`grep -rn '"bibi"' src/server`, tests exclus :
  34 occurrences dans 21 fichiers), dont : création et exécution des runs du moteur avec
  `user_id: "bibi"` (`src/server/engine/run_engine.ts:1043`, `1065`, `1140`, `1143`) ; politique
  des outils MCP qui donne tout à cette identité (`src/server/mcp/gateway/policy.ts:50`,
  commentaire l.8 « MVP mono-tenant ») ; aussi `orchestrator.ts`, `agentic/orchestrator_glue.ts`,
  `autonomy/daemon.ts`, `oauth/store.ts`, `integrations/bootstrap.ts`,
  `council/answer_grounding.ts`, `mcp/external/oauth_link.ts`. Corriger l'en-tête seul ne suffit
  donc pas : le travail d'un salarié s'exécuterait avec l'identité et les droits de Bibi (R1).
- **Aucune autorisation par objet** : `GET /api/projects/lifecycle` liste tous les projets
  (`src/server/projects/routes.ts:47-50`) ; `GET /api/engine/runs/:id` renvoie n'importe quel run
  (`src/server/engine/routes.ts:507-511`) et la table `engine_runs` n'a pas de colonne `user_id`
  (`db.ts:769`). En multi-sièges, connaître un identifiant suffirait à lire le travail d'un autre
  (R8).
- **Routes réservées au propriétaire de l'instance**, ouvertes aujourd'hui à toute session : le
  terminal de l'hôte (`/api/terminal/*`, protégé par la seule session, `src/server/routes/terminal.ts:12-13`),
  la rotation du secret maître et la gestion de toutes les sessions (`POST /api/auth/rotate`,
  `GET /api/auth/sessions`, `POST /api/auth/sessions/revoke`, `src/server/app.ts:1069`, `1087`,
  `1108`). En multi-sièges, un salarié connecté y aurait accès (R9).
- **Clés et adaptateurs globaux** : les adaptateurs MCP sont un registre unique pour l'instance
  (`src/server/mcp/gateway/gateway.ts:65`) et l'installation d'un connecteur écrit la clé dans
  `process.env` (`src/server/connectors_marketplace/routes.ts:38`). Deux sièges partageraient la
  même clé, contraire au « coffre séparé par siège » de 023 B.7 (R10). De même, les CLI
  d'abonnement héritent du `HOME` du processus serveur (`src/server/connectors/process.ts:39`,
  `75`) et Codex lit le `CODEX_HOME` global (`src/server/connectors/codex_auth_epoch.ts:30`) :
  deux sièges utiliseraient le même compte et le même quota de CLI ; tous les CLI tournent sous
  la même identité système que le serveur (`spawn` sans changement d'utilisateur,
  `src/server/connectors/process.ts:180-185`).
- **Mémoire par projet, pas par personne** : la mémoire V1 injectée est choisie par projet seul
  (`src/server/memory/inject.ts:23-29`) et la recherche V2 prend tous les morceaux de
  conversation du projet (`src/server/memory_v2/retrieval.ts:39-42`). Dans un projet partagé, le
  travail d'un membre recevrait la mémoire et les conversations privées d'un autre (R11). **Acceptable en mono-utilisateur, inacceptable en multi-sièges** : un
  salarié pourrait se faire passer pour un autre en changeant l'en-tête (risque R1).
- **Projets sans propriétaire ni membres** : table `projects` (`db.ts:214-223`).
- **Diffusion à tous** : `broadcast` écrit sur toutes les sockets (`app.ts:833-842`) ;
  `authedSockets` relie une socket à une session, pas à une personne (`app.ts:800-810`), comme
  023 C.3 le relevait.
- **Écran** : le bureau ne connaît qu'un humain, « Vous » (`src/web/components/claude/Bureau.tsx:333`,
  `src/web/components/claude/ShellV2.tsx:168`, avatar `src/web/lib/user_avatar.ts:88`).
- **Spec 014** : non rédigée (en-tête).

## 9. Découpage futur en PR (aucun code maintenant)

Ordre proposé ; chaque PR ≤ 400 lignes tests compris (023, Ordre de livraison), gates OFF.
Les PR B0 à B6 de la 023 restent valables ; les lignes « S » sont ajoutées par cette spec.

| # | Contenu | Dépend de |
|---|---|---|
| B0 (023) | note juridique validée, notice (7.2), éléments CSE (7.3), fiche registre (7.4), AIPD type | juriste |
| S0 | rédiger la spec 014 (comptes d'entreprise, sièges, rôles, rattachements, cycle de vie d'un siège, coffre par siège) | validation de cette spec |
| S1 | comptes nominatifs : **compte d'entreprise, sièges, rôles et rattachements responsable → salariés** (objets nécessaires à B1), connexion par personne, session → siège | S0, B0 |
| S2 | identité **centralisée** : plus aucune identité codée en dur (les 21 fichiers de la section 8 : moteur, politique MCP, démon d'autonomie, OAuth…), le siège de la session est propagé jusqu'aux runs et aux outils ; test de bout en bout depuis un second siège (une mission lancée par lui s'exécute avec son identité et ses droits, jamais ceux d'un autre) ; et : un seul point dérive `user_id` de la session pour toutes les routes (les 12 fichiers de la section 8 et toute route future) ; en-tête `x-boby-user` ignoré en mode Équipe ; test d'en-tête forgé sur chacune de ces routes (runs, approbations, projets, workflows…) et test qui échoue si un nouveau fichier lit cet en-tête | S1 |
| S2b | **autorisation par objet** sur chaque liste, lecture et mutation (projets, runs agentiques et moteur, workflows, conversations, validations, fichiers…) : propriétaire, membre autorisé ou refus ; colonne propriétaire ajoutée où elle manque (`engine_runs`) ; **frontière de compte d'entreprise** : chaque siège, projet, adhésion et rattachement appartient à un seul compte d'entreprise, de façon immuable, et toute relation ou recherche entre deux comptes est refusée ; tests croisés entre deux sièges d'un même compte **et** entre deux comptes d'entreprise distincts | S2 |
| S2c | **routes privilégiées fermées** : matrice exhaustive des routes réservées au propriétaire de la plateforme (terminal, secret maître, sessions, réglages globaux…), refus par défaut pour tout siège d'entreprise, rôle « propriétaire de la plateforme » distinct des rôles de la section 3.2 ; tests par siège | S1 |
| S2d | **clés et comptes par siège** : chaque appel d'outil ou de connecteur résout les clés du siège authentifié, sans état secret global (`process.env`, adaptateur partagé) ; chaque siège a son propre dossier d'authentification de CLI, et **tout l'état d'un siège** (authentification, espaces de travail, fichiers, dépôts de projets) est derrière une vraie frontière d'isolement : identité système par siège ou conteneur, avec montages limités à ce siège, et sans accès à la base du serveur ; un courtier de secrets seul ou un changement de `HOME` ne suffisent pas (les sorties des IA et des outils ne sont pas fiables, `AGENTS.md`) ; tests concurrents (deux clés témoins, deux comptes de CLI) et test adversarial : un CLI d'un siège tente de lire l'authentification, l'espace de travail d'un autre siège et la base du serveur, et échoue ; **révocation en cours d'exécution à la suppression d'un siège** : ses exécutions actives sont arrêtées et ses montages et secrets retirés, avec test adversarial | S2 |
| B1 (023) | routage WebSocket par destinataire (`sendTo`, abonnement vérifié) | S1 |
| S3 | projets : propriétaire, projets partagés, membres, sélecteur « visible par … » ; livré gate OFF ; le partage ne s'active qu'après B5 et S5 (attestations, délai, mentions) ; **au retrait d'un membre**, ses exécutions actives sur le projet sont arrêtées et ses montages retirés (frontière de S2d), avec un test adversarial qui retire un membre pendant qu'un de ses CLI lit le projet | S2b, S2d, B0 |
| S2e | **mémoire par siège** : mémoire et conversations appartiennent à un siège ; dans un projet partagé, seule une mémoire explicitement partagée avec le projet est injectée ; test de bout en bout : le contexte envoyé à une IA pour un membre ne contient aucune mémoire ni conversation privée d'un autre membre | S3 |
| B2 (023) | projection d'équipe minimisée selon la matrice 3.3, schéma strict, liste noire de champs | B1, A1 (023), S3 |
| S4 | scène par projet partagé (IA et humains du projet) | B2 |
| B3, B4 (023) | vue d'équipe et journal des consultations ; miroir, « Qui a consulté mon poste », partages | B2 |
| B5 (023) | réglages, attestations, délai (section 5), plage horaire ; gate serveur fermé jusqu'à S5 | B2, B0 |
| B6 (023) | validations du responsable, budgets et quotas par personne | B3, specs 011 et 017 (023, Ordre de livraison) |
| S5 | textes de la section 7.1 dans l'écran, notice de l'entreprise consultable | B5 |
| **Porte** | **mise en service du mode Équipe** (plusieurs sièges sur une instance, vue d'équipe, projets partagés) : gate serveur fermé tant que **toutes** ces PR ne sont pas livrées : socle S0, S1, S2, S2b, S2c, S2d, S2e, B1, B0, S5 ; **vue d'équipe** : en plus B2, B3, B4, B5 ; **projets partagés** : en plus S3, S4, B5 ; **validations et budgets du responsable** : B6 (sinon ces lignes restent masquées, jamais approximées) ; et tant que la spec 014 n'a pas fait l'inventaire complet des surfaces mono-utilisateur restantes (toute surface non inventoriée reste fermée aux sièges) | toutes |

## 10. Risques

- **R1, usurpation d'identité** par l'en-tête `x-boby-user`, et travail d'un salarié exécuté
  sous l'identité « bibi » codée en dur (section 8). *Parade* : S2 avant tout
  multi-sièges.
- **R2, fuite entre salariés** par `broadcast`. *Parade* : B1 bloquante (023), tests à trois sessions.
- **R3, reconstitution d'une surveillance** à partir des projets partagés (compter ou filtrer par
  personne). *Parade* : règles de 3.4, liste noire de champs (023 B.8), pas d'export.
- **R4, glissement vers l'évaluation** (demande client de classement, de temps passé, de résumé par
  IA). *Parade* : interdit (023 B.1, D16), CGV, toute demande passe par Bibi.
- **R5, « temps réel » lu comme surveillance constante** (liste AIPD de la CNIL). *Parade* : état
  présent seulement, plage horaire, N1 par défaut, AIPD fournie ; avis du juriste.
- **R6, attestations fausses** : boby ne peut pas vérifier l'information ni le CSE. *Parade* :
  attestations horodatées, visibles des salariés, responsabilité contractuelle du client.
- **R8, lecture du travail d'un autre par son identifiant** (aucune autorisation par objet
  aujourd'hui, section 8). *Parade* : S2b avant tout multi-sièges.
- **R9, prise de contrôle de l'instance** par un salarié via le terminal ou la gestion des
  sessions (section 8). *Parade* : S2c avant tout multi-sièges.
- **R10, clés mélangées entre sièges** (section 8). *Parade* : S2d.
- **R11, mémoire privée injectée dans le travail d'un collègue** (section 8). *Parade* : S2e.
- **R12, surfaces mono-utilisateur non encore inventoriées** : les revues de cette spec en ont
  trouvé à chaque passe (en-tête, identités en dur, objets, routes privilégiées, clés, CLI,
  mémoire). *Parade* : la « Porte » de la section 9, et l'inventaire exhaustif dans la spec 014.
- **R7, salariés hors de France** : règles d'information et de consultation différentes. *Parade* :
  offre Équipe vendue en France d'abord ; question au juriste.

## 11. Questions ouvertes pour Bibi

1. **Q1 — « ce qu'il fait »** : la décision 4 dit « chaque salarié : ce qu'il fait ». Cette spec
   garde le niveau N1 par défaut de la 023 (états et nombres, sans titre). Voulez-vous que N2
   (titre et étape) soit possible, et faut-il un niveau plus détaillé que N2 pour le responsable,
   ou le détail reste-t-il « partagé par le salarié seulement » ?
2. **Q2 — projets partagés** : par défaut « un membre du projet » (le plus restrictif), le nom de
   qui a lancé un travail seulement si l'entreprise le choisit ; ou le nom affiché d'office, plus
   utile pour collaborer ?
3. **Q3 — qui crée les projets partagés** : responsable et administrateur (proposé), ou aussi un
   salarié qui invite des collègues ?
4. **Q4 — délai** : 15 jours avant entrée en vigueur (proposé par la 023), à confirmer avec le
   juriste.
5. **Q5 — plage horaire par défaut** : 8 h à 19 h proposé ; ou aucune vue hors des horaires que
   l'entreprise déclare ?
6. **Q6 — AIPD** : la fournir systématiquement aux clients (proposé), même si le juriste la juge
   non obligatoire ?

**À trancher avant code** (sujets de conception soulevés par la revue Codex, non traités ici) :

7. **Q7 — détection réelle de la troncature** (Codex passe 14, P1) : aujourd'hui l'ancrage WORM
   écrit la tête de l'audit mais ne la relit ni ne la compare, et peut ancrer un point de
   contrôle dont la vérification a échoué ; le plan (`docs/PLAN_ATTAQUE_BOBY_2026-2027.md:82`)
   marque la relecture et le contrôle du verrou comme non faits. Faut-il ajouter à la « Porte »
   de la section 9 : relecture de l'ancre externe, contrôle du verrou du bucket, alerte et
   réconciliation en cas d'écart, avant d'ouvrir le mode Équipe ? Sans cela, la garantie du
   journal des consultations (section 5) reste celle d'un test unitaire, pas d'une détection en
   production.

## 12. À faire relire par un juriste avant la vente

Reprend la liste de 023 B.6 (points 1 à 8) et ajoute : (9) la matrice 3.3 et les projets
partagés (3.4) au regard de L1121-1 ; (10) la base légale (art. 6.1.f) et le droit d'opposition
(art. 21) ; (11) l'obligation ou non d'une AIPD au regard de la liste CNIL (« surveiller de
manière constante ») ; (12) les quatre livrables de la section 7, mot pour mot ; (13) le délai
avant entrée en vigueur et la plage horaire ; (14) les durées de conservation (journal,
attestations). Aucune vente de l'offre Équipe avant cet avis écrit (décision D19 de la 023).

## 13. Acceptance (critères d'acceptation, pour la suite)

S'ajoutent à 023 B.8 :

- [ ] Isolement entre projets : la projection d'un travail vue par un membre ne contient rien
      d'un travail personnel ou d'un autre projet de la même IA, ni l'historique ni le quota global
      de cette IA.
- [ ] Un travail terminé n'est plus compté dans la vue d'équipe après la fin de la plage horaire
      du jour (aucun cumul de travaux terminés par personne).
- [ ] Un test d'API vérifie la matrice 3.3 ligne par ligne pour chaque rôle (salarié, membre,
      responsable rattaché, responsable non rattaché, administrateur).
- [ ] Le miroir du salarié contient toujours au moins les champs vus par n'importe quel autre
      rôle sur lui (test de sur-ensemble).
- [ ] Un en-tête `x-boby-user` forgé ne change pas l'utilisateur en mode Équipe (S2).
- [ ] Aucun champ lié au poste de travail ou à la présence (liste noire : `idle`, `inactive`,
      `presence`, `online`, `keystroke`, `screenshot`, `app`, `url`, `last_seen`) dans les schémas
      de la vue d'équipe et des projets partagés.
- [ ] Un élargissement de réglage ne prend effet qu'après le délai et de nouvelles attestations ;
      un resserrement prend effet tout de suite.
