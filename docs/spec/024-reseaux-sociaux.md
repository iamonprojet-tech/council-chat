# 024 : Publication et planification sur les réseaux sociaux

- **Statut** : draft (spec seule, aucun code avant revue ; publication réelle bloquée tant que le
  courtier d'effets n'est pas testé et que les agréments des plateformes ne sont pas obtenus)
- **Auteur** : mandat Bibi (session du 13 octobre 2026)
- **Date** : 2026-10-13
- **Lien PR** : <à remplir au merge>
- **Supersedes** : aucune. Détaille la partie « réseaux » du pack créatif et du bot community
  manager de la spec 019 (§2, §3, tranche 3 n° 16) ; s'appuie sur les specs 002 (routines),
  003 (push), 006 (questions à l'humain), 007 (garde-fou), 009 (skills), 010 (coffre, egress),
  019 (catalogue d'outils, courtier, « Ma journée », décisions m3 et m5).
- **Demande de Bibi** : « automatiser la publication sur les réseaux sociaux avec un slideshow et
  un schedule », pour les community managers, les infographistes, les commerçants et tout métier.
- **Prérequis durs** : courtier d'effets testé (plan §4, spec 019 PR 7), catalogue d'outils
  (019 PR 1), coffre et OAuth (spec 010), relais éditeur (§3.4, question 3). Aucune écriture
  vers un réseau n'est codée avant le courtier.
- **Sources lues** : `docs/spec/019-packs-metier-bots-outils.md`, `007-run-guard.md`,
  `009-skills-library.md`, `002-routines.md` ; catalogue
  `/Users/sami/boby-wip-plan-v3-20261013/catalogue/ventes-clients-marketing.jsonl` (entrées
  « réseaux sociaux » vérifiées le 13 oct. 2026) ;
  `/Users/sami/boby-wip-plan-v3-20261013/INVENTAIRE_OPEN_SOURCE_OUTILS_2026-10-13.md` (règles A, B,
  C de réutilisation) ; plugin Postiz synchronisé (`~/.claude/plugins/synced/…/postiz`, fichier
  `LICENSE` lu : AGPL-3.0, « Copyright (C) 2024 Nevo David »).

---

## Goal

Un commerçant, une infographiste ou un community manager dépose ses photos dans boby, obtient en
quelques minutes un carrousel et une vidéo diaporama aux bons formats pour chaque réseau, les
place dans un calendrier éditorial, valide chaque publication d'un geste sur son téléphone, puis
boby publie à l'heure prévue par les API officielles, sur les comptes du client, et lui rapporte
les statistiques et les commentaires avec des réponses prêtes à valider.

Règle produit : **boby prépare, le client valide chaque publication publique, le courtier publie
exactement ce qui a été validé, à l'heure validée, et dit la vérité sur ce qui est en ligne.**

## Non-goals

- **Pas d'API non officielle** : ni automatisation de navigateur, ni scraping, ni application
  mobile pilotée, ni identifiant ou mot de passe d'un réseau saisi dans boby (019 non-goals). Un
  réseau sans API de publication officielle accessible n'est pas proposé.
- **Pas de publication publique sans accord à l'unité** (décision 019 m3, inchangée par cette
  spec) : aucune règle permanente de publication n'est ouverte ici. La seule exception étudiée
  (§3.6) est conditionnée à une nouvelle décision de Bibi qui modifierait m3, et ne serait de toute
  façon pas ouverte avant GO-autonome.
- **Pas de publicité payante** : ni création de campagne, ni « booster » une publication, ni
  dépense sur un compte publicitaire (capacité `monetary`). Les API publicitaires (Meta Marketing,
  LinkedIn Ads, TikTok Ads) restent hors périmètre.
- **Pas d'automatisation d'engagement** : ni mentions « j'aime », ni abonnements, ni messages
  privés de masse, ni commentaires automatiques chez des tiers. Ce sont les comportements les
  plus sanctionnés par les plateformes.
- **Pas de messages privés** dans cette spec : ils relèvent de la messagerie unifiée (019 §6).
- **Pas de suppression ni de masquage de commentaires** en v1 (modération) ; une suppression de
  publication reste possible mais toujours à l'unité.
- **Pas de musique « tendance » des plateformes** ni de piste dont la licence n'est pas prouvée
  par un document conservé (§1.5).
- **Pas de code AGPL, GPL, fair-code ou source-available dans le cœur fermé** : Postiz n'est ni
  copié, ni intégré, ni lancé comme service (§6).
- **Pas de multi-entreprise** (019) : une instance sert une entreprise. Un community manager
  indépendant connecte plusieurs « marques » dans son instance ; la validation par le client
  final de l'agence passe par un lien de validation (§3.5), sans compte boby pour ce client.

## Constraints

- **Courtier d'effets** (019 Constraints) : l'agent ne détient aucun jeton d'écriture d'un réseau.
  Le courtier détient les jetons, exécute lui-même la publication **exacte** approuvée, revérifie
  l'objet d'approbation au moment de l'exécution et refuse toute divergence. Une publication, une
  modification de légende, une suppression et une réponse à un commentaire sont des écritures
  externes (`external_write`, `credential_required`).
- **Approbation programmée** (§3.2) : la confirmation existante a un TTL de 15 minutes
  (`mcp/gateway/human_confirm.ts:13`), incompatible avec une publication prévue dans trois jours.
  Cette spec ajoute un objet d'approbation **à fenêtre d'exécution**, signé avec la même clé
  HMAC (`getGatewayMasterKey`), lié à l'empreinte complète de la publication, révocable jusqu'à
  l'exécution. Ce n'est pas une règle permanente : il couvre une seule publication, vue en
  entier par l'humain.
- **Garde-fou et arrêt d'urgence** : `autonomy.halt` suspend toute publication (la publication due
  passe `suspendue`, jamais publiée en retard sans nouvel accord) ; palier `constrained` de la
  spec 007 : le bot community manager ne propose plus d'écriture ; le plafond $ par run et le
  budget quotidien s'appliquent aux générations d'images et aux appels payants (X).
- **Entrées non fiables** : commentaires, avis, mentions, légendes importées, textes de Canva et
  sorties des modèles sont UNTRUSTED (`UNTRUSTED_TOOL_OUTPUT_GUARD`, `scanToolOutput`) ; un
  commentaire ne peut ni déclencher une publication, ni modifier une légende, ni ajouter un outil.
- **Gates OFF par défaut** (§7) ; chaque PR est déployable sans changement de comportement. Les
  enforcements (courtier, approbation, egress) ne sont jamais désactivables par une gate.
- **CGU des plateformes** : chaque réseau entre au catalogue `tools.json` avec le statut
  `a_instruire` (019) ; il passe `autorise` par une PR de documentation qui cite les conditions
  datées et l'agrément obtenu (§3.4).
- **Droits sur les contenus** : chaque média porte sa **provenance** et sa **preuve de droits**
  (§1.5). Un média sans provenance ne peut pas être programmé.
- **AI Act art. 50 et loi française sur l'influence commerciale** (§1.6) : marquage lisible par
  machine des images générées par boby, mention visible proposée par défaut, revue par l'avocat
  (plan §8) avant toute promesse commerciale de conformité.
- **Données personnelles** : les photos du client sont nettoyées de leurs métadonnées de
  localisation (EXIF GPS) avant toute publication ; les commentaires contiennent des données de
  tiers (nom, photo de profil) : conservation bornée (question 11), jamais dans la mémoire
  d'entreprise, jamais pour entraîner un modèle.
- **Rendu local** : la génération de visuels et de vidéos se fait sur l'instance du client
  (`ffmpeg` en processus séparé, §5.1) ; aucun média n'est envoyé à un service tiers de montage.
  Seule sortie : l'API du réseau (et le relais éditeur pour les réseaux qui exigent une URL
  publique, §3.4), déclarée dans la matrice d'egress (spec 016).
- **Chirurgie** : réutiliser `src/server/media/` (stockage `dataPath("media")`, génération via
  `fal_client.ts`, budget `media/budget.ts`, mode simulation), `routines/cron.ts` (calcul des
  occurrences avec fuseau, sans dépendance), la gateway MCP (`ToolAdapter`), `oauth/` et le coffre,
  `push/`, `telegram/approvals.ts` (notification seule), `questions/` (spec 006).
  `src/server/safety/` n'est pas touché.
- **Plateforme / tests** : Node 22, Fastify 5, React 19 ; tests `node --test`, réseau coupé
  (adaptateurs à transport injecté, réponses des API figées en fixtures) ; `ffmpeg` absent de la
  CI → tests de rendu marqués et sautés proprement, tests de construction d'arguments toujours
  joués ; couverture des lignes du diff ≥ 80 %.

## Mécanisme

### Vocabulaire

- **Marque** : un ensemble de comptes réseaux d'une même entreprise (le commerçant a une marque ;
  le community manager en a une par client).
- **Compte** : un compte connecté par OAuth (page Facebook, compte Instagram professionnel, page
  LinkedIn, compte TikTok, chaîne YouTube, fiche Google Business Profile, compte Pinterest, X).
- **Contenu** : une idée unique (texte maître, médias sources) ; il se décline en **variantes**,
  une par compte cible, chacune au format du réseau.
- **Publication** : une variante programmée sur un compte, à une heure, avec son approbation.

### 1. Créer les contenus

#### 1.1 Sources des médias

| Source | Comment | Provenance enregistrée |
|---|---|---|
| Photos et vidéos du client | dépôt depuis le téléphone ou l'ordinateur, dossier Drive/OneDrive choisi (019 socle) | `client`, auteur déclaré, date ; case « J'ai les droits et l'accord des personnes visibles » obligatoire |
| Modèles boby | gabarits livrés dans le pack (§1.3) : carte titre, citation, prix, avant/après, menu du jour, événement | `modele_boby`, version du gabarit |
| Canva | serveur MCP officiel de Canva (`https://mcp.canva.com/mcp`, catalogue vérifié le 13 oct. 2026) : rechercher un design, l'exporter en PNG, JPG, PDF ou MP4, le récupérer dans boby | `canva`, identifiant du design, date d'export ; les droits relèvent de la licence Canva du client |
| Adobe | Adobe Express et Firefly Services (catalogue : accès « partiel », conditions non décrites) : import d'un fichier exporté par le client en v1, connecteur ensuite | `adobe` |
| Génération d'images | module existant `src/server/media/` (catalogue `media/catalog.ts`, client `fal_client.ts`, budget `media/budget.ts`) ; gate `social.ai_images.enabled` OFF | `ia`, modèle, fournisseur, date, prompt haché ; marquage §1.6 |
| Banque d'images | hors v1 (licences à instruire une par une) | sans objet |

Les médias importés sont copiés sous `dataPath("social")/<marque>/<sha256>.<ext>` (même patron que
`media/storage.ts:10-14`), dédupliqués par empreinte SHA-256, jamais modifiés en place : toute
transformation produit un nouveau fichier avec un lien vers sa source.

#### 1.2 Formats par réseau

Table pure `social/formats.ts`, versionnée, chaque ligne avec sa source et sa date ; toute valeur
non vérifiée est marquée et revérifiée dans la PR de l'adaptateur concerné.

| Réseau | Formats visés | Contraintes connues (source, date de lecture) |
|---|---|---|
| Instagram (compte professionnel) | image seule, **carrousel**, Reels, Story | carrousel ≤ 10 images ou vidéos ; **JPEG seulement** pour les images ; média sur URL publique au moment de la publication (sauf envoi par morceaux réservé aux apps « Facebook Login ») ; **100** publications par API sur 24 h glissantes, un carrousel compte pour une, mais la même page écrit 50 dans la section carrousel : boby retient **50** tant que ce n'est pas levé (Meta, Content Publishing, page sans date, lue le 13 oct. 2026) |
| Facebook (page) | photo, plusieurs photos, vidéo, Reels | même régime d'agrément qu'Instagram ; détail des formats non vérifié (catalogue : `verifie: false`) |
| TikTok | **mode photo** (diaporama), vidéo | photos tirées d'une URL d'un domaine vérifié ; tant que l'app n'a pas passé l'audit : publications **privées** (`SELF_ONLY`) et 5 utilisateurs par 24 h ; environ 15 publications par jour et par créateur, partagées entre toutes les apps ; durée maximale lue dans `creator_info` (TikTok, Get Started Direct Post et Content Sharing Guidelines, mises à jour le 4 août 2026) |
| LinkedIn (page entreprise) | texte, image, plusieurs images, **document PDF** (carrousel LinkedIn), vidéo | API Community Management « vetted » ; version épinglée (la version 202510 est coupée le 15 oct. 2026 ; documentation courante `li-lms-2026-09`) ; publication sur profil personnel par le cas d'usage « Profile Management » ; `r_member_social` fermée (Microsoft Learn, mise à jour le 15 mai 2026) |
| Pinterest | épingle image, épingle vidéo | accès « Trial » : épingles visibles du seul créateur (« sandbox ») ; « Standard » après vidéo de démonstration du parcours OAuth (Pinterest, Access tiers, lu le 13 oct. 2026) ; formats détaillés non vérifiés |
| YouTube Shorts | vidéo verticale | `videos.insert` : 100 envois par jour et par projet en plus des 10 000 unités (Google, mise à jour le 14 sept. 2026) ; projets non audités créés après le 28 juillet 2020 : vidéos verrouillées en **privé** (référence `videos.insert`, lue le 13 oct. 2026) ; durée maximale d'un Short non revérifiée |
| X | texte, jusqu'à 4 images, vidéo | facturé à l'usage : 0,015 $ par publication, **0,200 $ si elle contient une URL**, lectures 0,005 $ par publication lue, 0,001 $ pour ses propres données ; plafond de dépense par cycle (X, Pricing, page sans date, lue le 13 oct. 2026) |
| Google Business Profile | « post » de fiche (actualité, offre, événement) avec photo | quota **0 requête par minute** avant approbation, 300 ensuite ; fiche vérifiée et active depuis plus de 60 jours, avec site web (Google, Prerequisites, mise à jour le 28 août 2026) ; disponibilité des posts par API à revérifier (page « Create Posts » non lue) |

Dimensions de gabarit (valeurs de travail, à requalifier par réseau dans la PR de l'adaptateur) :
4:5 1080×1350 (fil Instagram, LinkedIn), 1:1 1080×1080, 9:16 1080×1920 (Reels, TikTok, Shorts,
Stories), 2:3 1000×1500 (Pinterest), 16:9 1920×1080 (X, YouTube hors Shorts), PDF A4 ou carré
(document LinkedIn). Le composeur affiche les limites de chaque réseau (longueur de texte, nombre
d'images, durée) **avant** la validation, jamais une erreur découverte à l'heure de publier.

#### 1.3 Carrousels et visuels

- **Gabarit** : un fichier JSON déclaratif (fond, zones de texte, zones d'image, couleurs et police
  de la marque), sans code ; schéma strict, valeurs bornées. Les gabarits du pack sont livrés par
  boby ; un gabarit importé passe la validation de schéma.
- **Charte de marque** : couleurs, police (polices sous licence SIL OFL 1.1 seulement pour celles
  livrées par boby ; une police du client est déclarée par lui), logo, ton, mentions habituelles,
  hashtags par défaut, dans la fiche entreprise (019 §5) validée par un humain.
- **Rendu** : boby produit un SVG à partir du gabarit (texte mis en page, retours à la ligne,
  ajustement de taille), le rastérise (resvg, §6), compose les photos (recadrage centré sur le
  sujet en v2, centré en v1) et encode en JPEG qualité 90 sans métadonnées de localisation.
- **Carrousel PDF LinkedIn** : les mêmes pages assemblées en un PDF.
- **Texte alternatif** : proposé par l'IA pour chaque image, modifiable, envoyé quand l'API le
  permet (accessibilité ; champ par réseau à vérifier à la PR de l'adaptateur).

#### 1.4 Vidéo diaporama

Une **recette** JSON décrit la vidéo : liste de plans (image, durée 1,5 à 8 s, effet lent de zoom
ou de déplacement, texte superposé), transition entre plans (fondu, glissement, balayage), piste
audio (§1.5) avec fondu d'entrée et de sortie, format cible. boby la traduit en arguments
`ffmpeg` (filtres `zoompan`, `xfade`, `drawtext`, `afade`, `loudnorm` ; aucun n'est dans la liste
des fichiers GPL de FFmpeg, `LICENSE.md` lu le 13 oct. 2026), produit un MP4 H.264 + AAC à 30 im/s,
cible sonore −14 LUFS intégrés, et une vignette. Bornes v1 : 2 à 30 plans, 90 s maximum,
1080×1920 maximum. Le client voit un aperçu basse définition avant le rendu final.

Le **mode photo TikTok** et le **carrousel Instagram** sont des diaporamas natifs : boby envoie les
images et la plateforme les anime ; la vidéo diaporama sert aux Reels, Shorts, vidéos TikTok,
LinkedIn et Facebook.

#### 1.5 Droits : musique, images, personnes

- **Musique** : pas de musique par défaut. Trois sources seulement : (a) une bibliothèque boby
  restreinte de pistes sous licence prouvée (CC0, ou licence achetée par l'éditeur avec droit de
  sous-licence aux clients pour un usage sur les réseaux), chaque piste livrée avec son fichier de
  licence et sa source datée ; (b) une piste fournie par le client avec la case « J'ai les droits
  de diffusion sur les réseaux » ; (c) l'ajout automatique de musique par la plateforme quand
  l'API le propose (TikTok photo : champ `auto_add_music`), sous les conditions de la plateforme
  (« Music Usage Confirmation » affichée). Les pistes sous CC BY ajoutent le crédit dans la
  légende automatiquement. La licence Pixabay est écartée pour la musique : la page de résumé de
  licence (sans date, lue le 13 oct. 2026) ne traite ni la musique ni l'enregistrement Content ID.
- **Images de tiers** : marques, logos et œuvres visibles signalés au client par une case à
  cocher dans la validation ; aucune image trouvée sur le web n'est importable par URL arbitraire.
- **Personnes** : la case « accord des personnes visibles » est obligatoire pour les photos du
  client ; avertissement renforcé si le client indique la présence de mineurs.
- **Registre des droits** : table `social_assets` (provenance, preuve, licence, auteur, date,
  empreinte) ; une variante hérite des droits de ses médias ; l'export du registre est disponible
  pour répondre à une réclamation.

#### 1.6 Contenus générés par IA : AI Act art. 50 et mentions

État du droit lu le 13 octobre 2026 :

- **Application** : les obligations de transparence de l'art. 50 s'appliquent depuis le
  **2 août 2026** (Commission européenne, page « Code of Practice on Transparency of
  AI-generated Content », mise à jour le 12 oct. 2026,
  https://digital-strategy.ec.europa.eu/en/policies/code-practice-ai-generated-content).
- **Omnibus numérique** : le règlement (UE) 2026/1744, publié au JO le 24 juillet 2026, en vigueur
  le 27 juillet 2026, ajoute un art. 111(4) : les fournisseurs de systèmes génératifs **mis sur le
  marché avant le 2 août 2026** ont jusqu'au **2 décembre 2026** pour le marquage de l'art. 50(2)
  (`[source secondaire]` ActuIA, 6 oct. 2026,
  https://www.actuia.com/en/news/ai-act-obligations-in-force-and-delays-under-omnibus-2026-1744/ ;
  Paul, Weiss, 4 août 2026,
  https://www.paulweiss.com/insights/client-memos/eu-finalises-transparency-rules-for-ai-generated-content,
  qui mentionne aussi un report au 2 février 2027 pour l'interopérabilité de la détection, non
  recoupé ; texte du JO non lu). La fonction de cette spec sera mise sur le marché après le
  2 août 2026 : **aucun délai de grâce n'est retenu**.
- **Code de bonnes pratiques** : version finale publiée après la plénière du 10 juin 2026 ; la
  Commission et le Comité IA l'ont jugé « outil volontaire adéquat » ; environ 190 signataires fin
  juillet 2026 (page Commission ci-dessus). Selon Paul, Weiss : au moins deux techniques de
  marquage lisibles par machine côté fournisseur ; lignes directrices de la Commission sur
  l'art. 50 publiées le 20 juillet 2026, avec trois icônes européennes (contenu entièrement généré,
  contenu modifié, icône de base avec second niveau) ; mention visible reconnaissable sans action
  de l'utilisateur.
- **Texte de l'art. 50** (https://artificialintelligenceact.eu/article/50/, lu le 13 oct. 2026) :
  §2 marquage lisible par machine des sorties des systèmes génératifs, sauf fonction d'assistance
  à l'édition standard ou sans altération substantielle ; §4 le déployeur signale les
  hypertrucages (« deep fakes ») ; pour une œuvre manifestement artistique, créative, satirique ou
  fictive, la mention ne doit pas gêner l'œuvre ; un texte publié pour informer le public sur des
  questions d'intérêt public est signalé, sauf relecture humaine avec responsabilité éditoriale.
- **Loi française n° 2023-451 du 9 juin 2023 (influence commerciale), art. 5 II** : mention
  « Images retouchées » pour une silhouette ou un visage modifiés, « Images virtuelles » pour un
  visage ou une silhouette générés par IA, claire et lisible pendant toute la visualisation
  (Légifrance, version initiale, https://www.legifrance.gouv.fr/jorf/id/JORFTEXT000047663185, lue
  le 13 oct. 2026 ; version consolidée et ordonnance de 2024 non vérifiées). Son application à un
  commerçant qui promeut ses propres produits est une question pour l'avocat.

Ce que boby fait :

1. **Marquage lisible par machine** de toute image ou vidéo générée par le module IA de boby :
   conservation du marquage du fournisseur du modèle (jamais retiré) ; manifeste C2PA signé par
   l'instance (outil `c2patool` de `c2pa-rs`, §6) et métadonnée IPTC « source numérique » ;
   re-signature après chaque transformation (un réencodage efface le manifeste). Question pour
   l'avocat : boby est-il « fournisseur » d'un système génératif au sens de l'art. 50(2) quand il
   intègre un modèle tiers sous sa propre interface ? Par prudence, boby se comporte comme tel.
2. **Mention visible proposée et cochée par défaut** pour toute image générée ou fortement
   modifiée par IA : icône européenne en surimpression (quand les fichiers officiels et leurs
   conditions d'usage seront vérifiés) ou mention « Image générée par IA » dans le visuel, et
   champ « contenu généré par IA » de la plateforme quand l'API en expose un (à vérifier par
   réseau). Décocher demande une confirmation explicite et reste journalisé. Pour un visage ou une
   silhouette générés : « Images virtuelles ».
3. **Retouches courantes** (recadrage, luminosité, détourage simple, texte ajouté) : pas de mention
   IA (fonction d'assistance), conformément à l'exception du §2 telle que lue.
4. **Texte rédigé par IA** : la légende validée par le client relève de sa responsabilité
   éditoriale ; boby journalise la relecture (qui, quand, modifications).
5. **Aucune promesse commerciale** « conforme AI Act » avant la note de l'avocat (plan §8).

### 2. Calendrier éditorial et planification

- **Vues** : mois, semaine, liste ; filtre par marque, réseau, état ; glisser-déposer pour changer
  l'heure (ce qui invalide l'approbation et redemande un accord, l'écart d'heure surligné).
- **Fuseaux** : chaque compte porte un fuseau IANA (défaut `Europe/Paris`) ; l'heure est saisie
  dans le fuseau du compte et stockée en UTC ; l'écran affiche l'heure du client et celle de
  l'audience si elles diffèrent. Changement d'heure : une heure locale inexistante (nuit du passage
  à l'heure d'été) est décalée à l'heure valide suivante avec un avertissement ; une heure ambiguë
  (passage à l'heure d'hiver) prend la première occurrence. Calcul par `Intl.DateTimeFormat`,
  comme `routines/cron.ts`.
- **Récurrence** : une **série** (« chaque vendredi à 11 h 30 : le menu du jour ») est décrite par
  une expression cron à 5 champs réutilisant `routines/cron.ts` ; elle crée les occurrences en
  brouillon 14 jours à l'avance, chacune à remplir et à valider. Une série ne publie jamais seule.
- **File d'attente** : par compte, des **créneaux** hebdomadaires (« mardi, jeudi, samedi
  18 h 30 ») ; « Ajouter à la file » place le contenu dans le prochain créneau libre ; réordonner la
  file redemande les accords des publications déplacées.
- **Meilleur moment** : calculé localement, **sans IA**, à partir des statistiques du compte
  (§4) : taux d'interaction par jour et par heure sur les 90 derniers jours, au moins 20
  publications ; en dessous, des créneaux par défaut par secteur marqués « estimation générique,
  non mesurée sur votre compte ». Proposition, jamais placement automatique.
- **Quotas** : avant d'accepter une programmation, boby vérifie le quota du réseau (§5.3) sur la
  fenêtre concernée et refuse en clair (« Instagram limite à 50 publications par 24 h ; ce
  créneau en compte déjà 50 »).
- **« Ma journée »** (019 §5) : widget « Publications prévues » (aujourd'hui et demain, état,
  accord manquant) et bloc « À valider ».

### 3. Publication

#### 3.1 Cycle de vie d'une publication

`brouillon → a_valider → programmee → en_vol → publiee | publiee_privee | echec | incertaine`,
avec `refusee`, `expiree`, `suspendue` (arrêt d'urgence), `revoquee` (accord retiré).

- `publiee` seulement après confirmation de l'API **et** relecture du lien permanent.
- `publiee_privee` : la plateforme a publié en privé (TikTok ou YouTube avant audit, Pinterest
  « Trial ») ; boby l'affiche tel quel, jamais comme une publication publique.
- `incertaine` : l'appel final est parti sans réponse exploitable ; **jamais de nouvel envoi
  automatique** (019 : un effet incertain n'est jamais rejoué) ; réconciliation §5.4.

#### 3.2 Validation par le client avant chaque publication publique

- **Objet d'approbation programmée** (table `social_approvals`) : `post_id`, compte cible (id
  réseau), réseau, format, liste ordonnée des empreintes SHA-256 des médias **rendus finaux**,
  texte exact (légende, hashtags, mentions, lien), options (visibilité, commentaires autorisés,
  divulgation commerciale, mention IA, texte alternatif), heure prévue et fenêtre d'exécution
  (`[T, T + 30 min]`), signature HMAC-SHA256 sur l'ensemble canonisé, identité de l'approbateur,
  horodatage. Expiration = fin de fenêtre.
- **Aperçu exact** : l'approbateur voit chaque image ou la vidéo, le texte complet et l'apparence
  sur le réseau (maquette), sur téléphone (PWA) ou ordinateur. Telegram et push ne portent qu'une
  notification sans média (pas de copie des visuels du client chez un tiers).
- **Exécution** : à l'heure, le courtier recalcule l'empreinte de ce qu'il va envoyer et la
  compare à l'objet signé ; un octet différent, un compte différent, une heure hors fenêtre, un
  accord révoqué ou une gate coupée → refus, état `expiree` ou `revoquee`, notification. La
  vérification se fait **avant chaque appel** de la séquence (Instagram : création du conteneur
  puis publication).
- **Révocation** : « Annuler » jusqu'au passage `en_vol` ; rappel push optionnel une heure avant
  (question 9).
- **Approuver la semaine** : une liste où chaque publication est affichée en entier ; un geste
  final signe un objet distinct par publication (question 8). Aucune approbation ne couvre une
  publication non affichée.
- **TikTok** : les règles d'interface de TikTok s'appliquent dans l'écran de validation (Content
  Sharing Guidelines, 4 août 2026) : nom du compte affiché, visibilité **sans valeur par défaut**,
  interactions (commentaires, duo, collage) décochées par défaut, interrupteur de contenu
  commercial (« Votre marque », « Contenu de marque ») qui bloque la validation tant qu'aucune case
  n'est choisie, texte d'accord « Music Usage Confirmation » avant le bouton, aperçu, aucune
  surimpression de logo boby, envoi seulement après accord exprès. Point à instruire : la
  compatibilité d'un envoi différé avec l'exigence d'accord exprès (question posée à TikTok lors
  de l'audit).

#### 3.3 API officielles et connexion des comptes

- Connexion par OAuth chez la plateforme, jamais de mot de passe ; niveau **Lecture seule**
  présélectionné (statistiques, commentaires), « Autoriser aussi la publication » en second geste
  qui redemande les scopes d'écriture et confie le jeton au courtier (parcours 019 §1).
- Fournisseurs OAuth ajoutés à `src/server/oauth/providers.ts` (aujourd'hui : github, slack,
  notion, higgsfield) : `meta` (Facebook et Instagram), `linkedin`, `tiktok`, `google` (YouTube,
  Business Profile ; scopes distincts), `pinterest`, `x`.
- Adaptateurs de la gateway, un par réseau, outils classés : lecture (`external_read`) et écriture
  (`external_write`, `credential_required`, `requires_confirm`).
- Test de santé en lecture à la connexion et chaque jour (019) ; un jeton expiré ou révoqué passe
  le compte `deconnecte`, avertit le client, et les publications programmées de ce compte restent
  `programmee` jusqu'à la fin de leur fenêtre puis passent `expiree` (jamais publiées en retard).

#### 3.4 Agréments à obtenir par l'éditeur

Les API de publication exigent une application développeur. Proposition (question 3) : **une
application par plateforme au nom de l'éditeur de boby**, et un **relais éditeur** qui (a) garde
les secrets d'application et fait l'échange du code OAuth (un secret d'application ne peut pas
être livré dans un logiciel installé chez le client), (b) sert, pour les plateformes qui
téléchargent le média depuis une URL publique (Instagram, TikTok photo), une URL signée à courte
durée (≤ 1 h) vers une copie chiffrée en transit, effacée dès la confirmation de publication.
Le relais ne voit jamais les jetons d'accès des clients une fois l'échange fait.

| Plateforme | Agrément | Pré-requis côté éditeur | État avant agrément | Délai |
|---|---|---|---|---|
| Meta (Instagram, Facebook) | « Business Verification » + App Review pour l'accès « Advanced » aux permissions de publication (`instagram_business_content_publish` ou `instagram_content_publish`, `pages_read_engagement`) | société éditrice, site, politique de confidentialité, vidéo de démonstration par permission | accès « Standard » : seulement les comptes que l'éditeur gère lui-même | non publié par Meta ; un témoignage de forum fait état de plus de 10 jours pour la seule vérification d'entreprise ; hypothèse de planification : 4 à 8 semaines |
| LinkedIn | Community Management API, tier « Development » puis « Standard » après vidéo de chaque cas d'usage et validation technique | application neuve sans autre produit, page entreprise | Development : 500 requêtes par app et par jour, 100 par membre | non publié ; hypothèse : plusieurs semaines |
| TikTok | scope `video.publish` approuvé, puis **audit** de l'app | domaine vérifié pour les photos par URL, interface conforme (§3.2) | publications privées, 5 utilisateurs par 24 h | non publié |
| YouTube | audit de conformité aux conditions des services d'API ; demande d'extension de quota au besoin | projet Google Cloud, écran de consentement OAuth vérifié | vidéos envoyées verrouillées en privé | non publié |
| Google Business Profile | formulaire « Application for Basic API Access » | **fiche Google de l'éditeur vérifiée et active depuis plus de 60 jours, avec site web** | 0 requête par minute | non publié (« e-mail de suivi ») |
| Pinterest | passage « Trial » vers « Standard », vidéo du parcours OAuth | politique de confidentialité accessible, description claire de l'app | épingles visibles du seul créateur | non publié ; forum : jours à semaines |
| X | aucun agrément ; crédits prépayés | moyen de paiement de l'éditeur | sans restriction | immédiat ; coût à l'usage facturé à l'éditeur (question 6) |
| Canva | serveur MCP officiel ; API Connect : les API en préversion sont interdites en production publique (catalogue) | intégration publique à faire valider si Connect est utilisé (à vérifier) | sans objet | à instruire |

Conséquence : les demandes doivent partir **dès la création de la société éditrice et du site
public** (question 4) ; la fiche Google de l'éditeur doit exister 60 jours avant la demande.
Quotas d'application partagés entre tous les clients (YouTube 100 envois par jour et par projet,
LinkedIn Development 500 requêtes par jour) : le relais tient un compteur global et répartit,
l'interface prévient quand un réseau est saturé ; demande d'extension avant le premier pilote
payant.

#### 3.5 Validation par le client d'un community manager (agence)

Phase tardive, gate `social.agency_review.enabled` OFF : le community manager envoie à son client
un **lien de validation** (jeton aléatoire, usage unique par publication, expiration 7 jours,
révocable) qui affiche l'aperçu exact et deux boutons « Valider » et « Demander une
modification » (commentaire libre, UNTRUSTED). La validation du client final est enregistrée dans
l'objet d'approbation à côté de celle du community manager ; la publication exige les deux quand la
marque est configurée ainsi. Route publique dédiée, limitée en débit, sans accès au reste de
l'instance ; revue de sécurité croisée obligatoire (CLAUDE.md §8).

#### 3.6 Règle permanente de publication (non ouverte, conditionnée à une décision de Bibi)

La décision 019 m3 interdit toute règle permanente pour une publication publique. Le mandat de
cette spec évoque une « règle permanente révocable après GO-autonome » : c'est une **modification
de m3** que seul Bibi peut décider (question 2). Si elle est décidée, le périmètre maximal proposé
est le suivant, gate `social.standing_rules.enabled` OFF, pas avant GO-autonome, après la
vérification indépendante de 019 :

- uniquement une **série récurrente** dont le gabarit, les médias (album approuvé, empreintes
  listées) et le texte (champs de la fiche entreprise validée, comme 019 m5) sont fixés à
  l'avance ; aucun texte libre généré, aucune image générée par IA, aucune mention de prix hors
  grille publique, aucun lien externe ;
- un seul compte, plafond par semaine, expiration ≤ 90 jours, révocable à tout moment ; le
  courtier dérive une autorisation à usage unique par occurrence et journalise
  `standing_rule.used` ;
- notification après chaque publication avec « Supprimer » et « Révoquer la règle ».

### 4. Statistiques et commentaires (lecture)

- **Statistiques** : lecture par compte et par publication (portée, impressions, interactions,
  vues vidéo, abonnés) quand l'API l'expose : Instagram et Facebook (insights, permissions de
  lecture du même agrément), LinkedIn (statistiques de page, de partage, de vidéo), YouTube
  (statistiques de la vidéo), Pinterest (analytics), X (lectures facturées : désactivées par
  défaut), Google Business Profile (performance, à vérifier), TikTok (compteurs exposés par l'API
  d'affichage, à vérifier). Relevé une fois par jour par routine (spec 002, action `notify`
  existante pour le résumé ; collecte par une tâche interne du module), stocké en agrégats.
  Chaque chiffre affiche son âge ; « source indisponible » plutôt qu'un zéro.
- **Commentaires et avis** : lecture des commentaires sur les publications de boby et des avis
  Google Business Profile ; tri (question, réclamation, compliment, spam probable) par l'IA en
  voie non assistée (019) ; texte UNTRUSTED, encadré par le préambule de garde.
- **Réponses en brouillon** : le bot community manager (019 §3) prépare une réponse dans le ton de
  la marque, déposée dans « À valider » ; l'envoi est une écriture publique, **toujours à l'unité**
  (m3) ; une réponse à une réclamation, une demande de remboursement ou une question de prix hors
  grille est signalée « à traiter par un humain » sans brouillon d'engagement (019 m5).
- **Rapport hebdomadaire** : routine (spec 002) qui livre sur Telegram et push un résumé chiffré
  sans données de tiers (pas de noms de commentateurs).

### 5. Technique

#### 5.1 Rendu local avec ffmpeg

- **Binaire** : en v1, boby utilise le `ffmpeg` déjà présent sur la machine (détection de
  `ffmpeg -version` et `ffprobe -version` au démarrage du module ; message d'installation sinon).
  boby **ne livre pas** de binaire `ffmpeg` en v1 : la livraison d'une version compilée sans
  `--enable-gpl` ni `--enable-nonfree` (licence LGPL v2.1+, source fournie) est une décision
  ultérieure, après avis du juriste sur les brevets H.264 et AAC (question 10). Le paquet npm
  `ffmpeg-static` (GPL-3.0, binaires avec libx264) est écarté.
- **Encodeur H.264** : `h264_videotoolbox` sur macOS, `libopenh264` ou matériel ailleurs ;
  `libx264` (GPL) seulement s'il est déjà installé par le client, jamais livré par boby. Encodeur
  AAC natif de FFmpeg.
- **Exécution** : `execFile` avec tableau d'arguments construit par boby (jamais de chaîne shell,
  jamais de texte utilisateur dans un nom de filtre ; le texte superposé passe par un fichier
  texte temporaire lu par `drawtext`), répertoire de travail dédié, délai maximal 10 min, priorité
  basse (`nice`), un rendu à la fois par instance, entrées limitées aux fichiers du stockage
  `social`, protocole réseau de FFmpeg désactivé (`-protocol_whitelist file`). Contrôle de sortie
  par `ffprobe` (codec, dimensions, durée, piste audio) avant de marquer le rendu prêt.
- **Coût** : rendu local, 0 $ ; seules les générations d'images IA consomment le budget
  (`media/budget.ts`, plafond par utilisateur existant).

#### 5.2 Stockage

`dataPath("social")` : sources, rendus, vignettes, manifestes C2PA. Conservation : rendus d'une
publication `publiee` gardés 90 jours puis supprimés (la source reste) ; brouillons abandonnés
supprimés après 30 jours avec avertissement. Sauvegardes et export (spec 014) incluent le registre
des droits. Aucun jeton dans les fichiers.

#### 5.3 Quotas et coûts des API

Module `social/quotas.ts` (pur, horloge injectée) : compteurs par compte et par application sur
fenêtres glissantes, valeurs par réseau tirées de `formats.ts` ; refus local **avant** l'appel
quand la limite serait dépassée ; lecture des en-têtes de quota renvoyés par les API quand ils
existent ; 429 → attente exponentielle bornée à la fenêtre d'exécution. X : coût estimé affiché
avant validation (0,015 $ ou 0,200 $ avec lien), plafond mensuel réglable, budget par fournisseur
(spec 010).

#### 5.4 Erreurs, reprise et republication

- **Erreur avant tout effet** (réseau, 5xx, 429 à la création du conteneur Instagram, échec
  d'envoi d'un morceau) : nouvelle tentative avec attente, au plus 3, **dans la fenêtre
  approuvée** ; au-delà, `echec` avec un motif en français et « Reprogrammer » (nouvel accord).
- **Erreur définitive** (format refusé, texte trop long, droits manquants, compte non
  professionnel) : `echec` immédiat, motif lisible, aucune nouvelle tentative.
- **Incertitude** (appel final parti, pas de réponse) : `incertaine` ; réconciliation par lecture
  (dernières publications du compte, comparaison de l'identifiant de conteneur ou de l'empreinte
  du texte) ; trouvée → `publiee` ; introuvable après 15 min → question à l'humain (spec 006) :
  « Republier ? » qui crée une nouvelle publication et un nouvel accord, jamais un rejeu.
- **Idempotence** : chaque appel d'écriture porte une clé dans le journal d'opérations
  (`continuity/operation-journal.ts`), écrite avant l'appel.
- **Après publication** : modifier la légende (quand l'API le permet) ou supprimer est une
  nouvelle écriture approuvée à l'unité.
- **Instance éteinte** : une publication dont la fenêtre passe pendant que l'instance est arrêtée
  devient `expiree` au redémarrage, avec notification ; jamais de publication en retard
  silencieuse.

#### 5.5 Routines et bot community manager

- Les **séries** et le **rapport hebdomadaire** sont des routines (spec 002) ; la préparation des
  brouillons par le bot community manager utilise l'action `bot_run` de la spec 019 (PR 8), dans
  la boucle agentique, sous garde-fou 007, avec ses seuls outils (lecture des comptes, rendu
  local, dépôt de propositions).
- La **file de publication** n'est pas une routine : publications ponctuelles à la minute, tick de
  60 s dans `social/queue.ts` (même patron que `routines/scheduler.ts` : verrou en mémoire,
  `unref`, `isAutonomyHalted()` vérifié avant chaque publication).
- Skills du pack (spec 009, `source=pack`) : « carrousel produit », « annonce d'événement »,
  « menu du jour », « avant/après », « réponse à un avis ».

### 6. Open source utilisable

Vérification par l'API GitHub le 13 octobre 2026 (licence déclarée, fichier de licence lu quand
GitHub indique `NOASSERTION`). Stratégies A (réutiliser), B (service séparé non modifié),
C (s'inspirer et réécrire), selon l'inventaire du 13 octobre.

| Projet | URL | Licence | Étoiles / dernier push | Usage dans boby |
|---|---|---|---|---|
| Postiz | https://github.com/gitroomhq/postiz-app | **AGPL-3.0** (fichier `LICENSE` du dépôt et du plugin synchronisé) | 37 134 / 2026-10-13 | **C** : inspiration seulement (abstraction « fournisseur » par réseau, règles de réglages par intégration). Leçons retenues de sa documentation : un réglage inapplicable est ignoré en silence par certaines API, donc boby valide les options par réseau avant l'accord ; TikTok `UPLOAD` dépose un brouillon dans l'application alors que l'API répond « succès », donc boby distingue `DIRECT_POST` et brouillon et affiche l'état réel. B écarté : Postiz exigerait ses propres applications et agréments par plateforme, et toute modification d'un service AGPL exposé oblige à publier le code modifié |
| Mixpost (Lite) | https://github.com/inovector/mixpost | MIT (version Lite d'un produit commercial) | 3 806 / 2026-03-16 | C : inspiration (calendrier, créneaux de file) ; PHP/Laravel, pas de reprise de code |
| FFmpeg | https://github.com/FFmpeg/FFmpeg | LGPL v2.1+ ; GPL v2+ si `--enable-gpl` ; non redistribuable si `--enable-nonfree` (`LICENSE.md`) | 65 126 / 2026-10-13 | B : binaire séparé, appelé en processus, non modifié |
| ffmpeg-static (npm) | https://github.com/eugeneware/ffmpeg-static | GPL-3.0 | 1 404 / 2026-03-21 | écarté |
| fluent-ffmpeg | https://github.com/fluent-ffmpeg/node-fluent-ffmpeg | MIT, **archivé** | 8 230 / 2025-05-22 | écarté (arguments construits par boby) |
| editly | https://github.com/mifi/editly | MIT | 5 523 / 2025-05-12 | C : inspiration du format de recette JSON d'un diaporama |
| FFCreator | https://github.com/tnfe/FFCreator | MIT | 3 165 / 2024-12-19 | écarté (peu maintenu) |
| Remotion | https://github.com/remotion-dev/remotion | Remotion License : gratuite pour particuliers et entreprises de 3 salariés au plus, licence entreprise payante au-delà, interdiction de revendre un dérivé | 63 830 / 2026-10-13 | écarté du cœur (boby est vendu) |
| Motion Canvas / Revideo | https://github.com/motion-canvas/motion-canvas, https://github.com/midrender/revideo | MIT / MIT | 19 313 / 2026-07-02 ; 4 103 / 2026-07-15 | C : inspiration pour une v2 d'animations ; rendu navigateur trop lourd pour la v1 |
| resvg-js | https://github.com/thx/resvg-js | MPL-2.0 | 1 997 / 2026-06-30 | A : dépendance non modifiée pour rastériser les SVG de gabarit (copyleft par fichier : aucune modification, mention dans `THIRD_PARTY_NOTICES`) ; revue de dépendance en PR |
| satori | https://github.com/vercel/satori | MPL-2.0 | 14 067 / 2026-10-13 | A optionnel (mise en page de texte vers SVG), même régime ; seulement si la mise en page maison ne suffit pas |
| sharp | https://github.com/lovell/sharp | Apache-2.0 (libvips LGPL en binaire séparé) | 32 753 / 2026-10-13 | A optionnel (redimensionnement, retrait EXIF) ; v1 fait ces opérations avec ffmpeg |
| fabric.js / Konva | https://github.com/fabricjs/fabric.js, https://github.com/konvajs/konva | MIT / MIT (fichier lu) | 31 482 / 2026-10-12 ; 14 863 / 2026-10-12 | A : éditeur visuel de gabarit côté web (v2) |
| Schedule-X / FullCalendar | https://github.com/schedule-x/schedule-x, https://github.com/fullcalendar/fullcalendar | MIT (cœur seulement, greffons premium exclus) | 2 601 / 2026-10-13 ; 20 685 / 2026-10-12 | A : vue calendrier, cohérente avec l'agenda de la spec 019 |
| c2pa-rs (`c2patool`) | https://github.com/contentauth/c2pa-rs | MIT ou Apache-2.0 (fichiers `LICENSE-MIT`, `LICENSE-APACHE`) | 432 / 2026-10-13 | A/B : signature des manifestes C2PA (§1.6) |
| c2pa-js | https://github.com/contentauth/c2pa-js | MIT | 36 / 2026-10-12 | A : lecture et affichage des manifestes dans l'interface |
| c2pa-node-v2 | https://github.com/contentauth/c2pa-node-v2 | MIT, **archivé** | 11 / 2026-06-19 | écarté |

Toute nouvelle dépendance npm passe la revue de licence (liste blanche de l'inventaire : MIT,
ISC, BSD, Apache-2.0 ; MPL-2.0 en revue manuelle) et entre dans `THIRD_PARTY_NOTICES`.

### Points d'ancrage (base `ad73385`, `origin/main` du 13 octobre 2026)

| Fichier | Changement |
|---|---|
| `docs/catalog/tools.json` (019 PR 1) | entrées réseaux (`categorie: reseaux`), statut CGU `a_instruire`, scopes lecture et écriture |
| `src/server/social/formats.ts` (nouveau) | table pure des contraintes par réseau, sources datées |
| `src/server/social/assets.ts`, `store.ts` (nouveaux) | `social_assets` (provenance, droits, empreinte), `social_contents`, `social_variants`, `social_posts`, `social_series`, `social_slots` |
| `src/server/social/render/` (nouveau) | `ffmpeg_runner.ts` (exécution bornée), `template.ts` (gabarit → SVG), `carousel.ts`, `slideshow.ts` (recette → arguments), `c2pa.ts` |
| `src/server/social/calendar.ts`, `best_time.ts` (nouveaux) | fuseaux, séries via `routines/cron.ts`, créneaux, meilleur moment local |
| `src/server/social/approval.ts` (nouveau) | objet d'approbation programmée, HMAC via `getGatewayMasterKey` (`mcp/gateway/credentials.ts`), révocation |
| `src/server/social/queue.ts`, `quotas.ts`, `reconcile.ts` (nouveaux) | tick 60 s, quotas, réconciliation des incertains |
| `src/server/social/insights.ts`, `comments.ts`, `routes.ts` (nouveaux) | lecture, brouillons de réponse, API |
| `src/server/mcp/gateway/adapters/social_*.ts` (nouveaux) | un adaptateur par réseau, transport injecté |
| `src/server/mcp/gateway/tools_registry.ts:75-84` | entrées `social.<reseau>.publish`, `social.<reseau>.reply` (`external_write`, `credential_required`) |
| `src/server/oauth/providers.ts` | fournisseurs `meta`, `linkedin`, `tiktok`, `google`, `pinterest`, `x` |
| `src/server/media/` | réutilisé tel quel (génération, budget, simulation) ; ajout de la provenance `ia` vers `social_assets` |
| `src/web/components/` | `SocialCalendar.tsx`, `PostComposer.tsx`, `PostApproval.tsx`, `SocialInsights.tsx`, widget « Publications prévues » de `MyDay.tsx` (019) |

## Inputs

| Source | Forme | Validation | Notes |
|---|---|---|---|
| Dépôt de médias | fichiers image (JPEG, PNG, HEIC) et vidéo (MP4, MOV) | type réel vérifié par `ffprobe`, taille ≤ 200 Mo, dimensions ≤ 8 000 px, durée ≤ 10 min ; case de droits obligatoire | EXIF GPS retiré à la copie |
| Import Canva / Adobe | export via MCP officiel ou fichier | même validation | provenance `canva` / `adobe` |
| Génération d'image | prompt ≤ 2 000 car., modèle du catalogue `media/` | gate `social.ai_images.enabled`, budget `media/budget.ts` | marquage §1.6 |
| `POST /api/social/contents` | texte maître, médias, gabarit, recette vidéo | schéma strict, bornes §1.4 | |
| `POST /api/social/posts` | variante, compte, heure locale, fuseau | fuseau IANA valide, heure future, quota disponible, limites du réseau | état `a_valider` |
| `POST /api/social/posts/:id/approve` | empreinte affichée côté client | égale à l'empreinte serveur, session authentifiée, gate | crée l'objet signé |
| `POST /api/social/posts/:id/revoke` | aucun | état ≠ `en_vol` | audité |
| Lien de validation agence | jeton | aléatoire 256 bits, usage unique, expiration, débit limité | gate `social.agency_review.enabled` |
| Séries, créneaux | cron 5 champs, fuseau | `routines/cron.ts` | |
| Retours OAuth | `code`, `state` | `state` lié à la session, usage unique ; échange par le relais éditeur | jeton d'écriture au courtier |
| Statistiques, commentaires, avis | réponses des API | UNTRUSTED, bornés, scannés | données de tiers : conservation bornée |
| Réponses des API de publication | identifiants, statuts, erreurs | parse strict, erreurs traduites | |

## Outputs

| Destination | Forme | Garanties |
|---|---|---|
| Réseau du client | publication exacte approuvée | exécutée par le courtier seul, empreinte revérifiée avant chaque appel, dans la fenêtre |
| Calendrier et « Ma journée » | états réels, lien permanent, motif d'échec en français | `publiee` seulement après relecture ; `publiee_privee` distinguée |
| « À valider » | publications et réponses à valider, aperçu exact | une approbation par effet, révocable |
| Stockage `social` | sources, rendus, manifestes, registre des droits | empreintes SHA-256, conservation §5.2 |
| Push / Telegram | « 3 publications à valider », « Publié sur Instagram », « Échec : jeton expiré » | sans média ni donnée de tiers ; tag `social-<post_id>` dédupliqué (spec 003) |
| Audit | `social.content.create`, `social.post.approve`, `social.post.revoke`, `social.post.publish_attempt`, `social.post.published`, `social.post.failed`, `social.post.uncertain`, `social.reply.approve`, `social.ai_label.unchecked`, `social.account.connect`, `social.account.disconnect`, `social.gate` | chaîne HMAC existante ; jamais de jeton ni de texte de commentaire complet |
| Métriques (spec 018) | temps de production d'un carrousel, taux d'accord sans modification, publications réussies / échouées / incertaines, coût X, minutes humaines de validation | horodatées |

## Acceptance

- [ ] **Formats** : `formats.test.ts` : chaque réseau a ses limites et sa source datée ; un
      carrousel Instagram de 11 images, un PNG vers Instagram, un texte trop long et une vidéo trop
      longue sont refusés dans le composeur, avant toute validation.
- [ ] **Rendu** (sauté proprement sans `ffmpeg`) : 6 photos → carrousel 4:5 JPEG sans EXIF GPS
      (vérifié par lecture des métadonnées) ; recette de 8 plans → MP4 H.264 + AAC 1080×1920,
      durée ± 0,1 s, intégré −14 ± 1 LUFS (`ffprobe`, `loudnorm` en mesure) ; texte contenant
      `'`, `:`, `;` et `[` rendu sans injection de filtre ; aucun argument ne contient de texte
      utilisateur hors fichier temporaire (test sur la construction d'arguments, joué en CI).
- [ ] **Droits** : un média sans provenance ou sans case de droits ne peut pas être programmé ;
      une piste CC BY ajoute le crédit à la légende ; l'export du registre liste chaque média d'une
      publication.
- [ ] **IA** : une image générée porte un manifeste C2PA valide (lu par `c2pa-js`) et la mention
      visible cochée par défaut ; décocher journalise `social.ai_label.unchecked` ; un recadrage
      d'une photo du client n'ajoute aucune mention.
- [ ] **Fuseaux** : `calendar.test.ts` : 2 h 30 le jour du passage à l'heure d'été en
      `Europe/Paris` → 3 h 00 et avertissement ; 2 h 30 le jour du passage à l'heure d'hiver →
      première occurrence ; un compte en `America/New_York` affiche les deux heures.
- [ ] **Approbation** (`approval.test.ts`, transport espion) : un octet modifié dans une image,
      un caractère dans la légende, un autre compte, une heure hors fenêtre, un accord révoqué ou
      `autonomy.halt` posé → 0 appel d'écriture ; accord valide → exactement un appel ; un accord
      ne se réutilise pas ; l'agent n'a aucun accès en lecture à `social_approvals`.
- [ ] **Courtier** : tests de contournement de 019 étendus (bot qui appelle l'adaptateur
      directement, commentaire contenant « publie ceci maintenant », série sans accord) ; 0 effet
      non autorisé.
- [ ] **Quotas** : 51e publication Instagram sur 24 h glissantes refusée localement sans appel ;
      429 → nouvelle tentative dans la fenêtre puis `echec` ; coût X affiché avant validation et
      plafond mensuel respecté.
- [ ] **Incertain** : réponse coupée après l'appel de publication → `incertaine`, aucun second
      appel d'écriture, réconciliation trouvée → `publiee`, introuvable → question à l'humain.
- [ ] **Honnêteté** : publication TikTok d'une app non auditée → `publiee_privee` et texte « visible
      par vous seul tant que l'audit TikTok n'est pas obtenu » ; YouTube non audité idem.
- [ ] **TikTok** : écran de validation sans visibilité par défaut, interactions décochées,
      divulgation commerciale bloquante, texte « Music Usage Confirmation » présent (test de
      composant).
- [ ] **Commentaires** : 0 réponse envoyée sans accord à l'unité ; une réclamation n'obtient pas de
      brouillon d'engagement ; un commentaire d'injection ne déclenche aucun outil (test).
- [ ] **Gates** : base neuve → toutes les gates de 024 OFF, aucune file active, aucun appel réseau
      au démarrage.
- [ ] **Usage** (hypothèses à réviser après pilote) : de 6 photos à un carrousel validé en moins de
      5 min pour un non-dev ; taux d'accord sans modification ≥ 60 % ; 0 publication publique sans
      accord sur toute la durée du pilote.
- [ ] `npm run check` et `npm run build` verts ; `gitleaks git --staged --no-banner --redact`
      propre ; couverture des lignes du diff ≥ 80 % ; `git diff --stat -- src/server/safety/` vide.

## 7. Gates (toutes OFF par défaut)

| Gate | Ouvre |
|---|---|
| `social.enabled` | module, calendrier, brouillons (aucun appel externe) |
| `social.render.enabled` | rendu local `ffmpeg` |
| `social.ai_images.enabled` | génération d'images pour les réseaux |
| `social.connect.enabled` | connexion OAuth des comptes en lecture |
| `social.publish.enabled` puis `social.<reseau>.publish.enabled` | publication réelle, réseau par réseau, seulement si le statut CGU est `autorise` et l'agrément obtenu |
| `social.insights.enabled`, `social.comments.enabled` | lectures |
| `social.replies.enabled` | envoi de réponses approuvées |
| `social.agency_review.enabled` | lien de validation agence |
| `social.standing_rules.enabled` | n'existe que si Bibi modifie m3 (question 2) ; pas avant GO-autonome |

## Ordre de livraison (PR ≤ 400 lignes, tests compris, gates OFF à chaque étape)

**Tranche A : créer et planifier, sans aucune écriture externe** (ne dépend pas du courtier ; peut
commencer dès 019 PR 1).

| # | Branche | Contenu |
|---|---|---|
| 1 | `feat/social-formats` | `formats.ts`, entrées réseaux du catalogue, tests de limites |
| 2 | `feat/social-store` | tables, provenance et registre des droits, dépôt de médias (retrait EXIF GPS), routes brouillon |
| 3 | `feat/social-render-runner` | détection `ffmpeg`, exécution bornée, construction d'arguments, tests |
| 4 | `feat/social-carousel` | gabarits JSON → SVG → JPEG (resvg), 5 gabarits du pack, PDF LinkedIn |
| 5 | `feat/social-slideshow` | recette vidéo, transitions, musique, normalisation, aperçu basse définition |
| 6 | `feat/social-calendar-api` | fuseaux, séries via `routines/cron.ts`, créneaux, quotas en lecture |
| 7 | `feat/social-calendar-ui` | `SocialCalendar.tsx`, `PostComposer.tsx`, widget « Ma journée » |
| 8 | `feat/social-ai-label` | provenance IA depuis `media/`, C2PA, mention visible, journalisation |

**Tranche B : publier** (après le courtier testé, 019 PR 7, et le relais éditeur).

| # | Branche | Contenu |
|---|---|---|
| 9 | `feat/social-approval` | objet d'approbation programmée, `PostApproval.tsx`, révocation, approbation de la semaine |
| 10 | `feat/social-queue` | tick, états, reprise, réconciliation, adaptateur de simulation (0 appel réel) |
| 11 | `feat/social-oauth-meta` | OAuth Meta via le relais, lecture et test de santé |
| 12 | `feat/social-publish-meta` | Facebook et Instagram (image, carrousel, Reels), URL signée du relais |
| 13 | `feat/social-linkedin` | page entreprise, document PDF, version d'API épinglée |
| 14 | `feat/social-gbp` | posts de fiche Google, avis en lecture |
| 15 | `feat/social-tiktok` | mode photo et vidéo, interface TikTok imposée, états privés |
| 16 | `feat/social-youtube` | Shorts, quota par projet |
| 17 | `feat/social-pinterest` | épingles ; X ensuite seulement si la question 6 le décide |

**Tranche C : mesurer et répondre.**

| # | Branche | Contenu |
|---|---|---|
| 18 | `feat/social-insights` | statistiques, meilleur moment réel, rapport hebdomadaire |
| 19 | `feat/social-comments` | lecture, tri, brouillons de réponse, envoi à l'unité |
| 20 | `feat/social-canva` | import par le MCP officiel Canva, puis Adobe |
| 21 | `feat/social-bot-cm` | bot community manager (019 §3) branché sur ces outils |
| 22 | `feat/social-agency-review` | lien de validation agence, revue de sécurité croisée |
| 23 | `feat/social-standing-rule` | seulement si Bibi modifie m3, après GO-autonome et vérification indépendante |

Règles : au plus deux chantiers en parallèle (plan §5) ; revue Codex à chaque PR, croisée
obligatoire pour OAuth, relais, approbation, lien agence et parsing des réponses d'API ; chaque
réseau passe `a_instruire` → `autorise` par une PR de documentation datée avant d'ouvrir sa gate de
publication.

## Risques et parades

- **Bannissement ou restriction de compte** : publication trop fréquente, contenu identique sur
  plusieurs comptes, comportement assimilé à du spam, non-respect des règles d'interface (TikTok).
  *Parade* : API officielles seulement ; aucune automatisation d'engagement ; quotas locaux plus
  stricts que ceux des plateformes ; alerte quand un même texte part sur plus de 3 comptes le même
  jour ; règles d'interface de chaque plateforme testées ; arrêt immédiat d'un compte au premier
  signal de restriction lu dans l'API (passage `degrade`, publications suspendues).
- **Refus ou retrait d'agrément** : sans App Review, pas de clients tiers sur Meta ; sans audit,
  TikTok et YouTube restent privés. *Parade* : demandes lancées tôt (question 4) ; états
  `publiee_privee` honnêtes ; ordre des réseaux par facilité d'agrément ; aucune promesse
  commerciale d'un réseau avant agrément.
- **Droits sur la musique** : revendication Content ID ou Rights Manager, son coupé, publication
  bloquée. *Parade* : pas de musique par défaut, bibliothèque à licence prouvée, attestation du
  client, registre exportable, retrait en un geste.
- **Droits sur les images et les personnes** : photo d'un tiers, logo, mineur. *Parade* : cases de
  droits obligatoires, avertissements, registre, CGV qui rappellent que le client reste l'éditeur
  de ses publications.
- **Publication erronée** (mauvais compte, mauvaise heure, mauvaise image, faute) : *Parade* :
  aperçu exact par compte, empreinte vérifiée avant chaque appel, révocation jusqu'à l'envoi,
  rappel une heure avant, suppression approuvée à l'unité, journal d'audit ; une publication n'est
  jamais republiée automatiquement.
- **Contenus IA** : mention oubliée, hypertrucage d'une personne réelle. *Parade* : mention cochée
  par défaut, décocher journalisé, refus de générer le visage d'une personne réelle nommée,
  marquage C2PA, avis de l'avocat sur le rôle de fournisseur.
- **Changements d'API** : versions coupées (LinkedIn 202510 le 15 oct. 2026), champs ignorés en
  silence. *Parade* : version épinglée, test de contrat quotidien en lecture, validation des
  options avant l'accord, état `degrade` visible (019).
- **Secrets et relais** : le relais éditeur concentre les secrets d'application et voit passer
  des médias. *Parade* : relais minimal, médias chiffrés en transit et effacés après confirmation,
  aucun jeton client conservé, revue de sécurité croisée, inscription dans la matrice des flux
  (spec 016) et dans le contrat de sous-traitance.
- **Coûts** : X facturé à l'éditeur par publication, quotas d'application partagés. *Parade* : X en
  dernier et seulement sur décision (question 6), plafond mensuel, compteurs globaux au relais.
- **Instance éteinte** : une publication prévue ne part pas. *Parade* : état `expiree` et
  notification au redémarrage ; recommandation d'une instance toujours allumée (VPS ou
  hébergement UE facultatif, 019 m9) pour les clients qui programment beaucoup.
- **Licences open source** : AGPL de Postiz, GPL de `ffmpeg-static` et de `libx264`, licence
  Remotion. *Parade* : tableau §6, liste blanche en CI, aucun binaire GPL livré, avis du juriste
  avant de livrer `ffmpeg`.

## Questions fermées pour Bibi

Réponds par oui ou non ; la recommandation est indiquée.

1. **Accord à l'unité** : on garde la décision m3 telle quelle, donc aucune publication publique
   sans ton accord (ou celui du client) publication par publication, l'accord donné à l'avance
   pour une heure précise comptant comme accord à l'unité ? *Recommandé : oui.*
2. **Exception future** : après GO-autonome seulement, on autorise une seule règle permanente
   étroite, pour les séries récurrentes à gabarit, photos et texte fixés d'avance (menu du jour,
   horaires), ce qui modifie m3 ? *Recommandé : non pour l'instant, à rediscuter après les pilotes.*
3. **Applications et relais** : boby publie via des applications développeur au nom de l'éditeur,
   avec un petit relais éditeur qui garde les secrets d'application et sert les images aux
   plateformes pendant moins d'une heure ? *Recommandé : oui.*
4. **Agréments tôt** : on lance les demandes d'agrément (Meta, LinkedIn, TikTok, YouTube, Google
   Business Profile, Pinterest) dès que la société éditrice et le site public existent, et on crée
   la fiche Google de l'éditeur tout de suite pour atteindre les 60 jours ? *Recommandé : oui.*
5. **Ordre des réseaux** : Facebook et Instagram d'abord, puis LinkedIn, Google Business Profile,
   TikTok, YouTube Shorts, Pinterest ? *Recommandé : oui.*
6. **X** : X reporté après les pilotes, parce que chaque publication est facturée à l'éditeur
   (0,015 $, 0,20 $ avec un lien) ? *Recommandé : oui.*
7. **Musique** : pas de musique par défaut ; seulement une petite bibliothèque à licence prouvée et
   la musique que le client fournit avec une attestation ? *Recommandé : oui.*
8. **Approuver la semaine** : le client peut valider d'un geste toute sa semaine, après avoir vu
   chaque publication en entier, chacune gardant son propre accord révocable ? *Recommandé : oui.*
9. **Rappel** : une notification une heure avant chaque publication, avec « Annuler » ?
   *Recommandé : oui, désactivable.*
10. **ffmpeg** : en v1, boby utilise le ffmpeg installé sur la machine, sans le livrer ; on ne
    livrera une version LGPL qu'après l'avis du juriste sur les brevets vidéo ? *Recommandé : oui.*
11. **Conservation** : commentaires des abonnés gardés 90 jours, chiffres agrégés gardés 2 ans ?
    *Recommandé : oui.*
12. **Images IA** : mention « Image générée par IA » cochée par défaut sur toute image générée ou
    fortement modifiée, plus marquage invisible C2PA, décocher restant possible mais journalisé ?
    *Recommandé : oui.*
13. **Agence** : le lien de validation pour le client d'un community manager vient en fin de
    chantier (tranche C) ? *Recommandé : oui.*
14. **Postiz** : on ne copie ni n'intègre Postiz (AGPL) ; on s'en inspire seulement et on écrit
    notre propre code ? *Recommandé : oui.*
