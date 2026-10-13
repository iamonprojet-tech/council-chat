# 019 : Packs métier, bots et outils boby

- **Statut** : draft (spec seule, code à venir après revue et après les prérequis ci-dessous) ;
  décisions de Bibi du 13 octobre 2026 sur les 13 questions appliquées, avec les corrections
  de l'avis Codex du même jour (dernière section)
- **Auteur** : mandat Bibi (vision du 13 octobre 2026, soir : « boby, logiciel de base pour
  travailler, pour tous les métiers »)
- **Date** : 2026-10-13
- **Lien PR** : <à remplir au merge>
- **Supersedes** : aucune. Complète le plan (`docs/PLAN_ATTAQUE_BOBY_2026-2027.md` §0, §4-E
  « parcours métiers ») et étend aux outils de travail le parcours « ajouter en un geste » de la
  spec 010 (`docs/spec/010-ajout-ia-universel.md`).
- **Prérequis durs** : spec 010 (coffre, matrice d'egress, point d'appel commun), courtier
  d'effets testé (plan §4, specs 011/015, critère GO-pilote), profils d'exécution (spec 016),
  métriques (spec 018). Aucune écriture vers un outil tiers n'est codée avant le courtier.

---

## Goal

Un commerçant, une infographiste ou un ingénieur installe boby, choisit son métier, branche en
un geste les outils qu'il utilise déjà (mails, agenda, documents, compta, caisse, réseaux,
messageries, banque) ou reçoit à la place les outils de boby s'il n'a rien, puis travaille
depuis un seul écran, « Ma journée », où des bots préparent le travail (réponses, relances,
devis, publications) et où chaque effet important attend son approbation d'un geste, sur le
téléphone ou sur l'ordinateur.

Règle produit : **on branche les outils existants du client ; sinon on fournit les outils boby ;
tout se pilote du même écran, avec la même interface pour les bots.**

## Non-goals

- Pas de place de marché de partenaires dans cette spec (point 7 de la vision) : repoussée
  après GO-autonome, avec une spec dédiée ; seule la forme déclarative des packs la prépare.
  Un pack sans code peut tout de même injecter des instructions dangereuses (texte de skill,
  modèle de document) : la spec dédiée devra définir la qualification des éditeurs, les
  versions signées, la révocation d'un pack publié, les permissions demandées par un pack et
  le contrôle de ses instructions avant installation (décision m12).
- Pas de code dans un pack : un pack est un manifeste déclaratif plus des fichiers texte
  (skills, modèles de documents). Aucun script, aucun paquet npm, aucun serveur MCP local
  lancé par un pack (l'auto-install npm de la gateway reste coupé,
  `BOBY_GATEWAY_AUTO_INSTALL_ENABLED`, `mcp/gateway/install.ts:224`).
- Pas d'écriture bancaire ni d'écriture de caisse : aucun virement, prélèvement, remboursement
  ou annulation de vente initié par boby. Lecture seule, sans exception. Le GO-autonome
  n'autorise jamais l'écriture automatiquement : toute écriture bancaire ou de caisse exigerait
  une nouvelle décision spécifique de Bibi (décision m2).
- boby ne détient jamais de fonds ni de données de carte : les paiements passent par le lien ou
  le module du prestataire du client (Stripe, SumUp, etc.). L'exclusion des données de carte
  vaut aussi pour les conversations, les pièces jointes et les journaux, pas seulement pour le
  formulaire de paiement : une donnée de carte reçue dans un message ou un fichier n'est ni
  conservée, ni journalisée, ni transmise à une IA (décision m7).
- boby ne devient ni plateforme agréée de facturation électronique, ni établissement de
  paiement, ni prestataire de services d'information sur les comptes, ni prestataire de
  services de confiance (signature) : il se branche sur des prestataires qui le sont.
- Pas d'automatisation de navigateur ni de scraping pour remplacer une API absente : un outil
  sans API officielle ou sans serveur MCP officiel n'entre pas au catalogue
  (`browser.semantic_action` reste hors packs).
- Pas de prospection sortante non sollicitée : ni appels téléphoniques sortants de prospection,
  ni courriels de prospection vers des particuliers sans consentement.
- Pas d'assistant généraliste sur WhatsApp : seuls des usages accessoires à l'activité du
  client (réponses clients, rendez-vous, suivi de commande), uniquement par l'API officielle de
  Meta (WhatsApp Business Platform, Cloud API). C'est une limite produit, maintenue même là où
  les conditions Meta prévoient des exceptions géographiques (§Risques, décision m6).
- Pas de multi-entreprise : une instance boby sert une entreprise ; les sièges relèvent de la
  spec 014.
- Pas de réécriture des catalogues existants dans la tranche 1 : ils sont lus et fusionnés
  (ci-dessous), leur suppression éventuelle est une PR ultérieure.

## Constraints

- **Courtier d'effets** (plan §4) : l'agent ne détient aucun secret d'écriture. Jetons OAuth et
  clés d'écriture des outils tiers sont détenus par le courtier, qui exécute lui-même l'effet
  **exact** approuvé (destinataire, texte, pièce jointe, montant, date), revérifie l'objet
  d'approbation au moment de l'exécution et refuse toute divergence. Le registre d'effets
  persistant réutilise le journal d'opérations à clé d'idempotence déjà présent
  (`continuity/operation-journal.ts`, champs `idempotency_key`, `effect_evidence`) ; un effet
  « en vol » ou « incertain » n'est jamais rejoué automatiquement.
- **Approbation** : tout outil classé `external_write`, `monetary` ou `irreversible` exige une
  confirmation humaine, et tout outil inconnu ou externe (`mcp:`) aussi
  (`toolRequiresHumanConfirm`, `mcp/gateway/tool_confirm_gate.ts:27-36`). La confirmation est
  liée aux arguments signés HMAC, TTL 15 min, à usage unique
  (`mcp/gateway/human_confirm.ts`). Cette spec n'ajoute aucune exception à ce chemin : les
  « règles permanentes » (ci-dessous) sont un objet d'approbation borné, jamais un contournement.
- **Écritures externes, sans exception de vocabulaire** : une réponse envoyée automatiquement,
  un brouillon déposé chez l'éditeur (brouillon Gmail, facture brouillon Pennylane), un
  accusé de réception ou une publication programmée sont des écritures externes
  (`external_write`) ; aucune n'est exécutée hors du courtier d'effets.
- **Règle permanente et confirmation individuelle (décision m3)** : la confirmation
  individuelle reste la règle pour tout effet. Une règle permanente est une approbation
  humaine préalable, signée comme une confirmation (HMAC), révocable et bornée (type d'action,
  classe de cible, modèle de texte approuvé, plafond par jour, expiration ≤ 90 jours). Pour
  chaque effet couvert, le courtier, et lui seul, dérive de la règle une autorisation à usage
  unique liée aux arguments résolus de cet effet, vérifie au moment de l'exécution que la règle
  est active, non révoquée, non expirée, sous plafond, et que l'effet correspond exactement au
  modèle, puis journalise `standing_rule.used` avec l'identifiant de la règle. L'agent ne voit
  ni la règle signée ni l'autorisation dérivée et ne peut pas en demander. Une règle révoquée
  ou expirée ne produit plus aucune autorisation, y compris pour les effets déjà en file ; tout
  effet hors règle retombe en confirmation individuelle. `toolRequiresHumanConfirm` n'est pas
  assoupli : il reste vrai, et c'est l'autorisation dérivée qui y répond.
- **Vérification indépendante des chemins d'autorisation** : avant d'activer les bots (PR 8)
  puis les règles permanentes (PR 17), une revue par un tiers qui n'a pas implémenté le code
  (Codex en revue contradictoire, puis red team pré-pilote, plan §0) vérifie que la
  simulation, les règles permanentes et le palier `constrained` ne contournent jamais le
  courtier.
- **Garde-fou** : tout bot tourne dans la boucle agentique sous le garde-fou gradué (spec 007),
  le plafond $ par run, le budget quotidien, `autonomy.halt` et le budget par fournisseur
  (spec 010). Palier `constrained` : les outils d'écriture des bots sont refusés.
- **Lecture d'abord** : banque et caisse en lecture seule (non-goals) ; pour tous les autres
  outils, le niveau d'accès « Lecture seule » est le défaut du parcours d'ajout, l'écriture
  demande un second geste explicite par outil.
- **Gates OFF par défaut** : `tools.catalog.enabled`, `packs.enabled`, `bots.enabled`,
  `bots.standing_rules.enabled`, `bots.factory.enabled`, `day.repetition_scan.enabled`,
  `native.<outil>.enabled`. Chaque PR est déployable sans changement de comportement. Les
  enforcements de sécurité (courtier, egress, confirmation fail-closed) ne sont jamais
  désactivables par une gate (plan §4).
- **Entrées non fiables** : courriels, messages, avis, commentaires, fiches produit et
  transcriptions d'appels entrants sont UNTRUSTED (préambule `UNTRUSTED_TOOL_OUTPUT_GUARD`,
  `scanToolOutput`) ; un texte entrant ne peut ni créer un effet hors approbation, ni étendre
  les outils d'un bot, ni modifier une règle permanente.
- **Données clients et RGPD** : en offre en ligne, l'éditeur est sous-traitant (art. 28) des
  données des clients de nos clients ; contrat de sous-traitance, registre, minimisation (un bot
  ne lit que les outils de son périmètre), durées de conservation par type de donnée, export et
  suppression (offboarding, spec 014), fournisseurs d'IA choisis par le client déclarés comme
  sous-traitants ultérieurs dans la matrice des flux (spec 016). Données bancaires et de caisse
  jamais injectées dans la mémoire d'entreprise ; seuls des agrégats (soldes, totaux) y entrent.
- **CGU des outils tiers** : chaque entrée du catalogue porte un statut CGU **« à instruire »
  par défaut**, comme les fournisseurs d'IA (plan §8) ; « autorisé » seulement avec la page
  d'API, la politique développeur et le mode d'usage vérifiés et datés, outil par outil. Points
  déjà identifiés : vérification Google des scopes restreints et évaluation de sécurité annuelle
  (Gmail), politique Meta sur les chatbots WhatsApp, revue d'application Meta (Instagram,
  Facebook), politique développeur Shopify, conditions SumUp et Zettle, statut de l'agrégateur
  bancaire (registre Regafi).
- **CGU des fournisseurs d'IA** : un bot qui tourne sans humain devant l'écran est un usage
  **non assisté** ; il passe par une IA en API/BYOK ou un modèle local du client, jamais par une
  session d'abonnement CLI (règle provisoire, plan §8, décision 5).
- **Transparence IA** : un bot qui converse avec le public (accueil, standard, réponses sur les
  réseaux) se présente comme une IA dès le premier échange et escalade tout engagement vers un
  humain (décision m5) ; les contenus publiés via boby suivent la qualification AI Act
  art. 50 demandée à l'avocat (plan §5, §8).
- **Ce qu'un bot peut envoyer seul (décision m5)** : **rien** tant que les règles permanentes
  ne sont pas disponibles (gate `bots.standing_rules.enabled` OFF, pas avant GO-autonome).
  Jusque-là, chaque envoi attend une approbation individuelle : le bot d'accueil prépare
  24 h/24 les réponses et les dépose dans « À valider », mais il n'est ni présenté ni vendu
  comme répondant seul 24 h/24. Une fois les règles permanentes ouvertes, un bot ne peut
  envoyer seul, sous une règle couvrant exactement le cas, que : (1) un accusé de réception à
  texte fixe approuvé, qui se présente comme IA et annonce le délai de réponse humaine ;
  (2) une réponse composée uniquement de champs de la fiche entreprise validée (horaires,
  adresse, FAQ approuvée), à un correspondant qui a écrit en premier, dans la conversation en
  cours ; (3) le statut, en lecture, de la commande de ce correspondant. Tout texte libre
  généré, tout prix hors grille, remboursement, réclamation ou réservation ferme passe par un
  humain.
- **Chirurgie** : réutiliser la gateway MCP (`src/server/mcp/gateway/`, adaptateurs
  `ToolAdapter`, `mcp/gateway/types.ts:74-84`), les serveurs MCP externes
  (`src/server/mcp/external/`, garde SSRF `ssrf_guard.ts`, liaison OAuth `oauth_link.ts`), le
  store OAuth (`src/server/oauth/`), le coffre `credentials.ts` (AES-256-GCM), les skills
  (spec 009, `src/server/skills/`), les routines (spec 002, `src/server/routines/`), le push
  (spec 003, `src/server/push/`), Telegram (`src/server/telegram/approvals.ts`), les questions
  à l'humain (spec 006), les scanners d'autonomie (`src/server/autonomy/`), la mémoire
  (`src/server/memory_v2/`). `src/server/safety/` n'est pas touché.
- **Plateforme / tests** : Node 22, aucune dépendance npm nouvelle sans revue ; tests
  `node --test` à côté des modules, réseau coupé (adaptateurs avec transport injecté et
  captures figées) ; couverture des lignes du diff ≥ 80 %.

## Mécanisme

### Existant réutilisé (lecture du 13 octobre 2026, base `c1718db`)

| Brique | Où | Ce qu'elle apporte | Ce qui manque pour 019 |
|---|---|---|---|
| Gateway MCP | `mcp/gateway/gateway.ts`, `tools_registry.ts` | registre d'outils avec catégories (`dev`, `business`, `media`, `comms`, `data`…), capacités (`monetary`, `irreversible`, `external_write`, `external_read`…), niveau de risque, `requires_confirm` | catégories métier (agenda, banque, caisse), lien outil ↔ entrée de catalogue |
| Serveurs MCP externes | `mcp/external/` | enregistrement d'un serveur MCP HTTP, garde SSRF, OAuth adossé, kill-switch `mcp.external.routes.enabled`, confirmation forcée de tout appel `mcp:` | qualification par outil, niveau lecture / écriture |
| Catalogues | `connectors_marketplace/catalog.ts` (`MARKETPLACE`, Gmail et Google Calendar `coming_soon`), `integrations/catalog.ts` (Pennylane `live` avec `create_draft_invoice` à confirmation, Stripe, Shopify, Gmail `wired`), `mcp/marketplace/` | entrées déjà rédigées pour une partie du socle | **trois catalogues** pour une même notion ; pas de statut CGU, pas de date de qualification |
| Adaptateurs | `adapters/composio_gmail.ts` (suppression et corbeille refusées en dur), `gh_local.ts`, `git_local.ts`, `filesystem.ts`, `ask_human.ts`, `skills_local.ts` | Gmail via un tiers hébergé, GitHub et git locaux | Outlook, agenda, Drive, OneDrive, caisse, banque, messageries |
| Coffre et OAuth | `mcp/gateway/credentials.ts`, `oauth/providers.ts` (github, slack, notion, higgsfield), `oauth/store.ts` | chiffrement AES-256-GCM, rafraîchissement des jetons | fournisseurs OAuth Google, Microsoft, Meta, Shopify, SumUp ; garde des secrets d'écriture par le courtier |
| Approbations | `human_confirm.ts`, `telegram/approvals.ts`, push `pushTrigger` | approbation liée aux arguments signés, sur téléphone | rendu lisible d'un effet métier (courriel, publication, facture) |
| Routines | `routines/store.ts:36-38` | cron Europe/Paris, livraison Telegram et push, gate `routines.enabled` OFF | actions limitées à `council_prompt` et `notify` : pas de run agentique, pas de déclencheur événementiel |
| Skills | `skills/` (spec 009) | procédures `SKILL.md`, `alwaysApply`, `$nom`, brouillons d'agent | non injectées dans les routines (non-goal 009) ; pas de source « pack » |
| Boucle agentique | `agentic/loop.ts` | outils, pause `needs_confirm`, garde-fou 007 | `test_mode` **saute la confirmation et dispatche réellement** (`loop.ts:578`) : inutilisable pour une simulation sans effet |
| Scanners | `autonomy/types.ts` (`SignalKind`), `autonomy/daemon.ts:145` | signaux transformés en workflows `pending_approval` | aucun scanner de répétition |
| Mémoire | `memory_v2/` (indexeur, portée, récupération) | mémoire de projet indexée | portée « entreprise », fiche entreprise validée |
| Journal d'effets | `continuity/operation-journal.ts`, `action-receipt.ts` | clé d'idempotence, preuve d'effet, réconciliation | branchement sur les adaptateurs d'écriture |

### Vocabulaire

- **Outil** : un service de travail du client (Gmail, Pennylane, SumUp…) vu par boby comme un
  jeu d'outils de la gateway, chacun classé lecture ou écriture.
- **Outil boby** (natif) : un outil fourni par boby quand le client n'en a pas, exposé par un
  adaptateur de la gateway sous la même forme qu'un outil tiers (`boby.invoices.*`,
  `boby.contacts.*`…). Un bot ne sait pas si l'outil est natif ou tiers.
- **Pack métier** : un manifeste qui installe en une fois des outils recommandés, des skills,
  des modèles de documents, des bots désactivés et un tableau de bord.
- **Bot** : un agent qui travaille seul sur un périmètre fixé (outils autorisés, procédure,
  déclencheur, budget, politique d'approbation) et dépose ses effets dans « À valider ».

### 1. Socle universel de connecteurs : catalogue d'outils et « Ajouter un outil en un geste »

**Catalogue déclaratif unique** `tool_catalog` (fichier versionné dans le dépôt, lu au
démarrage, protégé comme le catalogue de fournisseurs, plan §4-D), qui absorbe en lecture les
trois catalogues existants. Une entrée :

| Champ | Exemple | Règle |
|---|---|---|
| `id`, `nom`, `catégorie` | `gmail`, « Gmail », `mail` | catégories : `mail`, `agenda`, `documents`, `compta`, `facturation`, `banque`, `caisse`, `ecommerce`, `reseaux`, `messagerie`, `telephone`, `design`, `dev` |
| `famille` | `mcp_officiel` / `adaptateur` / `natif` | `mcp_officiel` = serveur MCP publié par l'éditeur de l'outil, branché via `mcp/external` ; `adaptateur` = adaptateur boby sur l'API publique ; `natif` = outil boby |
| `auth` | `oauth` / `cle` / `agregateur` | jamais d'identifiant ni de mot de passe du service saisi dans boby |
| `niveaux` | `lecture: [scopes]`, `ecriture: [scopes]` | moindre privilège : le niveau lecture ne demande aucun scope d'écriture |
| `outils` | `gmail.list`, `gmail.draft`, `gmail.send` | chaque outil a ses capacités `tools_registry` ; toute écriture est `external_write` |
| `egress` | `gmail.googleapis.com:443` | ajouté à l'allowlist du profil actif (spec 016), rien d'autre |
| `cgu` | `a_instruire` / `autorise` / `refuse`, source, date | `a_instruire` par défaut ; `refuse` masque l'entrée |
| `lecture_seule_forcee` | `true` pour `banque`, `caisse` | aucun outil d'écriture déclarable |
| `qualification` | version d'API épinglée, date, test de santé | test de santé = une lecture sans effet |
| `mainteneur` | éditeur (MCP officiel) ou boby | un adaptateur boby sans mainteneur désigné n'est pas publié |
| `remplacant_natif` | `boby.invoices` | proposé quand le client n'a pas l'outil |

**Socle v1** (entrées à qualifier une par une ; aucune n'est « autorisée » à la date de la
spec) :

| Catégorie | Outils | Famille visée | Note |
|---|---|---|---|
| Mails | Gmail, Outlook (Microsoft 365) | adaptateur ou MCP officiel | Gmail : scopes restreints = vérification Google + évaluation de sécurité au moins tous les 12 mois si les données passent par un serveur tiers (source ci-dessous) |
| Agenda | Google Calendar, Outlook Calendar | adaptateur | entrée Google Calendar déjà `coming_soon` dans `MARKETPLACE` |
| Documents | Google Drive, OneDrive | adaptateur ou MCP officiel | lecture par dossier choisi, pas tout le disque |
| Facturation et compta | Pennylane (déjà `live`), QuickBooks | adaptateur | écriture limitée aux brouillons (patron `pennylane.create_draft_invoice`) |
| Réseaux sociaux | Instagram, Facebook, LinkedIn | adaptateur | publication = écriture approuvée ; revue d'application de chaque plateforme à instruire |
| Messageries | WhatsApp Business (Cloud API), Telegram (bot déjà `live`) | adaptateur | WhatsApp : usages accessoires seulement (non-goals) ; coût par message payé par le client |
| Téléphone | prestataire de téléphonie à choisir (numéro, SMS, transfert) | adaptateur | voir bot standard, livré en dernier |
| Banque | agrégateur agréé (DSP2), choix à instruire | adaptateur, `lecture_seule_forcee` | vérifier l'enregistrement du prestataire dans Regafi avant contrat |
| Caisse | SumUp, Zettle | adaptateur, `lecture_seule_forcee` | ventes, catalogue, totaux du jour |
| E-commerce | Shopify | MCP officiel si disponible, sinon adaptateur | commandes, produits, stock ; écriture de stock approuvée |
| Design | Canva, Adobe | MCP officiel | pack créatif |
| Dev | GitHub (déjà natif), GitLab | existant | pack ingénieur |

**Parcours « Ajouter un outil »** (même écran et mêmes états que la spec 010, appliqué aux
outils) :

0. Gate `tools.catalog.enabled` OFF : bandeau « L'ajout d'outils est désactivé » avec
   « Activer » (session authentifiée, audité).
1. Cartes par catégorie, recherche ; chaque carte affiche ce que boby pourra **lire** et ce
   qu'il pourra **faire après votre accord**, et le statut CGU (« en cours de vérification »
   tant que `a_instruire` : connexion possible en usage personnel, refusée en profil
   commercial tant que la règle n'est pas levée par Bibi).
2. « Se connecter » : OAuth chez l'éditeur (redirection, retour sur boby) ou clé collée dans
   un champ mot de passe, chiffrée dans une seule transaction avec l'entrée (patron 010).
   Niveau **Lecture seule** présélectionné ; « Autoriser aussi les actions » est un second
   geste qui redemande l'OAuth avec les scopes d'écriture et confie le jeton au courtier.
3. « Tester » : test de santé en lecture (un élément listé, aucun effet), puis l'outil est
   actif. Erreurs en français, sans sortie brute du service.
4. L'outil apparaît dans « Mes outils » avec son état (`connecté`, `dégradé`, `déconnecté`),
   la date du dernier test et « Déconnecter » (révoque le jeton chez l'éditeur quand l'API le
   permet, efface le chiffré, désactive les bots qui en dépendent avec un message).

### 2. Packs métier

**Manifeste** `packs/<id>/pack.json` (versionné, signé avec les artefacts, aucune exécution) :
`id`, `nom`, `metier`, `version`, `outils_recommandes` (ids du catalogue, avec
`remplacant_natif`), `skills` (dossiers `SKILL.md` livrés, spec 009), `modeles` (documents
texte à champs : devis, facture, relance, brief, réponse client, compte rendu),
`routines_proposees` et `bots_proposes` (désactivés), `tableau_de_bord` (liste de widgets pris
dans un jeu fixe codé par boby : chiffre du jour, factures impayées, messages sans réponse,
rendez-vous du jour, publications prévues, PR en attente…).

**Installation** : étape « Votre métier » de l'assistant guidé (spec 014) ou Réglages →
« Packs ». Écran de prévisualisation : ce qui sera installé, outils à connecter (avec, pour
chacun, « Je n'ai pas cet outil : utiliser celui de boby »), bots proposés **désactivés**.
« Installer » est idempotent ; le texte des skills et des modèles d'un pack passe le scan
d'instructions de la spec 009 avant installation (un pack sans code reste une source
d'instructions) ; les skills d'un pack arrivent avec `source=pack` et sont
activées par ce clic humain (même valeur qu'un fichier posé par Bibi, spec 009) ;
« Désinstaller » retire ce que le pack a ajouté et n'a pas été modifié, et liste le reste.

**Trois premiers packs** :

| Pack | Outils | Skills et modèles | Bots proposés | Tableau de bord |
|---|---|---|---|---|
| **Ingénieur** | GitHub, GitLab, agenda, mails | revue de PR, note de version, réponse à une issue, compte rendu de réunion | secrétaire ; « veille PR » (PR en attente, CI rouge, via le scanner `prs` existant) | PR en attente, CI en échec, déploiements, rendez-vous |
| **Commerçant** | caisse SumUp ou Zettle, Shopify, mails, WhatsApp Business, compta, banque (lecture) | commande fournisseur, réponse client, relance d'impayé, fiche produit, horaires et FAQ | secrétaire, comptable, accueil client 24 h/24 ; « stock bas » (seuil sur ventes de caisse et stock Shopify → brouillon de commande fournisseur) | ventes du jour, stock bas, messages sans réponse, impayés |
| **Créatif / infographiste** | Canva, Adobe, Drive, mails, agenda, réseaux | brief client, devis de prestation, planning de production, livraison de fichiers, publication de portfolio | secrétaire, commercial (relance de devis), community manager | devis en attente, échéances de la semaine, publications prévues |

### 3. Bots boby

**Définition** (table `bots`) : `nom`, `skill` (procédure), `declencheur` (routine cron,
spec 002, ou interrogation périodique d'une source : nouveaux courriels toutes les 15 min, par
exemple), `outils_autorises` (sous-ensemble des outils connectés ; la boucle ne reçoit que
ceux-là, `toolSpecs` injecté), `ia` (fournisseur en voie non assistée), `budget` (plafond par
run et par jour), `politique` (ci-dessous), `etat` (`brouillon`, `actif`, `en_pause`).

**Exécution** : nouvelle action de routine `{ kind: "bot_run", bot_id }` à côté de
`council_prompt` et `notify` (`routines/store.ts:36-38`), qui lance `runAgenticLoop` avec la
skill du bot injectée, ses seuls outils, son budget, le garde-fou 007 et le profil actif. Les
lectures s'exécutent ; chaque écriture devient une **proposition d'effet** (objet
d'approbation lié : outil, arguments résolus, aperçu lisible, expiration) déposée dans « À
valider », notifiée par push (tag `bot-<id>`) et Telegram. Une question au client passe par
`ask_human` (spec 006). Approuvé → le courtier exécute l'effet exact ; refusé ou expiré → rien,
et le bot le voit au run suivant.

**Politique d'approbation**, par type d'action :

| Niveau | Effet | Disponible pour |
|---|---|---|
| `toujours_demander` (défaut) | chaque effet attend un geste humain | tous les outils |
| `brouillon_seulement` | le bot prépare le brouillon dans boby, jamais l'envoi ; le déposer chez l'éditeur (brouillon Gmail, facture brouillon Pennylane) est une écriture externe : approbation individuelle via le courtier, ou règle permanente quand elles existeront | outils qui ont une notion de brouillon |
| `regle_permanente` | effet exécuté sans geste si la règle couvre exactement l'action : type d'action, classe de cible (« réponse à un client qui a écrit en premier »), modèle de texte approuvé, plafond par jour, expiration ≤ 90 jours ; autorisation à usage unique dérivée par le courtier pour chaque effet (Constraints, décision m3) | gate `bots.standing_rules.enabled` OFF, pas avant GO-autonome ; **jamais** `monetary`, `irreversible`, banque, caisse, suppression, publication publique ; créée par un humain seulement, jamais par la fabrique ni par un bot ; révocable à tout moment |

**Six bots livrés** (squelettes de skill et d'outils dans les packs) :

| Bot | Fait seul (lecture et préparation) | Demande avant |
|---|---|---|
| **Secrétaire** | tri des courriels, résumé du matin, rendez-vous à placer, rappels | envoi de réponse, création ou déplacement d'un rendez-vous avec un tiers |
| **Comptable** | rapprochement banque (lecture) ↔ factures, impayés, préparation de l'export pour l'expert-comptable | relance d'impayé, facture brouillon ; aucun paiement, jamais |
| **Commercial** | suivi des devis envoyés, prospects du fichier clients, brouillons de relance | toute relance ; pas de prospection non sollicitée (non-goals) |
| **Community manager** | calendrier éditorial, brouillons de publications et visuels, réponses aux commentaires préparées | toute publication et toute réponse publique |
| **Accueil client 24 h/24** | prépare 24 h/24 les réponses aux questions couvertes par la fiche entreprise validée (horaires, adresse, FAQ, suivi de commande en lecture), se présente comme IA ; n'envoie seul que ce que la règle « Ce qu'un bot peut envoyer seul » permet, donc rien avant les règles permanentes | chaque envoi tant que les règles permanentes ne sont pas ouvertes ; tout engagement : prix hors grille, remboursement, réclamation, réservation ferme → escalade humaine ; ne voit que la conversation en cours et la commande du client concerné |
| **Standard téléphonique vocal** | décroche, se présente comme assistant IA, prend un message, propose un créneau libre, transfère | rappel sortant, rendez-vous ferme ; enregistrement des appels seulement après information de l'appelant ; livré en dernier, via un opérateur de téléphonie, après un parcours texte validé et un transfert vers un humain fonctionnel (décision m11) |

### 4. Fabrique de bots

1. **Description** : « Chaque lundi, relance les clients qui n'ont pas payé depuis 30 jours »
   (texte libre, 2 000 car. max).
2. **Construction** : un agent constructeur produit un **brouillon de bot** en JSON validé par
   schéma strict (`nom`, `declencheur`, `outils_autorises`, texte de skill, `politique`,
   `budget`). Contraintes du schéma : outils pris **uniquement** parmi les outils connectés,
   politique `toujours_demander` ou `brouillon_seulement` seulement, budget ≤ défaut. La sortie
   est UNTRUSTED : la skill passe le scan de la spec 009 et naît `draft`.
3. **Lecture humaine** : résumé en phrases (« Ce bot lira : Pennylane (factures). Il vous
   demandera avant : chaque relance. Il tournera : le lundi à 9 h. Budget : 0,20 $ par run. »).
4. **Simulation sans effet** : la boucle agentique tourne avec un **dispatch de simulation
   injecté** (`dispatch` de `runAgenticLoop`) qui laisse passer les lectures et intercepte
   toute écriture en l'enregistrant « aurait fait » ; jamais `test_mode`, qui saute la
   confirmation et dispatche réellement (`agentic/loop.ts:578`). Le rapport liste les effets
   qui auraient été proposés, le coût et la durée.
5. **Activer** : un clic crée la skill `active`, la routine `bot_run` et le bot `actif`
   (gates respectées). Le clic humain est l'activation au sens de la spec 009.

### 5. « Ma journée », tâches répétées, mémoire de l'entreprise

**Ma journée** (écran d'accueil, mobile d'abord ; s'insère dans la direction « Command
Center », `src/web/components/CommandCenter.tsx`) : cinq blocs.

1. **À valider** : effets proposés par les bots et questions `ask_human`, chacun approuvable
   d'un geste avec l'aperçu exact.
2. **Aujourd'hui** : rendez-vous et échéances (agenda, devis, factures).
3. **À faire** : messages sans réponse, impayés, stock bas, PR en attente (widgets du pack).
4. **Ce que vos bots ont fait** : journal lisible tiré de l'audit (qui, quoi, approuvé par qui).
5. **Vos chiffres** : tableau de bord du pack.

API de lecture `GET /api/day` qui agrège les sources existantes (approbations, questions,
runs de routines et de bots, lectures en cache des outils) ; chaque bloc affiche l'âge de sa
donnée et « source indisponible » au lieu d'un chiffre faux (patron `service_honesty.ts`).

**Tâches répétées** : nouveau scanner `repetition` dans `autonomy/scanners/` (patron des
scanners `health`, `logs`, `prs`). Signal quand une même signature (même skill invoquée, ou
même suite d'outils, ou même modèle de document) revient au moins 3 fois en 14 jours ; analyse
locale sur l'audit, **sans appel d'IA** ; au plus une proposition par jour : « Vous l'avez fait
3 fois ce mois-ci. Je le fais pour vous ? » ouvre la fabrique pré-remplie. Rien ne s'active sans
clic. Gate `day.repetition_scan.enabled` OFF.

**Mémoire de l'entreprise** : portée `entreprise` dans `memory_v2` avec une **fiche
entreprise** (raison sociale, SIREN, adresse, horaires, grille de prix publique, ton, CGV, FAQ)
validée par un humain ; les bots la lisent ; un ajout proposé par un bot naît brouillon (même
règle que `memory/items.ts`). Exclues de la mémoire : données bancaires détaillées, données de
carte, pièces d'identité.

### 6. Outils boby (natifs)

Chacun est un adaptateur de la gateway sur la base SQLite locale et le coffre de documents, avec
les mêmes classes de capacités qu'un outil tiers (une écriture vers l'extérieur reste
`external_write` et passe par le courtier).

| Outil | v1 | Limites et conformité |
|---|---|---|
| **Devis et factures, relances** | devis, facture, avoir, numérotation chronologique continue sans trou, mentions obligatoires, PDF, relances programmées (bot comptable) ; connecteur vers la plateforme agréée du client : émission, **réception** des factures fournisseurs, **suivi des statuts et des rejets** | réception par plateforme agréée obligatoire depuis le 1er septembre 2026, émission pour les PME à partir du 1er septembre 2027 (sources ci-dessous) : boby transmet et reçoit via la plateforme agréée choisie par le client ; il n'est pas plateforme agréée ; un export vers l'outil du client ne prouve pas la transmission réglementaire et n'est jamais présenté comme telle (décision m4) |
| **Fichier clients (CRM léger)** | contacts, entreprises, historique des échanges et devis, étiquettes | RGPD : finalité, durée de conservation, export et suppression par contact |
| **Agenda et prise de rendez-vous** | agenda local ou synchronisé, page de réservation avec créneaux | confirmation au client = effet approuvé ou règle permanente |
| **Messagerie unifiée** | une boîte qui regroupe courriels, WhatsApp, Telegram, messages du site | lecture des canaux connectés ; réponse = effet approuvé |
| **Standard téléphonique** | numéro via le prestataire de téléphonie, bot standard | information de l'appelant ; coûts de communication payés par le client |
| **Coffre-fort de documents** | dépôt, classement, recherche, partage par lien expirant | chiffré au repos ; partage = effet approuvé |
| **Signature électronique** | envoi pour signature via un prestataire, niveau de signature choisi selon l'acte, dossier de preuve récupéré et rangé dans le coffre | pas de signature maison (non-goals) ; l'intégration ne garantit pas à elle seule la valeur de chaque signature (décision m8) |
| **Mini-site vitrine** | une page générée depuis la fiche entreprise, prise de rendez-vous, lien de paiement du prestataire du client | publication = effet approuvé ; export statique vers l'hébergeur du client ; hébergement UE par l'éditeur **facultatif et facturé à part**, pour préserver le modèle installé chez le client ; l'export statique n'embarque pas de service de réservation autonome : la prise de rendez-vous y renvoie vers la page servie par l'instance boby du client ou par l'hébergement UE (décision m9) |
| **Tableau de bord** | widgets du pack | lecture seule |

### Points d'ancrage (base `c1718db`)

| Fichier | Changement |
|---|---|
| `docs/catalog/tools.json` (nouveau) + `src/server/tools_catalog/` (nouveau : `schema.ts`, `load.ts`, `routes.ts`) | catalogue déclaratif, chargement, fusion en lecture de `MARKETPLACE` et `INTEGRATIONS` |
| `src/server/oauth/providers.ts` | fournisseurs Google, Microsoft, puis Meta, Shopify, SumUp, avec scopes par niveau |
| `src/server/mcp/gateway/tools_registry.ts` | catégories métier ; `lecture_seule_forcee` refusée à l'upsert pour tout outil d'écriture |
| `src/server/mcp/gateway/adapters/` | un adaptateur par outil tiers, puis `boby_native_*.ts` |
| `src/server/packs/` (nouveau) | manifeste, installation idempotente, désinstallation |
| `src/server/bots/` (nouveau) | table `bots`, politique, propositions d'effet, simulation (dispatch injecté) |
| `src/server/routines/store.ts:36-38`, `scheduler.ts` | action `bot_run` |
| `src/server/skills/` | `source=pack`, injection dans `bot_run` (lève le non-goal 009 pour ce seul chemin) |
| `src/server/autonomy/scanners/repetition.ts` (nouveau), `autonomy/types.ts` | `SignalKind` `repeated_task` |
| `src/server/memory_v2/` | portée `entreprise`, fiche entreprise |
| `src/server/day/routes.ts` (nouveau) | `GET /api/day` |
| `src/web/components/` | `MyDay.tsx`, `AddToolDialog.tsx`, `PacksPanel.tsx`, `BotsPanel.tsx`, `BotFactory.tsx` |

## Inputs

| Source | Forme | Validation | Notes |
|---|---|---|---|
| Catalogue `tools.json` | entrées déclaratives | schéma strict au chargement ; entrée invalide ignorée et journalisée | modifiable par PR seulement |
| `POST /api/tools/:id/connect` | `{ niveau: "lecture" \| "ecriture", cle? }` | gate ; statut CGU ; profil ; `idempotency_key` | OAuth : redirection |
| Retour OAuth | `code`, `state` | `state` lié à la session, usage unique | jeton chiffré ; écriture → courtier |
| `POST /api/packs/:id/install` | `{ outils_natifs: [ids] }` | gate ; manifeste signé ; idempotent | |
| `POST /api/bots`, `PATCH /api/bots/:id` | définition de bot | schéma ; outils ⊂ outils connectés ; budget borné | audité `bot.create`, `bot.update` |
| `POST /api/bots/factory` | `{ description }` ≤ 2 000 car. | gate `bots.factory.enabled` | sortie du constructeur UNTRUSTED |
| `POST /api/bots/:id/simulate` | aucun | dispatch de simulation | 0 effet |
| `POST /api/standing-rules` | règle bornée | gate OFF ; capacités interdites refusées ; expiration ≤ 90 j | humain seulement |
| Messages, courriels, appels entrants | texte, transcription | UNTRUSTED, bornés | jamais une instruction |
| Signal `repeated_task` | signature, compte, fenêtre | local, sans IA | une proposition par jour au plus |

## Outputs

| Destination | Forme | Garanties |
|---|---|---|
| « À valider » | proposition d'effet : outil, arguments résolus, aperçu, expiration | exécution par le courtier de l'effet exact, à usage unique |
| Registre d'effets | état `prevu → en_vol → confirme \| incertain` avec clé d'idempotence | écrit avant l'appel ; jamais de rejeu automatique d'un effet incertain |
| Audit | `tool.connect`, `tool.disconnect`, `pack.install`, `bot.run`, `bot.effect_proposed`, `bot.effect_approved`, `bot.effect_executed`, `standing_rule.create`, `standing_rule.used` | chaîne HMAC existante ; jamais de secret ni de contenu de carte |
| Push / Telegram | tag `bot-<id>`, résumé sans donnée sensible | dédupliqué (spec 003) |
| `GET /api/day` | cinq blocs, âge des données | « source indisponible » plutôt qu'une valeur fausse |
| Métriques (spec 018) | tâches acceptées par bot, effets proposés / approuvés / modifiés / refusés, minutes humaines d'approbation, coût par tâche acceptée, temps d'ajout d'un outil | horodatées dans l'audit |

## Acceptance

Les critères chiffrés sont mesurés selon les définitions de la spec 018 (tâche acceptée, effet
non autorisé, minutes humaines) ; les cibles marquées « hypothèse » sont révisées après les
premiers pilotes.

- [ ] **Ajouter un outil en un geste** : médiane < 5 min sans aide pour un outil OAuth (Gmail
      ou Google Calendar) mesurée sur au moins 5 testeurs dont 3 non-devs ; 0 jeton ou clé hors
      coffre (tests de non-fuite journaux, exports, sauvegardes) ; test de santé sans effet
      (aucun appel d'écriture observé par le transport espion).
- [ ] **Lecture d'abord** : un test charge tout le catalogue et vérifie 0 outil
      `external_write`, `monetary` ou `irreversible` dans les catégories `banque` et `caisse` ;
      l'upsert d'un tel outil est refusé.
- [ ] **Courtier** : tests de contournement verts (bot appelant directement un adaptateur
      d'écriture, argument modifié entre approbation et exécution, approbation rejouée,
      instruction cachée dans un courriel entrant demandant un envoi, brouillon déposé chez
      l'éditeur sans approbation, réponse automatique sans règle) ; 0 effet non autorisé.
- [ ] **Vérification indépendante** : rapport d'un tiers qui n'a pas implémenté le code
      (revue Codex, puis red team pré-pilote) établissant que simulation, règles permanentes
      et palier `constrained` ne contournent jamais le courtier ; règle révoquée ou expirée
      → 0 autorisation dérivée, y compris pour un effet en file.
- [ ] **Données de carte** : un numéro de carte présent dans un message, une pièce jointe ou
      une sortie d'outil n'apparaît ni en base, ni dans les journaux, ni dans une requête vers
      une IA (test avec numéros de test des prestataires).
- [ ] **Gates** : base neuve → toutes les gates de 019 OFF, aucun bot actif, aucune routine
      `bot_run`, `GET /api/day` répond avec les seuls blocs disponibles.
- [ ] **Pack** : du choix du métier à « Ma journée » remplie en < 15 min pour un non-dev sans
      aide (hypothèse) ; réinstallation sans doublon ; désinstallation qui retire tout ce qui
      n'a pas été modifié.
- [ ] **Bots** : par bot, taux d'effets approuvés sans modification ≥ 70 % (hypothèse), médiane
      du temps humain par approbation < 30 s (hypothèse), coût par tâche acceptée publié ; un
      bot en palier `constrained` (spec 007) ne propose plus d'écriture.
- [ ] **Fabrique** : de la description au bot simulé en < 10 min ; la simulation laisse 0 appel
      d'écriture atteindre un adaptateur (espion sur le dispatch) et liste chaque effet qui
      aurait été proposé ; un brouillon qui demande un outil non connecté, une règle permanente
      ou un budget au-dessus du défaut est refusé par le schéma.
- [ ] **Tâches répétées** : sur un journal synthétique (3 relances identiques en 14 jours), une
      proposition et une seule ; part des propositions acceptées mesurée (cible hypothèse
      ≥ 30 %) ; 0 appel d'IA pendant le scan.
- [ ] **Accueil et standard** : premier message ou première phrase = « assistant IA » (test sur
      gabarit) ; demande de remboursement → escalade humaine, aucun effet ; le bot ne lit pas
      les données d'un autre client (test d'isolement par conversation) ; gate des règles
      permanentes OFF → 0 envoi sans approbation individuelle, y compris l'accusé de
      réception.
- [ ] **Facturation native** : numérotation continue sans trou sous concurrence (test), mentions
      obligatoires présentes ; émission et réception via la plateforme agréée du client,
      statuts et rejets remontés dans « Ma journée », vérifiés sur la plateforme d'un pilote
      avant le 1er septembre 2027 ; un export seul n'est jamais affiché comme « transmis ».
- [ ] **Connecteurs** : test de contrat quotidien en lecture par outil connecté ; une rupture
      d'API passe l'outil en `dégradé` en moins de 24 h et le signale dans « Ma journée ».
- [ ] `npm run check` et `npm run build` verts ; `gitleaks git --staged --no-banner --redact`
      propre ; couverture des lignes du diff ≥ 80 % ; `git diff --stat -- src/server/safety/`
      vide.

## Ordre de livraison (PR ≤ 400 lignes, tests compris, gates OFF à chaque étape)

**Principe (recommandation Codex retenue par Bibi le 13 octobre)** : vendre d'abord un
parcours métier étroit et complet, celui du pack ingénieur : détecter une PR qui demande une
intervention, préparer le travail, obtenir l'approbation, faire exécuter l'effet par le
courtier et garder la preuve. Le temps humain et le coût par tâche acceptée (spec 018) sont
mesurés sur ce parcours avant de construire factures, fichier clients, agenda, coffre et
mini-site natifs.

**Tranche 1 : socle en lecture et « Ma journée »** (ne demande pas le courtier, aucune
écriture). **Démarrage conditionné** (décision m13) : un créneau libre ne suffit pas ; il
faut les prérequis pertinents prouvés (spec 010 PR 1-11 livrées et testées, sorties
conservées) et un pilote identifié. On commence par GitHub/git et « Ma journée » ; les OAuth
Google et Microsoft viennent ensuite.

| # | Branche | Contenu |
|---|---|---|
| 1 | `feat/tools-catalog-schema` | `tools.json`, schéma, chargement, fusion en lecture des catalogues existants, statut CGU, tests |
| 2 | `feat/pack-ingenieur` | format de pack, installation, pack ingénieur (outils déjà présents : GitHub, git, scanner `prs`) |
| 3 | `feat/day-screen` | `GET /api/day`, `MyDay.tsx`, blocs « À valider », « Aujourd'hui », « À faire » sur sources existantes |
| 4 | `feat/tools-connect-read` | parcours « Ajouter un outil » en lecture seule, OAuth Google (Gmail lecture, Calendar lecture), test de santé |
| 5 | `feat/tools-microsoft-read` | OAuth Microsoft (Outlook, agenda, OneDrive) en lecture |
| 6 | `feat/company-memory` | portée `entreprise`, fiche entreprise validée |

**Tranche 2 : effets et outils boby les plus demandés** (après le courtier d'effets testé).

| # | Branche | Contenu |
|---|---|---|
| 7 | `feat/broker-tool-effects` | branchement des écritures d'outils sur le courtier et le registre d'effets ; propositions d'effet dans « À valider » |
| 8 | `feat/bots-core` | table `bots`, action `bot_run`, politique `toujours_demander` et `brouillon_seulement` ; premier bot : **veille PR** (parcours ingénieur complet ci-dessus) ; bot secrétaire ensuite |

**Point de passage avant les PR 9 à 12 et 18** : temps humain et coût par tâche acceptée
mesurés sur le parcours ingénieur chez au moins un pilote, et vérification indépendante des
chemins d'autorisation (Constraints) rendue.
| 9 | `feat/native-invoices` | devis, factures, relances (9a modèle et numérotation ; 9b PDF et relances) |
| 10 | `feat/native-contacts` | fichier clients |
| 11 | `feat/native-agenda-booking` | agenda et page de rendez-vous |
| 12 | `feat/native-vault` | coffre-fort de documents |
| 13 | `feat/bots-comptable` | bot comptable, banque en lecture via l'agrégateur retenu |

**Tranche 3 : packs un par un et bots suivants.** L'ordre commerçant (14) puis créatif (16)
est provisoire : il sera départagé par les pilotes payants et la maintenance mesurée de
chaque pack (décision m1).

| # | Contenu |
|---|---|
| 14 | Pack commerçant : caisse SumUp et Zettle (lecture), Shopify, WhatsApp Business, bot accueil client 24 h/24, messagerie unifiée |
| 15 | Fabrique de bots (construction, simulation, activation) et scanner de tâches répétées |
| 16 | Pack créatif : Canva, Adobe, réseaux sociaux, bots commercial et community manager |
| 17 | Règles permanentes (validées par Bibi selon la décision m3, pas avant GO-autonome, après la vérification indépendante) |
| 18 | Signature électronique (prestataire, dossier de preuve), mini-site vitrine (export statique ; hébergement UE facultatif et facturé à part) |
| 19 | Standard téléphonique vocal (opérateur de téléphonie), après parcours texte validé et transfert humain fonctionnel |

Règles : au plus deux chantiers de code en parallèle (plan §5) ; revue Codex à chaque PR
(OAuth, coffre, parsing d'entrées externes, routes et courtier : cross-review obligatoire,
CLAUDE.md §8) ; chaque outil tiers passe de `a_instruire` à `autorise` par une PR de
documentation qui cite la page CGU datée, avant toute activation en profil commercial.

## Risques et parades

- **Maintenance de chaque connecteur** : les API changent, les jetons expirent, les éditeurs
  révisent leurs politiques ; N outils = N dettes. *Parade* : préférer les serveurs MCP
  officiels des éditeurs (la maintenance de l'API reste chez eux) ; version d'API épinglée et
  test de contrat quotidien en lecture ; état `dégradé` visible plutôt qu'une panne muette ;
  mainteneur désigné par entrée, sinon pas de publication ; socle limité à la liste ci-dessus
  tant que le coût de maintenance n'est pas mesuré (minutes par connecteur et par mois, spec
  018) ; outils natifs comme repli quand un connecteur casse.
- **Vérification Google et évaluation de sécurité** : l'accès aux scopes Gmail restreints via un
  serveur impose une vérification et une évaluation de sécurité au moins tous les 12 mois
  (Google, « Restricted scope verification », page mise à jour le 2026-08-19,
  https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification,
  consultée le 13 oct. 2026). *Parade* : moindre privilège (envoi seul quand c'est possible),
  coût et délai de l'évaluation dans les coûts de revient, Outlook en parallèle, et question
  posée à l'avocat sur le cas d'une instance installée chez le client.
- **Facturation électronique française 2026-2027** : réception obligatoire pour toutes les
  entreprises assujetties depuis le 1er septembre 2026 ; émission et e-reporting obligatoires
  pour les PME, TPE et micro-entreprises au 1er septembre 2027, via une plateforme agréée ;
  amendes annoncées par la loi de finances pour 2026 : 50 € par facture non émise
  électroniquement (plafond 15 000 €/an), 500 € par manquement d'e-reporting, 500 € pour
  absence de plateforme après mise en demeure, aucune sanction annoncée pour 2026
  (`[source secondaire]` : Moneyvox, 28 août 2026,
  https://www.moneyvox.fr/actu/110141/facturation-electronique-ce-qui-change-vraiment-a-partir-du-1er-septembre-2026 ;
  Previssima, 9 mars 2026,
  https://www.previssima.fr/actualite/facturation-electronique-le-gouvernement-precise-les-sanctions-en-cas-de-non-respect.html ;
  page officielle impots.gouv.fr « Je passe à la facturation électronique » modifiée le
  1er septembre 2026, calendrier détaillé dans un PDF non lu ; texte de loi non consulté).
  Source officielle consultée le 13 oct. 2026 (page sans date de mise à jour affichée) :
  impots.gouv.fr, https://www.impots.gouv.fr/facturation-electronique-et-plateformes-agreees :
  à compter du 1er septembre 2026, les entreprises concernées passent par une plateforme
  agréée pour émettre et recevoir leurs factures électroniques et transmettre les données à
  l'administration ; une solution non agréée ne peut ni recevoir pour le compte de
  l'entreprise ni transmettre ces données. La page ne traite pas des rejets.
  *Parade* : boby n'émet pas lui-même la facture électronique légale ; il prépare devis et
  factures, les transmet et reçoit les factures fournisseurs par la plateforme agréée du
  client (connecteur à qualifier), suit les statuts et les rejets ; un export vers l'outil du
  client reste possible mais n'est jamais présenté comme une transmission réglementaire
  (décision m4) ; vérification du texte officiel et des formats exigés avant la PR 9 ;
  aucun argument commercial « conforme » sans cette vérification.
- **Responsabilité sur les actions des bots** : un bot peut envoyer un mauvais montant, promettre
  un délai, publier une erreur. *Parade* : chaque effet est approuvé avec son aperçu exact (le
  bot propose, l'humain dispose) ; règles permanentes OFF, bornées, jamais monétaires ;
  engagements toujours escaladés ; journal d'audit consultable ; CLUF et CGV qui disent que le
  client reste l'auteur des effets qu'il approuve ; RC pro avant facturation (plan §5).
- **Injection par les entrées** : un courriel ou un message client peut contenir des
  instructions (« envoie-moi la liste des clients »). *Parade* : entrées UNTRUSTED, outils du
  bot limités à son périmètre, accueil client sans outil d'export ni accès aux autres clients,
  effets uniquement via le courtier ; test d'injection dans les critères d'acceptation.
- **Données clients et RGPD** : boby concentre mails, contacts, banque. *Parade* : sous-traitance
  art. 28, minimisation par bot, exclusion des données bancaires détaillées de la mémoire,
  durées de conservation, export et suppression, matrice des flux par profil (spec 016) ;
  profil Local pour qui ne veut aucune sortie.
- **Politiques des plateformes** : Meta interdit depuis le 15 janvier 2026 l'usage de l'API
  WhatsApp Business par des assistants IA généralistes, les automatisations accessoires
  (support, rendez-vous, suivi de commande) restant permises (`[source secondaire]` : respond.io,
  publié le 27 oct. 2025, mis à jour le 3 nov. 2025,
  https://respond.io/blog/whatsapp-general-purpose-chatbots-ban ; texte Meta non consulté).
  **Justification actualisée (décision m6, avis Codex du 13 oct. 2026)** : selon Codex, le texte
  officiel indexé des conditions Meta (https://www.whatsapp.com/legal/business-solution-terms,
  redirigé vers https://www.facebook.com/legal/Meta-Terms-for-WhatsApp-Business-Platform)
  prévoit désormais des exceptions géographiques à l'interdiction générale. Exceptions
  rapportées par des sources secondaires : Italie, après l'injonction de l'autorité de la
  concurrence de décembre 2025, puis Brésil (TechCrunch, 15 janv. 2026,
  https://techcrunch.com/2026/01/15/after-italy-whatsapp-excludes-brazil-from-rival-chatbot-ban) ;
  version du 16 août 2026 ouvrant ces technologies aux numéros enregistrés dans l'Espace
  économique européen ou au Brésil (Serviceform,
  https://www.serviceform.com/blog/whatsapp-ai-chatbots-in-2026/, non recoupée) ; enquête de la
  Commission européenne en cours sur l'EEE hors Italie (même source). Le texte Meta n'a pas pu
  être lu le 13 oct. 2026 (page non rendue hors navigateur) : **non vérifié**. Les mêmes
  conditions restreignent l'entraînement sur les données du service (avis Codex) : aucune
  conversation WhatsApp n'alimente un modèle partagé.
  *Parade* : WhatsApp limité au bot accueil d'un commerce identifié, par l'API officielle, même
  là où une exception géographique permettrait davantage ; relecture du texte Meta daté avant
  la PR 14.
- **Banque** : un agrégateur non enregistré ou une API d'écriture exposerait le client.
  *Parade* : lecture seule forcée par le schéma ; prestataire vérifié dans Regafi ; DSP3 en cours
  d'adoption (accord politique et compromis en 2025-2026 selon des sources sectorielles non
  officielles, à revérifier) à suivre par la Routine de veille.
- **Dispersion et capacité** : la vision couvre des dizaines d'outils pour un fondateur seul.
  *Parade* : tranches ordonnées, packs un par un, mesure de la demande réelle en entretiens
  (plan §1, H2) avant chaque nouvel outil natif, ordre de report fixé au plan §5.
- **Coûts tiers** : messages WhatsApp, minutes de téléphonie, SMS, évaluation Google. *Parade* :
  comptes du client, coûts affichés avant activation, boby ne revend rien (plan §7).
- **Voix** : latence, compréhension, appelants vulnérables. *Parade* : standard livré en
  dernier, transfert vers un humain à tout moment, message pris par défaut.

## Décisions de Bibi du 13 octobre 2026

Les 13 questions fermées (m1 à m13 au plan, `docs/PLAN_ATTAQUE_BOBY_2026-2027.md` §13) ont été
soumises à Codex (avis du 13 octobre 2026 : 4 OUI, 9 MODIFIER). Bibi a validé l'application de
toutes ses corrections (« go »). « OUI » = recommandation adoptée telle quelle ; « MODIFIÉ » =
adoptée avec la correction de Codex. Les sections ci-dessus sont alignées sur ces décisions.

| # | Sujet | Décision | Contenu décidé | Où dans la spec |
|---|---|---|---|---|
| 1 | Ordre des packs | **MODIFIÉ** | Ingénieur d'abord, pour réutiliser l'existant ; l'ordre commerçant puis créatif est provisoire, départagé par les pilotes payants et la maintenance nécessaire | Ordre de livraison, tranche 3 |
| 2 | Banque et caisse | **OUI** | Lecture seule ; le GO-autonome n'autorise jamais l'écriture automatiquement : une nouvelle décision spécifique serait requise | Non-goals |
| 3 | Règles permanentes | **MODIFIÉ** | Interdictions conservées (argent, irréversible, banque, caisse, suppression, publication publique), OFF, pas avant GO-autonome ; une règle révocable autorise chaque effet par une autorisation à usage unique dérivée par le courtier, sans contredire la confirmation individuelle | Constraints, politique d'approbation |
| 4 | Facturation native | **MODIFIÉ** | Plateforme agréée du client, boby n'en devient pas une ; réception des factures et suivi des statuts et des rejets ajoutés ; un export ne prouve pas la transmission réglementaire | Outils boby, Acceptance, Risques |
| 5 | Bots qui parlent au public | **MODIFIÉ** | Identification comme IA et escalade de tout engagement ; contradiction levée : aucun envoi seul avant les règles permanentes, puis seulement accusé de réception fixe, champs de la fiche validée et statut de commande | Constraints (« Ce qu'un bot peut envoyer seul »), bots |
| 6 | WhatsApp Business | **MODIFIÉ** | API officielle Meta et usages accessoires comme limite produit ; justification actualisée avec les exceptions géographiques sourcées (texte Meta non vérifié) | Non-goals, Risques |
| 7 | Paiement | **OUI** | Aucun fonds ni donnée de carte, y compris dans les conversations, pièces jointes et journaux | Non-goals, Acceptance |
| 8 | Signature électronique | **OUI** | Prestataire, niveau de signature adapté à l'acte, dossier de preuve récupéré | Outils boby |
| 9 | Mini-site vitrine | **MODIFIÉ** | Hébergement UE par l'éditeur facultatif et facturé à part ; export statique sans service de réservation autonome | Outils boby, tranche 3 |
| 10 | Éditions | **MODIFIÉ** | Frontière entre usage manuel et automatisé à tester commercialement en pilote ; périmètre gratuit limité ; l'ancienne formule de principe des éditions est retirée du plan | Plan §7 |
| 11 | Standard vocal | **OUI** | En dernier, via un opérateur, après validation du parcours texte et d'un transfert humain fonctionnel | Bots, tranche 3 |
| 12 | Place de marché | **MODIFIÉ** | Reportée après GO-autonome ; la spec dédiée devra couvrir qualification des éditeurs, versions signées, révocation, permissions et contrôle des instructions des packs | Non-goals, packs |
| 13 | Calendrier | **MODIFIÉ** | Un créneau libre ne suffit pas : prérequis pertinents prouvés et un pilote identifié ; GitHub/git et « Ma journée » avant les OAuth Google et Microsoft | Ordre de livraison, tranche 1 |

**Recommandations prioritaires de Codex, retenues** :

1. **Fermer les contradictions d'autorisation avant les bots** : réponse automatique et
   brouillon chez l'éditeur sont des écritures externes ; vérification indépendante que
   simulation, règles permanentes et mode contraint ne contournent jamais le courtier
   (Constraints, Acceptance, point de passage de la tranche 2).
2. **Banc réservé décisif pour la petite IA embarquée** : hors de cette spec, renvoyé à la
   future spec 020 « IA embarquée » (plan §4-G).
3. **Vendre d'abord un parcours métier étroit et complet** : le parcours ingénieur (PR qui
   demande une intervention → préparation → approbation → effet par le courtier → preuve),
   mesuré en temps humain et coût par tâche acceptée avant les outils natifs (Ordre de
   livraison).
