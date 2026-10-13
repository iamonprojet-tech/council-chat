# Rendre boby fun et irrésistible, sans dark patterns

Recherche du 13 octobre 2026, pour Bibi. Question : comment rendre boby (logiciel central de
travail multi-IA pour tous les métiers, installé chez le client, vendu par abonnement) fun et
irrésistible, au point qu'on ne puisse plus s'en passer, en agissant dans l'intérêt réel de Bibi.

Conventions. Chaque fait daté porte sa source (liste complète au §8, consultée le 13 octobre 2026).
`[vérifié]` = lu sur la source primaire ou sur le texte. `[secondaire]` = rapporté par un cabinet,
un média ou un agrégateur, sans lecture du texte officiel. `[non vérifié]` = connaissance générale
non revérifiée ce jour. Ce document n'est pas un avis juridique : les points de droit marqués
« à confirmer » doivent passer par un avocat avant la commercialisation.

---

## 0. La réponse en 12 lignes

1. **L'intérêt de Bibi, c'est la fidélité par la valeur.** Un client qui reste parce que boby lui
   fait gagner du temps, lui fait plaisir et le rend fier renouvelle et recommande. Un client qui
   reste parce qu'il est piégé se désabonne au premier prétexte, porte plainte et parle mal de boby.
2. **boby se vend sur la confiance** (« garde-fous que l'agent ne peut pas contourner »). Un seul
   dark pattern détruirait la promesse commerciale elle-même : c'est le risque n°1, avant l'amende.
3. **Le droit va dans ce sens.** Interdits déjà en vigueur : pratiques trompeuses et agressives
   (directive 2005/29, Code de la consommation, jusqu'à 10 % du chiffre d'affaires), techniques
   manipulatrices par IA (AI Act art. 5, depuis le 2 février 2025), résiliation en ligne obligatoire
   (France, depuis le 1er juin 2023), bouton « renoncer au contrat ici » (depuis le 19 juin 2026),
   obligation de dire qu'on parle à une IA (AI Act art. 50(1), depuis le 2 août 2026).
4. **Le Digital Fairness Act n'est pas encore proposé** au 13 octobre 2026 : la Commission
   l'annonce pour le 4e trimestre 2026, avec dans le viseur les dark patterns, le design addictif et
   les abonnements. Concevoir boby dès maintenant comme s'il était voté coûte peu et évite une refonte.
5. **Ce qui marche vraiment** (chiffres publics) : rituels courts et quotidiens (Duolingo : 58,7 M
   d'utilisateurs actifs par jour au T2 2026, 84 % de retour le lendemain chez les actifs), premier
   « wow » sur le vrai travail de l'utilisateur (Granola, Superhuman), vitesse et finition (Linear),
   bilan partageable (Spotify Wrapped : 500 M de partages le premier jour en 2025), parrainage
   bilatéral (Dropbox), mesure « très déçu si boby disparaît » ≥ 40 % (Superhuman).
6. **Ce qui casse** : flatterie de l'assistant (retrait de la mise à jour GPT-4o en avril 2025),
   mascotte qui interrompt (Clippy), produit adoré mais pas indispensable au quotidien (Arc arrêté
   en mai 2025, société revendue à Atlassian).
7. **Pour boby, le fun naît du cœur du produit** : voir ses IA travailler et se relire, approuver
   d'un geste sur son téléphone, lire chaque matin ce qui a été fait pour lui, voir le temps gagné
   prouvé, débloquer de la vraie autonomie à mesure que la confiance grandit.
8. **22 propositions au §4**, dont 10 prioritaires (§0 bis), 12 interdits (§4.B) et une charte de design loyal (§5).

## 0 bis. Top 10 (ordre recommandé)

| # | Proposition | Effort | Pourquoi c'est prioritaire |
|---|---|---|---|
| 1 | Premier lancement « wow en 10 minutes » sur une vraie corvée du métier (P1) | M | Sans premier succès rapide, rien d'autre n'existe |
| 2 | « Ma journée » : briefing du matin en 60 secondes (P2) | M | Crée le rituel quotidien, ancré sur le café |
| 3 | Compteur de temps gagné honnête, avec son calcul visible (P3) | S/M | La fierté et l'argument de renouvellement |
| 4 | Approbation en un geste, agréable, sur le téléphone (P4) | M | Le moment fun propre à boby, déjà à moitié construit |
| 5 | Le Conseil visible : voir les IA se relire (P7) | M | Spectacle utile et différenciant, introuvable ailleurs |
| 6 | Échelle de confiance : l'autonomie se débloque par preuves (P6) | M/L | La progression de jeu vidéo, mais avec une vraie récompense |
| 7 | Résiliation et export en un clic, affichés comme argument (P20) | S | Lève la peur d'acheter, conformité incluse |
| 8 | Onboarding humain des 10 premiers pilotes + question « très déçu » (P19) | S | Le chemin de Superhuman, mesurable dès S9 |
| 9 | Relevé mensuel et bilan annuel partageables (P10) | M | Fierté, souvenir, viralité sans fuite de données |
| 10 | Personnalité au choix, sans flatterie, avec célébrations sobres (P8 + P5) | S | Le « fun » ressenti, bon marché à construire |

**Les 3 choses à ne jamais faire**

1. **Retenir par la friction** : résiliation cachée, en plusieurs étapes, ou culpabilisante
   (« Non merci, je préfère perdre mon temps »). Illégal en France pour les consommateurs et
   non-professionnels, visé par le futur Digital Fairness Act, et contraire à la promesse de boby.
2. **Manipuler par l'émotion ou l'aléatoire** : série punitive (« tu vas tout perdre »), mascotte
   triste quand le client s'absente, relances en boucle, récompenses tirées au sort, fausse urgence.
3. **Mentir par l'assistant ou par les chiffres** : assistant qui flatte, se fait passer pour un
   humain ou cultive l'attachement affectif ; temps gagné gonflé ; faux avis ou avis récompensés.

---

## 1. Ce que veut dire « irrésistible » dans l'intérêt de Bibi

**Deux façons de rendre un produit difficile à quitter.**

| | Fidélité par la valeur | Captivité par la friction ou l'émotion |
|---|---|---|
| Le client reste parce que | il perd quelque chose de réel en partant (temps, résultats, plaisir) | partir est pénible, culpabilisant ou angoissant |
| Effet sur le renouvellement annuel B2B | positif : le décideur voit le retour sur investissement | négatif : le décideur voit l'agacement de l'équipe |
| Effet sur le bouche-à-oreille | recommandations, parrainages | avis négatifs, signalements (SignalConso, DGCCRF) |
| Risque légal | quasi nul | amendes, injonctions, publicité de la sanction |
| Compatibilité avec la promesse de boby | totale (« l'agent ne peut rien faire sans vous ») | nulle : un logiciel de confiance qui piège son client |

**Le test de Nir Eyal**, auteur du modèle *Hooked* (déclencheur, action, récompense variable,
investissement), répond lui-même aux critiques par une « matrice de manipulation » à deux questions :
est-ce que je l'utiliserais moi-même, et est-ce que ça améliore la vie de l'utilisateur ? Deux oui
= « facilitateur » ; sinon on devient « dealer » ou « colporteur » `[secondaire]`. Pour boby on ajoute
une troisième question, propre à un logiciel vendu sur la confiance : **est-ce que je pourrais
l'expliquer au client dans la page de vente sans qu'il se sente manipulé ?** Si non, on ne le fait pas.

**Le modèle utile pour concevoir** est celui de BJ Fogg (B = MAP) : un comportement se produit quand
la motivation, la capacité et un déclencheur sont présents au même moment ; rendre l'action plus
facile marche mieux que gonfler la motivation, et c'est l'émotion positive immédiate (« Shine »,
la petite célébration) qui ancre l'habitude `[secondaire]`. Traduction boby : déclencheur = un moment
déjà existant de la journée du client (le café, la fin de journée) ; capacité = une action d'un
geste ; Shine = voir le résultat et le temps gagné juste après.

---

## 2. Limites légales en vigueur au 13 octobre 2026

### 2.1 Tableau de synthèse

| Texte | En vigueur ? | S'applique à boby ? | Ce qu'il interdit ou impose (utile ici) | Statut |
|---|---|---|---|---|
| **DSA art. 25** (règlement 2022/2065), interfaces trompeuses | Oui, depuis le 17 févr. 2024 | **Probablement pas directement** : vise les « plateformes en ligne ». boby installé chez le client n'en est pas une. Une bibliothèque publique de recettes ou une communauté hébergée pourrait en devenir une ; l'art. 19 exempte alors les micro et petites entreprises de la section 3, qui contient l'art. 25 (à confirmer) | Ne pas concevoir d'interface qui trompe, manipule ou altère la décision libre. Le §3 cite : mise en avant d'un choix, redemande d'un choix déjà fait, résiliation plus difficile que la souscription. Ne s'applique pas aux pratiques déjà couvertes par la directive 2005/29 ou le RGPD | `[secondaire]` texte cité ; aucune ligne directrice art. 25(3) trouvée à ce jour |
| **Directive 2005/29** (pratiques commerciales déloyales) et **Code de la consommation** L121-1 et suivants | Oui | **Oui pour les clients consommateurs** ; pour les professionnels, le droit commercial B2B s'applique (à confirmer). Les indépendants qui achètent pour leur métier sont des professionnels | Pratiques trompeuses et agressives ; liste noire (fausse offre limitée dans le temps, sollicitations répétées non désirées, faux avis). Sanction pénale L132-2 : 2 ans, 300 000 €, portée à 10 % du CA moyen ; aggravée en ligne depuis la loi 2024-420 du 10 mai 2024 (750 000 € personne physique, 3,75 M€ personne morale) | `[secondaire]` |
| **Digital Fairness Act** | **Non proposé** au 13/10/2026 | Probablement oui une fois adopté (vise les relations avec les consommateurs) | Visé : dark patterns, design addictif, personnalisation déloyale, influenceurs, abonnements (symétrie souscription et résiliation à l'étude). Programme de travail 2026 de la Commission : **4e trimestre 2026** ; le commissaire McGrath a annoncé le 14 mai 2026 une proposition « avant la fin de l'année » ; adoption finale estimée fin 2027 | `[secondaire]` ; Wikipédia (modifiée le 1er févr. 2026) indiquait encore « 3e trimestre 2026 » |
| **AI Act art. 5(1)(a) et (b)** | Oui, depuis le 2 févr. 2025 ; sanctions depuis le 2 août 2025 | **Oui** : boby est un système d'IA mis sur le marché par Bibi | Interdit les techniques subliminales, manipulatrices ou trompeuses qui altèrent sensiblement le comportement et causent ou risquent de causer un **préjudice important** ; interdit d'exploiter les vulnérabilités liées à l'âge, au handicap ou à la situation sociale ou économique. Lignes directrices de la Commission du 4 févr. 2025 : un dark pattern peut entrer dans l'art. 5 s'il risque un préjudice important ; la persuasion licite reste permise. Amende jusqu'à 35 M€ ou 7 % du CA mondial `[non vérifié ce jour]` | `[vérifié]` texte ; omnibus IA (règlement 2026/1744) : aucune modification de l'art. 5 trouvée, ajout d'une interdiction des « nudifiers » |
| **AI Act art. 50(1)** | Oui, depuis le 2 août 2026 (non décalé par l'omnibus, seul le 50(2) passe au 2 déc. 2026) | **Oui** pour tout assistant conversationnel ou vocal | Informer la personne qu'elle interagit avec une IA, sauf si c'est évident | `[secondaire]` |
| **Résiliation en ligne** (France), art. L215-1-1, loi 2022-1158 du 16 août 2022, décret 2023-417 du 31 mai 2023, art. D215-1 | Oui, depuis le 1er juin 2023 | **Oui pour les consommateurs et non-professionnels** (L215-3) ; contrats strictement B2B exclus selon les sources secondaires (à confirmer) | Fonction gratuite de résiliation en ligne, intitulée « résilier votre contrat » ou équivalent sans ambiguïté, lisible, accessible ; confirmation sur support durable avec date de fin. Amende administrative jusqu'à 15 000 € (personne physique) et 75 000 € (personne morale) | `[secondaire]` ; certaines sources citent à tort le décret 2023-182 |
| **Fonction de rétractation** : directive 2023/2673 (art. 11 bis de la directive 2011/83), ordonnance 2026-2 et décret 2026-3 du 5 janv. 2026, art. L221-21 | Oui, depuis le **19 juin 2026** | **Oui** pour tout contrat conclu à distance en ligne avec un consommateur | Bouton gratuit « renoncer au contrat ici » (ou équivalent), disponible pendant tout le délai de rétractation, accusé de réception sur support durable | `[secondaire]` (Légifrance cité par les résultats) |
| **Reconduction tacite** (L215-1, loi Chatel) | Oui | Consommateurs et non-professionnels | Informer avant l'échéance de la possibilité de ne pas reconduire | `[non vérifié ce jour]` |
| **Mineurs** : DSA art. 28, lignes directrices du 14 juill. 2025 | Oui (lignes directrices non contraignantes, mais référence de contrôle) | Indirect (plateformes), mais c'est la norme qui sera reprise | Désactiver par défaut pour les mineurs les **séries (« streaks »)**, accusés de lecture, lecture automatique, **notifications push** ; retirer le design persuasif tourné vers l'engagement ; encadrer monnaies virtuelles et « loot boxes » | `[vérifié]` |
| **Mineurs** (France) : loi interdisant les réseaux sociaux aux moins de 15 ans | Adoptée définitivement le 21 juill. 2026 ; nouveaux comptes au 1er sept. 2026, comptes existants au 1er janv. 2027 | Non (boby n'est pas un réseau social) ; signal politique fort | Vérification d'âge par les plateformes, contrôle Arcom | `[secondaire]` ; promulgation non vérifiée |
| **RGPD et art. 82 loi Informatique et Libertés** (télémétrie) | Oui | **Oui** dès que boby mesure l'usage | Mesure d'audience exemptée de consentement seulement si : finalité unique de mesure pour l'éditeur, statistiques anonymes, pas de croisement, pas de transmission à des tiers, pas de suivi multi-applications (page CNIL mise à jour le 4 juill. 2025) | `[secondaire]` |
| Repère hors UE : FTC c. Amazon (Prime) | Accord du 25 sept. 2025 | Si boby est vendu aux États-Unis | 2,5 Md$ (1 Md$ d'amende civile, 1,5 Md$ de remboursements) pour inscriptions non voulues et résiliation compliquée | `[secondaire]` |
| Repère hors UE : Californie SB 243 (« compagnons » IA) | Signée le 13 oct. 2025, en vigueur le 1er janv. 2026 | Seulement si boby dérive vers un compagnon affectif, aux États-Unis | Rappels de pause pour les mineurs, rappel qu'il s'agit d'une IA, protocoles crise | `[secondaire]` |

### 2.2 Ce que Bibi doit en retenir

1. **Appliquer les règles « consommateur » à tous les clients, même professionnels.** Juridiquement,
   une partie des textes ne couvre pas le B2B pur. Commercialement, boby vise des indépendants et
   des TPE dont la frontière avec le consommateur est floue, et le Digital Fairness Act pourrait
   l'élargir. Le coût est faible (un bouton, un e-mail), le gain en confiance est fort.
2. **Toute mécanique d'engagement doit passer deux filtres** : AI Act art. 5 (pas de manipulation ni
   d'exploitation d'une vulnérabilité) et directive 2005/29 (pas de tromperie, pas d'agressivité).
   Les séries quotidiennes, les notifications et les récompenses aléatoires sont exactement ce que
   les lignes directrices mineurs et le futur Digital Fairness Act visent : à manier opt-in, sobres,
   et jamais pour les moins de 18 ans.
3. **L'assistant doit se présenter comme une IA** (art. 50(1)), y compris en voix, et ne jamais
   jouer l'humain ni le confident.
4. **La mesure de la rétention elle-même est encadrée** : télémétrie anonyme et minimale, ou
   consentie. Pour un logiciel installé « local d'abord », c'est aussi un argument de vente.
5. **Une communauté ou une bibliothèque publique hébergée par Bibi** fait de lui un hébergeur au sens
   du DSA (signalement des contenus illicites, etc.). À prévoir avant d'ouvrir la publication par
   les clients (P12, P21).

---

## 3. État de l'art vérifié

### 3.1 Duolingo : le rituel quotidien industrialisé

- **Échelle (T2 2026, publié le 10 août 2026)** : 58,7 M d'utilisateurs actifs par jour (+23 %),
  140,6 M par mois (+10 %), soit un rapport jour/mois d'environ 42 % ; taux de retour le lendemain
  des utilisateurs actifs (CURR) **84 %**, record ; 12,7 M d'abonnés payants (+17 %) `[secondaire,
  chiffres de la lettre aux actionnaires]`.
- **La série (streak)** : selon Duolingo, un apprenant qui atteint 7 jours de série a 3,6 fois plus
  de chances de finir son cours ; un ancien billet donnait 2,4 fois plus de chances de revenir le
  lendemain `[secondaire, chiffres de l'entreprise, corrélation et non causalité]`. Test « Streak
  Wager » (billet du 10 mai 2017) : **+14 % de rétention à J7** ; « Weekend Amulet » : +4 % de retour
  une semaine plus tard, -5 % de séries perdues ; l'usage chute de 5 à 10 % le week-end `[vérifié]`.
- **Plus de 600 expériences sur la série en 4 ans** ; une expérience qui rendait la série plus facile
  à prolonger n'a pas augmenté l'usage quotidien `[secondaire, podcast de Lenny]`.
- **Campagne « Streak Revival » de juin 2026** : 15,4 M d'apprenants ont restauré leur plus longue
  série en faisant 3 leçons, dont près de 8 M sans série active `[secondaire]`.
- **Relance de croissance 2018-2022** (Jorge Mazal, ancien directeur produit) : classements
  hebdomadaires, notifications retravaillées, optimisation de la série ; usage quotidien multiplié
  par 4,5 en quatre ans `[vérifié, Lenny's Newsletter]`.
- **Mascotte** : la « mort » de Duo en février 2025 a produit environ 169 000 mentions en deux
  semaines et +38 % de téléchargements Android le lendemain selon des mesures tierces, mais aussi
  des critiques `[secondaire]`.

**Ce que boby en retient** : un rituel court, quotidien, ancré sur un moment existant, avec un
progrès visible, est le moteur le plus puissant connu. **Ce que boby n'en retient pas** : la peur de
perdre la série, la mascotte qui culpabilise, la relance agressive. Duolingo est une app grand public
avec des mineurs ; boby est un outil de travail : l'équivalent sain est le **rituel de travail**
(briefing du matin, bilan du soir), pas la série punitive.

### 3.2 Superhuman : mesurer le « très déçu » et soigner le premier contact

- **Moteur d'adéquation produit-marché** : demander « que ressentiriez-vous si vous ne pouviez plus
  utiliser le produit ? ». Seuil de Sean Ellis : plus de 40 % de « très déçu ». Superhuman est parti
  de 22 % et a atteint 58 % en quelques trimestres en se concentrant sur les plus enthousiastes
  `[secondaire, First Round Review]`.
- **Onboarding** : cinq ans d'onboarding humain individuel (appel de 30 minutes), puis trois ans de
  travail pour le rendre entièrement autonome dans le produit `[secondaire, First Round Review]`.

**Pour boby** : onboarding humain pour les pilotes (cohérent avec le plan : 10 design partners), puis
transfert de ce qui marche dans l'assistant guidé (spec 014) ; la question « très déçu » devient le
KPI de fidélité principal.

### 3.3 Linear : la finition et la vitesse comme plaisir

- Linear met la qualité comme premier principe (« Quality is our first principle »), peu d'A/B tests,
  une méthode publique, une interface rapide pilotée au clavier ; ses premiers utilisateurs l'aimaient
  parce qu'il était « sleek, built-for-them and fast » `[secondaire]`.
- Raycast (lanceur au clavier, boutique d'extensions) suit la même école `[non vérifié ce jour]`.

**Pour boby** : la vitesse perçue (réponse sous 100 ms, palette de commandes) est un plaisir en soi
pour les profils techniques, première vague de clients.

### 3.4 Arc : adoré, pas indispensable

- The Browser Company a arrêté le développement d'Arc en mai 2025 pour se concentrer sur Dia ; Arc
  avait « quelques millions » d'utilisateurs et une croissance ralentie ; Atlassian a racheté la
  société pour environ 610 M$ (annonce en septembre 2025) `[secondaire, dates divergentes selon les
  sources]`.

**Pour boby** : le charme ne suffit pas. Le fun doit se greffer sur une tâche que le client fait de
toute façon chaque jour.

### 3.5 Granola : le « wow » sur le vrai travail

- Série C de 125 M$ à 1,5 Md$ de valorisation en mars 2026, revenu multiplié par 2,5 en peu de mois,
  adoption par le bas dans des entreprises comme Cursor et Gusto ; lancement d'espaces d'équipe et
  d'un serveur MCP en 2026 `[secondaire]`.
- Le principe connu du produit : il améliore les notes que l'utilisateur prend lui-même pendant sa
  propre réunion, donc la valeur apparaît dès la première utilisation `[non vérifié ce jour]`.

**Pour boby** : le premier lancement doit traiter une tâche réelle du client, pas une démo.

### 3.6 Notion : les modèles comme acquisition et communauté

- La galerie de modèles est devenue une « Marketplace » ; Notion prend 10 % + 0,40 $ par vente,
  vendeurs admis sur liste d'attente `[secondaire]`.

**Pour boby** : une bibliothèque de « recettes métiers » (modèles de tâches gouvernées), d'abord
écrites par Bibi, puis par les clients.

### 3.7 Spotify Wrapped : le bilan qu'on a envie de montrer

- Édition 2025 : plus de 200 M d'utilisateurs engagés en 24 heures (contre 62 heures l'année
  précédente) et plus de 500 M de partages le premier jour (+41 %) ; l'édition 2024, critiquée pour
  son manque de statistiques et son podcast IA, a été corrigée en 2025 en revenant aux vrais chiffres
  `[secondaire, chiffres de Spotify relayés par TechCrunch]`.

**Pour boby** : un relevé mensuel et un bilan annuel, avec de vrais chiffres, que le client a envie
de montrer à son associé ou sur LinkedIn.

### 3.8 Dropbox : le parrainage bilatéral

- 500 Mo offerts au parrain et au filleul ; environ 100 000 à 4 M d'utilisateurs en 15 mois
  (2008-2009), chiffre très repris mais peu sourcé à la base `[secondaire]`.

**Pour boby** : un mois offert des deux côtés, simple, sans pression.

### 3.9 Personnalité, ton et mascotte : ce que 2025-2026 a appris

- **Flatterie** : OpenAI a retiré le 28-29 avril 2025 une mise à jour de GPT-4o devenue flagorneuse,
  parce qu'elle avait trop pesé les signaux de satisfaction immédiate (pouces levés) ; l'entreprise
  a annoncé pondérer la satisfaction de long terme et ajouter des réglages de personnalité
  `[vérifié, billet OpenAI du 2 mai 2025]`.
- **Mascotte** : Microsoft a lancé Mico (octobre 2025), avatar animé de Copilot, **désactivable**,
  qui réagit sans interrompre ; Clippy n'y est plus qu'un clin d'œil caché ; l'assistant est décrit
  comme « empathique, pas flagorneur », capable de contredire `[secondaire]`.
- **Attachement** : études OpenAI et MIT Media Lab (mars 2025) : un usage quotidien intensif est
  corrélé à plus de solitude et de dépendance, surtout chez ceux qui voient l'IA comme une amie ;
  effets moindres avec une voix au ton neutre ; corrélation et non causalité `[secondaire]`.

**Pour boby** : une personnalité compétente et chaleureuse, choisie par le client, qui sait dire non ;
une mascotte qui sert d'indicateur d'état, désactivable ; aucun registre affectif.

### 3.10 Jeux vidéo : progression et « juice »

Pratique générale du jeu vidéo `[non vérifié ce jour, pas de chiffre public fiable trouvé]` : boucle
centrale courte et satisfaisante, retours immédiats (son, animation, vibration : le « juice »),
progression qui débloque de nouvelles capacités, difficulté qui suit le joueur. **Pour boby** : la
progression la plus honnête est celle qui débloque un vrai pouvoir (plus d'autonomie, plus de
routines) et non des points.

### 3.11 Repères chiffrés de rétention

- Amplitude (rapport 2025, plus de 2 600 entreprises) : faire revenir 7 % d'une cohorte à J7 place un
  produit dans le quart supérieur, tous secteurs confondus ; en SaaS B2B, la rétention au mois 1 est
  inférieure de 33 % à la moyenne tous secteurs `[secondaire]`.
- Seuil de Sean Ellis : plus de 40 % de « très déçu » (§3.2).
- Duolingo : 84 % de retour le lendemain chez ses actifs, environ 42 % de rapport jour/mois (§3.1).

**Pour boby** : un outil de travail se mesure en **jours ouvrés avec une tâche acceptée**, pas en
ouvertures d'application ; les cibles proposées sont au §6.

---

## 4. Propositions pour boby

Chaque proposition indique : ce que voit le client, pourquoi il revient, l'effort (S = jours,
M = 1 à 3 semaines, L = plus), comment mesurer, le risque et le garde-fou. Les dépendances au plan
v3 (specs 010, 011, 014, 016, 018) sont signalées. Rien ici ne passe avant le Parcours Gouverné et
les gates de sécurité du plan : ce sont des couches d'expérience posées dessus.

### 4.A Fidéliser par la valeur

**P1. Premier lancement « wow en 10 minutes »** (spec 014)
- *Ce que voit le client* : trois questions (votre métier, l'IA que vous payez déjà, une corvée de la
  semaine : relancer des devis, renommer 300 photos, résumer des e-mails). boby ajoute son IA (spec
  010), fait la corvée sous ses yeux, montre le résultat, le coût réel, le temps estimé gagné et la
  ligne de journal. Une petite célébration.
- *Pourquoi il revient* : il a vu boby faire son travail à lui, pas une démo.
- *Effort* : M. *Mesure* : délai jusqu'à la première tâche acceptée (cible < 10 min profil technique,
  < 30 min non-dev), part des installations avec une tâche acceptée le jour même, retour à J1.
- *Risque* : promettre ce que boby ne sait pas encore faire. *Garde-fou* : corvées proposées
  uniquement parmi les recettes testées ; données d'exemple étiquetées comme telles ; coût réel
  affiché.

**P2. « Ma journée » : le briefing du matin**
- *Ce que voit le client* : à l'heure qu'il choisit, une page lisible en 60 secondes : ce que boby a
  fait depuis hier (routines, résultats), ce qui attend son approbation, trois suggestions, le budget
  du jour. Lecture vocale en option. Version téléphone (PWA déjà en place).
- *Pourquoi il revient* : déclencheur Fogg ancré sur un moment existant (le café) ; il ouvre boby
  pour savoir, pas par obligation.
- *Effort* : M. *Mesure* : part des jours ouvrés où « Ma journée » est ouverte, actions lancées
  depuis la page, rapport usage hebdomadaire / mensuel.
- *Risque* : devenir une notification de plus. *Garde-fou* : **une seule** notification par jour
  maximum, horaire choisi, rien le week-end ni en congé par défaut, coupable en un geste.

**P3. Compteur de temps gagné honnête** (spec 018)
- *Ce que voit le client* : pour chaque tâche acceptée, « environ 25 à 40 min gagnées », cumul de la
  semaine et du mois, mis en regard du coût IA (« 12 h gagnées pour 18 € d'IA »). Un bouton
  « montrer le calcul » : durée manuelle déclarée par le client ou issue d'un barème par type de
  tâche, moins le temps qu'il a passé à relire.
- *Pourquoi il revient* : fierté et preuve ; c'est aussi l'argument du renouvellement auprès du
  décideur.
- *Effort* : S pour la version déclarative, M avec étalonnage. *Mesure* : rétention J30 des clients
  qui consultent le compteur ; NPS.
- *Risque* : chiffre gonflé = pratique trompeuse s'il est repris en marketing. *Garde-fou* :
  fourchette basse mise en avant, méthode visible, valeurs modifiables par le client, aucun chiffre
  agrégé publié sans protocole (spec 018).

**P4. Approbation en un geste, agréable** (spec 011, push mobile existant)
- *Ce que voit le client* : une notification claire (« envoyer ce devis à M. Durand, 1 240 € »),
  l'aperçu exact de l'effet, un geste pour approuver ou refuser, une vibration et une animation
  courte, puis « c'est parti » avec le résultat quelques secondes plus tard.
- *Pourquoi il revient* : c'est le moment de contrôle et de plaisir propre à boby ; le client se
  sent aux commandes.
- *Effort* : M. *Mesure* : délai médian d'approbation, part des approbations faites depuis le
  téléphone, taux de refus.
- *Risque* : l'approbation devient réflexe (fatigue d'approbation) et le fun affaiblit la sécurité.
  *Garde-fou* : regroupement des demandes semblables, résumé du risque en une ligne, pas de « tout
  approuver » pour les effets sensibles (envoi, paiement, publication), expiration conservée.

**P5. Célébrations proportionnées**
- *Ce que voit le client* : une animation et un son discrets pour les vraies premières fois :
  première tâche acceptée, première routine de nuit réussie, 10 h gagnées, premier mois. Trois
  réglages : sobre, normal, festif.
- *Pourquoi il revient* : le « Shine » de Fogg ancre l'habitude.
- *Effort* : S. *Mesure* : test A/B sur la rétention à J7 (et non sur les clics).
- *Risque* : infantiliser des professionnels, célébrer une dépense. *Garde-fou* : jamais de
  célébration liée à un achat ou à une consommation de crédits ; réglage sobre par défaut pour les
  comptes d'équipe.

**P6. Échelle de confiance : l'autonomie se débloque par preuves** (specs 007, 011)
- *Ce que voit le client* : un niveau par type de tâche, par exemple « Assisté → Routine de jour →
  Routine de nuit sous budget ». Après N tâches acceptées sans incident, boby **propose** le palier
  suivant en montrant les preuves (taux d'acceptation, coût moyen, journal).
- *Pourquoi il revient* : la progression de jeu vidéo, mais la récompense est un vrai pouvoir ; plus
  boby travaille seul, plus il est indispensable.
- *Effort* : M/L. *Mesure* : part des clients avec au moins une routine non assistée à J30 ;
  corrélation avec le non-renouvellement.
- *Risque* : pousser l'autonomie trop vite. *Garde-fou* : c'est toujours le client qui décide ; aucun
  passage automatique ; retour au palier inférieur en un geste ; les gates de sécurité restent hors
  de portée de cette mécanique.

**P7. Le Conseil visible** (spec 012)
- *Ce que voit le client* : quand deux IA travaillent ensemble, un fil lisible façon salle de
  réunion : Codex propose, Claude relit, verdict, corrections, coût de la relecture. Option « regarder
  en direct ».
- *Pourquoi il revient* : c'est distrayant, rassurant et introuvable chez les concurrents
  mono-fournisseur ; il apprend à connaître ses IA.
- *Effort* : M. *Mesure* : ouverture des fils, part des tâches relues acceptées, NPS des clients qui
  regardent.
- *Risque* : du théâtre (fausse délibération). *Garde-fou* : n'afficher que les échanges réels,
  journalisés ; afficher aussi le surcoût.

**P8. Personnalité au choix, sans flatterie**
- *Ce que voit le client* : à l'installation, trois tons (Sobre, Chaleureux, Taquin), tutoiement ou
  vouvoiement, prénom de l'assistant modifiable. boby annonce qu'il est une IA, signale ses doutes,
  contredit quand il faut.
- *Pourquoi il revient* : il se sent chez lui ; un assistant qui dit non quand il faut inspire
  confiance.
- *Effort* : S. *Mesure* : rétention par ton, signalements « boby m'a induit en erreur ».
- *Risque* : flagornerie, culpabilisation (« tu m'abandonnes ? »), attachement affectif ; AI Act art.
  50(1) et art. 5. *Garde-fou* : règles de ton écrites et testées dans les évaluations golden ;
  aucune phrase émotionnelle sur l'absence du client ; aucune optimisation sur les pouces levés à
  court terme (leçon GPT-4o).

**P9. Mascotte optionnelle qui sert d'indicateur**
- *Ce que voit le client* : un petit personnage abstrait dans un coin, dont l'état dit quelque chose :
  travaille, attend votre approbation, fier (tâche acceptée), bloqué (besoin d'aide). Désactivable.
- *Pourquoi il revient* : charme et information d'un coup d'œil.
- *Effort* : M (design). *Mesure* : part des clients qui la gardent à J30.
- *Risque* : Clippy (interruption), culpabilisation à la Duolingo. *Garde-fou* : elle n'interrompt
  jamais, ne parle pas sans qu'on clique, n'est jamais triste quand le client s'absente ; jamais
  utilisée pour vendre.

**P10. Relevé du mois et bilan de l'année, partageables**
- *Ce que voit le client* : chaque mois, une page « Mon mois avec boby » : tâches faites, temps gagné
  (fourchette), IA les plus utiles, plus belle réussite, coût ; en décembre, un bilan annuel façon
  Wrapped. Une version partageable sans aucun contenu client.
- *Pourquoi il revient* : souvenir, fierté, preuve pour le décideur ; et chaque partage est une
  publicité gratuite.
- *Effort* : M. *Mesure* : taux de partage, inscriptions issues des liens, rétention au mois suivant.
- *Risque* : fuite de données confidentielles. *Garde-fou* : généré localement, aperçu avant partage,
  aucun nom de client, de fichier ou de dossier, opt-in.

**P11. Parrainage bilatéral**
- *Ce que voit le client* : « offrez un mois, recevez un mois », un lien, un suivi simple. Programme
  prescripteurs séparé pour experts-comptables et intégrateurs.
- *Pourquoi il revient* : il est récompensé et a choisi son entourage professionnel.
- *Effort* : S/M. *Mesure* : part des nouveaux clients parrainés, coefficient viral, rétention des
  filleuls.
- *Risque* : avis récompensés non déclarés (liste noire de la directive 2005/29). *Garde-fou* :
  récompense liée à l'abonnement du filleul, jamais à un avis ; mention « parrainé » sur tout
  contenu public.

**P12. Bibliothèque de recettes métiers**
- *Ce que voit le client* : des modèles de tâches gouvernées par métier (commerçant : relances,
  devis ; infographiste : lots d'export ; développeur : revue de PR), lançables en un geste ; plus
  tard, publiés et notés par les clients.
- *Pourquoi il revient* : chaque semaine, une nouvelle chose que boby peut faire pour lui ; et ce
  qu'il a construit (ses recettes) reste chez boby.
- *Effort* : M, puis L pour la publication communautaire. *Mesure* : part des clients qui lancent une
  recette à J7, recettes créées par client.
- *Risque* : recette malveillante, statut d'hébergeur (DSA). *Garde-fou* : revue avant publication,
  exécution sous profil et courtier d'effets, procédure de signalement.

**P13. Vitesse et palette de commandes**
- *Ce que voit le client* : `Ctrl/Cmd + K` partout, tout faisable au clavier, réponses d'interface
  instantanées.
- *Pourquoi il revient* : le plaisir de l'outil bien fait (Linear).
- *Effort* : M. *Mesure* : usage de la palette, latence p95 de l'interface.
- *Risque* : aucun.

**P14. Voix**
- *Ce que voit le client* : « Ma journée » lue à voix haute, commandes vocales (« relance les devis
  de la semaine »), dictée (déjà livrée, spec 004).
- *Pourquoi il revient* : mains libres en voiture, en atelier, sur un chantier : utile à tous les
  métiers.
- *Effort* : M. *Mesure* : part des sessions vocales, tâches lancées à la voix.
- *Risque* : voix qui se fait passer pour un humain, attachement. *Garde-fou* : voix de synthèse
  annoncée comme telle, ton neutre par défaut, aucun clonage de voix d'un tiers.

**P15. « boby a remarqué » : surprises utiles**
- *Ce que voit le client* : une fois par semaine, une observation concrète : « vous faites cette tâche
  chaque lundi, je peux en faire une routine », « votre abonnement X sert peu, voici l'économie
  possible », « la relecture par Claude a évité 3 erreurs ce mois ».
- *Pourquoi il revient* : la bonne surprise d'un collègue attentif.
- *Effort* : S/M. *Mesure* : taux d'acceptation des suggestions.
- *Risque* : récompense variable manipulatrice. *Garde-fou* : fréquence fixe, contenu utile vérifiable,
  aucun tirage au sort, désactivable.

**P16. Personnalisation de l'espace et mémoire visible**
- *Ce que voit le client* : thèmes, sons, disposition du Command Center, nom et avatar de l'assistant ;
  une page « ce dont boby se souvient » (préférences, habitudes) lisible, modifiable, effaçable.
- *Pourquoi il revient* : c'est son outil ; plus il le règle, plus boby lui ressemble.
- *Effort* : S/M. *Mesure* : part des espaces personnalisés, rétention associée.
- *Risque* : données personnelles (RGPD). *Garde-fou* : mémoire stockée localement, transparente,
  effaçable en un geste.

**P17. Régularité hebdomadaire, douce et facultative**
- *Ce que voit le client* : s'il l'active, un compteur « 6 semaines d'affilée avec au moins une tâche
  utile », congés automatiquement neutralisés.
- *Pourquoi il revient* : le plaisir de la régularité, sans angoisse.
- *Effort* : S. *Mesure* : rétention à 4 semaines des clients qui l'activent comparée aux autres.
- *Risque* : c'est la « streak » visée par les lignes directrices mineurs et par le futur Digital
  Fairness Act. *Garde-fou* : désactivée par défaut, hebdomadaire et non quotidienne, aucun message de
  perte, rien à acheter pour la sauver, indisponible pour les moins de 18 ans.

**P18. Tableau de bord du décideur** (specs 011, 018)
- *Ce que voit le client* : pour le gérant ou le DSI, coût total par résultat accepté, temps gagné,
  par IA et par personne, export PDF pour l'expert-comptable.
- *Pourquoi il revient* : c'est ce qui fait signer le renouvellement annuel et ajouter des sièges.
- *Effort* : M. *Mesure* : taux de renouvellement, ajout de sièges.
- *Risque* : chiffres trompeurs, surveillance des salariés. *Garde-fou* : méthode et fourchettes
  affichées ; agrégats d'équipe par défaut ; informer les salariés (droit du travail, à confirmer).

**P19. Onboarding humain des pilotes et question « très déçu »**
- *Ce que voit le client* : un appel de 30 minutes avec Bibi pour installer, ajouter ses IA et lancer
  sa première recette ; à J14 et J30, une question : « que ressentiriez-vous sans boby ? ».
- *Pourquoi il revient* : il est accompagné, et ses réponses changent le produit.
- *Effort* : S (temps de Bibi, dans les 40 h du plan). *Mesure* : part de « très déçu » (cible
  ≥ 40 %), segmentée par métier.
- *Risque* : ne pas passer à l'échelle. *Garde-fou* : chaque appel nourrit l'assistant guidé (spec
  014), comme Superhuman.

**P20. Résiliation et export en un clic, affichés comme argument**
- *Ce que voit le client* : sur la page de prix et dans les réglages : « Résilier votre contrat » en
  un clic, « Renoncer au contrat ici » pendant le délai légal, « Partir avec tout » (journal, recettes,
  mémoire, export complet). Un e-mail avant chaque échéance annuelle.
- *Pourquoi il revient* : le client achète plus facilement ce qu'il peut quitter facilement ; il reste
  par choix.
- *Effort* : S. *Mesure* : taux d'achat après la page de prix, désabonnement, réabonnement.
- *Risque* : aucun ; c'est la conformité (L215-1-1, L221-21) appliquée à tous.

**P21. Communauté francophone**
- *Ce que voit le client* : un espace d'entraide, un atelier en direct par mois, une « recette du
  mois » présentée avec l'accord de son auteur.
- *Pourquoi il revient* : il apprend, il est reconnu, il appartient à un groupe.
- *Effort* : M (animation continue). *Mesure* : part des clients actifs dans la communauté et leur
  rétention.
- *Risque* : modération, données clients publiées par erreur, statut d'hébergeur. *Garde-fou* :
  règles de publication, outil de signalement, relecture des cas présentés.

**P22. Pause plutôt que résiliation, proposée à égalité**
- *Ce que voit le client* : à côté (et non avant) du bouton « Résilier votre contrat », une option
  « mettre en pause 1 à 3 mois » (saisonniers, congés).
- *Pourquoi il revient* : il revient au lieu de partir définitivement.
- *Effort* : S. *Mesure* : part des pauses parmi les départs, taux de retour après pause.
- *Risque* : devenir un obstacle à la résiliation. *Garde-fou* : même écran, même poids visuel, la
  résiliation se fait en un clic sans passer par la pause.

### 4.B À éviter (dark patterns), même si « ça marche »

| # | Pratique | Pourquoi c'est tentant | Pourquoi c'est interdit ou dangereux |
|---|---|---|---|
| X1 | Résiliation cachée, en plusieurs étapes, par téléphone ou par courrier | Réduit le désabonnement à court terme | L215-1-1 (consommateurs, non-professionnels) ; DSA art. 25(3) en exemple ; Digital Fairness Act en préparation ; FTC c. Amazon 2,5 Md$ |
| X2 | Culpabilisation (« Non merci, je préfère perdre mon temps », mascotte triste) | Fait hésiter | Pratique agressive possible (directive 2005/29) ; manipulation au sens de l'AI Act si préjudice important ; ruine la confiance |
| X3 | Fausse urgence : compte à rebours, « offre réservée aux 50 premiers » inexacte | Accélère l'achat | Liste noire de la directive 2005/29 (fausse offre limitée) ; exemple type du bilan « digital fairness » de la Commission (3 oct. 2024) |
| X4 | Essai gratuit qui bascule en payant sans rappel, case de reconduction pré-cochée | Convertit plus | Reconduction encadrée (L215-1) ; cases pré-cochées pour paiements supplémentaires interdites (directive 2011/83, art. 22) ; cible du Digital Fairness Act |
| X5 | Série quotidienne punitive, menace de perte, achat pour sauver la série | Moteur de Duolingo | Visé par les lignes directrices mineurs (14 juill. 2025) et par le futur Digital Fairness Act ; hors sujet pour un outil de travail |
| X6 | Récompenses aléatoires (crédits IA tirés au sort, coffres) | Récompense variable très efficace | Assimilable aux « loot boxes » visées par les lignes directrices mineurs ; risque art. 5 AI Act si exploitation d'une vulnérabilité |
| X7 | Relances en boucle (notifications, e-mails « vous nous manquez ») | Fait revenir quelques clients | Sollicitations répétées non désirées (liste noire de la directive 2005/29) ; désinstallation |
| X8 | Temps gagné gonflé ou non vérifiable dans l'application ou la publicité | Flatteur, vend | Pratique commerciale trompeuse (L121-2), sanction L132-2 jusqu'à 10 % du CA, aggravée en ligne |
| X9 | Assistant flatteur, qui joue l'humain ou l'ami, qui cherche l'attachement | Augmente l'usage | AI Act art. 50(1) (se présenter comme IA) et art. 5 ; leçon GPT-4o ; risques documentés de dépendance |
| X10 | Faux avis, avis récompensés ou filtrés sans le dire | Améliore la page de vente | Liste noire de la directive 2005/29 depuis la directive Omnibus 2019/2161 |
| X11 | Asymétrie visuelle (« Accepter » en couleur, « Refuser » en gris minuscule), redemander un choix déjà refusé | Augmente les acceptations | Exemples cités par le DSA art. 25(3) ; RGPD pour le consentement à la télémétrie |
| X12 | Télémétrie cachée pour optimiser l'engagement, données prises en otage à la sortie | Pilotage fin, coût de départ élevé | Art. 82 loi Informatique et Libertés, RGPD (portabilité) ; contraire à la promesse « local d'abord » |

---

## 5. Charte de design loyal (à mettre dans `AGENTS.md` et dans la revue de PR)

Toute PR qui touche l'interface, les notifications, la facturation ou le ton de l'assistant répond
à ces sept questions dans sa description :

1. Bibi l'utiliserait-il lui-même, et la vie du client en est-elle meilleure ? (matrice d'Eyal)
2. Pourrait-on l'expliquer tel quel sur la page de vente ?
3. Quitter, refuser, désactiver est-il aussi simple qu'accepter ?
4. Un chiffre affiché au client est-il vérifiable par lui (méthode visible) ?
5. L'assistant reste-t-il une IA qui le dit, sans flatterie ni registre affectif ?
6. La fonction est-elle désactivée par défaut si c'est une notification, une série ou une
   récompense, et indisponible pour un compte de moins de 18 ans ?
7. La mesure associée respecte-t-elle la règle de télémétrie (anonyme et minimale, ou consentie) ?

Une réponse « non » bloque la PR comme un CRITICAL de la revue Codex.

---

## 6. Plan de mesure

**Unité de valeur** : le **jour ouvré avec au moins une tâche acceptée** (spec 018), pas l'ouverture
de l'application. Toutes les rétentions sont calculées en jours ouvrés, par cohorte d'installation.

| Indicateur | Définition | Cible indicative (hypothèse, à recaler sur les pilotes) |
|---|---|---|
| Activation J0 | Part des installations avec une tâche acceptée le jour même | ≥ 60 % (pilotes accompagnés) |
| Rétention J1 / J7 / J30 | Part de la cohorte avec une tâche acceptée au jour ouvré 1, 7, 30 | J7 ≥ 50 %, J30 ≥ 40 % pour un outil payant de travail |
| Usage habituel | Jours ouvrés avec tâche acceptée / jours ouvrés du mois | ≥ 50 % |
| « Très déçu » | Question de Sean Ellis à J14 et J30 | ≥ 40 % |
| NPS | Trimestriel, avec verbatim | Suivi de tendance |
| Autonomie | Part des clients avec au moins une routine non assistée à J30 | Croissante |
| Renouvellement | Renouvellement annuel, ajout de sièges | Suivi dès T2 |
| **Indicateurs de nuisance** | Notifications désactivées, usage hors heures de travail, délai moyen d'une résiliation (cible < 1 min), plaintes « m'a induit en erreur » | Doivent baisser ou rester bas : une hausse bloque l'expérience qui l'a causée |

Règles : jamais d'optimisation sur un signal de satisfaction immédiat seul (leçon GPT-4o) ; tout
test A/B sur une mécanique d'engagement mesure aussi les indicateurs de nuisance ; télémétrie
anonyme et agrégée par défaut, détail seulement avec consentement ; les clients en profil Local ou
Souverain peuvent tout couper sans perdre de fonction.

---

## 7. Ordre de réalisation proposé (dans le cadre du plan v3)

1. **Avant le GO-pilote (S3-S9), quasi gratuit** : P20 (résiliation, rétractation, export), P8 (ton
   et règles anti-flagornerie dans les évaluations), charte §5, définitions §6 dans la spec 018.
2. **Avec l'assistant guidé (spec 014, S7-S9)** : P1 (wow en 10 minutes), P5 (célébrations), P19
   (onboarding humain des pilotes).
3. **Pendant les pilotes (S9-S13)** : P2 (Ma journée), P3 (temps gagné), P4 (approbation agréable),
   P7 (Conseil visible), P13 (palette), P12 version Bibi.
4. **Trimestre 2** : P6 (échelle de confiance, après GO-autonome), P10 (relevé, bilan), P11
   (parrainage), P15, P16, P18, P14, P9, P22.
5. **Trimestre 3 et après** : P12 communautaire, P21 (avec procédure DSA d'hébergeur), P17 si les
   pilotes la demandent.

---

## 8. Sources (consultées le 13 octobre 2026)

**Droit**
- DSA art. 25, texte : https://www.springlex.eu/en/packages/dsa/dsa-regulation/article-25/ (JO L 277 du 27/10/2022)
- DSA art. 25, absence de lignes directrices au titre du §3 (juill. 2025) : https://www.osborneclarke.com/insights/digital-fairness-act-unpacked-dark-patterns
- Lignes directrices mineurs DSA art. 28 (14 juill. 2025) : https://digital-strategy.ec.europa.eu/en/library/commission-publishes-guidelines-protection-minors
- Digital Fairness Act, McGrath « avant la fin de l'année » (15 mai 2026) : https://www.privacylaws.com/news/eu-proposal-on-digital-fairness-act-expected-by-the-end-of-2026/
- Digital Fairness Act, consultation : https://digital-strategy.ec.europa.eu/en/consultations/commission-launches-open-consultation-forthcoming-digital-fairness-act
- Digital Fairness Act, fiche (modifiée le 1er févr. 2026) : https://en.wikipedia.org/wiki/Digital_Fairness_Act
- Digital Fairness Act, calendrier et périmètre : https://digitalfairnessact.com/what-is-the-digital-fairness-act ; https://theeuropeanpost.eu/research-analysis/digital-fairness-act-targets-dark-patterns-before-2027/
- Bilan « digital fairness » (fitness check, 3 oct. 2024) : https://technologyquotient.freshfields.com/post/102jpiy/digital-fairness-fitness-checkpart-i-dark-patterns ; https://arthurcox.com/knowledge/eu-digital-fairness-fitness-check-shines-light-on-deceptive-patterns
- AI Act art. 5, texte : https://artificialintelligenceact.eu/article/5/
- AI Act, lignes directrices pratiques interdites (4 févr. 2025) : https://www.insideprivacy.com/artificial-intelligence/european-commission-guidelines-on-prohibited-ai-practices-under-the-eu-artificial-intelligence-act/ ; https://www.arthurcox.com/knowledge/the-eu-commission-guidelines-on-prohibited-ai-practices/
- AI Act art. 50 et omnibus : https://www.houthoff.com/insights/news/ai-act-transparency-obligations-and-the-ai-omnibus-regulation/ ; https://www.cobalt.legal/news-cases/digital-omnibus-on-ai/ ; https://datamatters.sidley.com/2026/06/22/eu-lawmakers-reach-provisional-agreement-to-delay-key-eu-ai-act-obligations/
- Résiliation en ligne L215-1-1 : https://www.seban-associes.avocat.fr/la-resiliation-des-contrats-conclus-par-voie-electronique-en-trois-clics/ ; https://blog.landot-avocats.net/2023/06/05/vous-gerez-un-service-ou-le-droit-de-la-consommation-sapplique-avec-souscription-en-ligne-dun-contrat-alors-il-faut-sadapter-au-nouveau-decret-relatif-aux-modalites-techniques-de-resiliation/ ; https://www.inc-conso.fr/content/vous-pouvez-resilier-votre-contrat-dabonnement-en-quelques-clics ; https://www.dalloz-actualite.fr/document/decr-n-2023-417-31-mai-2023-jo-1er-juin
- Fonction de rétractation (ordonnance 2026-2, décret 2026-3, 19 juin 2026) : https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000053310552 ; https://hlc.com/fr/publications/transposition-under-french-law-of-the-eu-mandatory-withdrawal-button-for-online-sales ; https://www.entreprises.cci-paris-idf.fr/actualites/e-commerce-et-droit-de-retractation-une-nouvelle-obligation-pour-les-professionnels ; https://www.hoganlovells.com/en/publications/eu-consumer-protection-law-update-new-mandatory-withdrawal-button-what-online-traders-need-to-know
- Sanctions L132-2 et loi 2024-420 : https://hlc.com/fr/publications/misleading-commercial-practices-a-stricter-legal-framework-increased-controls-and-best-practices
- Loi moins de 15 ans (adoptée le 21 juill. 2026) : https://www.parismatch.be/actualites/2026/07/22/france-le-parlement-interdit-les-reseaux-sociaux-aux-moins-de-15-ans-premiere-en-europe-AX4MAO2L5BCIJDCRVHZKWLQRWU/ ; https://selectra.info/telecom/actualites/marche/reseaux-sociaux-interdits-moins-15-ans-france-loi-adoptee
- CNIL, mesure d'audience exemptée (mise à jour 4 juill. 2025) : https://www.cnil.fr/fr/cookies-solutions-pour-les-outils-de-mesure-daudience
- FTC c. Amazon, accord du 25 sept. 2025 : https://www.mediapost.com/publications/article/409399/amazon-settles-dark-patterns-charges-for-25-bi.html
- Californie SB 243 (13 oct. 2025) : https://techcrunch.com/2025/10/13/california-becomes-first-state-to-regulate-ai-companion-chatbots/ ; https://www.skadden.com/insights/publications/2025/10/new-california-companion-chatbot-law

**Produits et comportement**
- Duolingo T2 2026 (10 août 2026) : https://pulse2.com/duolingo-daily-active-users-reach-58-7-million-as-retention-hits-record-84-and-social-accounts-top-1-billion-organic-impressions/ ; https://quartr.com/events/duolingo-inc-duol-q2-2026_3P0xhIR9
- Duolingo, Streak Wager et Weekend Amulet (10 mai 2017) : https://blog.duolingo.com/how-streaks-keep-duolingo-learners-committed-to-their-language-goals
- Duolingo, série et habitude : https://blog.duolingo.com/how-duolingo-streak-builds-habit ; https://blog.duolingo.com/improving-the-streak
- Duolingo, 600 expériences sur la série : https://www.recall.it/summary/lennys-podcast/behind-the-product-duolingo-streaks-or-jackson-shuttleworth-group-pm-retention-team
- Jorge Mazal, relance de croissance : https://www.lennysnewsletter.com/p/how-duolingo-reignited-user-growth
- Duolingo, mort de Duo (févr. 2025) : https://www.meltwater.com/en/blog/duolingo-dead-mascot-campaign ; https://npr.org/2025/02/26/nx-s1-5309785/duolingo-owl-mascot-lives
- Superhuman, moteur PMF : https://review.firstround.com/how-superhuman-built-an-engine-to-find-product-market-fit/
- Superhuman, onboarding humain puis autonome : https://review.firstround.com/inside-superhumans-onboarding-strategy-from-human-led-to-self-serve/
- Linear : https://www.antoinebuteau.com/lessons-from-karri-saarinen-of-linear.md ; https://morganperry.substack.com/p/devtools-brew-62-building-linear
- Arc et Atlassian : https://alternativeto.net/news/2025/9/atlassian-acquires-the-browser-company-creator-of-the-arc-and-dia-ai-powered-browsers ; https://nextword.substack.com/p/why-is-atlassian-buying-a-browser
- Granola série C (mars 2026) : https://sifted.eu/articles/ai-notetaking-startup-granola-hits-unicorn-status ; https://www.implicator.ai/granola-raises-125-million-at-1-5-billion-valuation-for-ai-notetaker.md
- Notion Marketplace : https://notion-creators.beehiiv.com/p/everything-you-need-to-know-about-marketplace
- Spotify Wrapped 2025 (4 déc. 2025) : https://techcrunch.com/2025/12/04/spotify-says-wrapped-2025-is-its-biggest-yet-with-200m-users-in-its-first-day
- Dropbox parrainage : https://www.referralsaasquatch.com/dropbox-customer-referral-program-by-the-numbers
- OpenAI, flagornerie GPT-4o (2 mai 2025) : https://openai.com/index/expanding-on-sycophancy/ ; https://techcrunch.com/2025/04/29/openai-explains-why-chatgpt-became-too-sycophantic
- Microsoft Mico (oct. 2025) : https://www.bleepingcomputer.com/news/microsoft/meet-the-new-clippy-microsoft-unveils-copilots-mico-avatar ; https://betanews.com/2025/10/24/microsoft-reincarnates-clippy-for-the-ai-age-with-copilot-mico/
- OpenAI et MIT, usage affectif (mars 2025) : https://www.media.mit.edu/articles/chatgpt-may-be-making-us-lonelier/
- BJ Fogg, B = MAP et Shine : https://www.thebehavioralscientist.com/?p=3058 ; https://shortform.com/summary/tiny-habits-summary-bj-fogg
- Nir Eyal, Hooked et matrice de manipulation : https://www.goodreads.com/author_blog_posts/15591527-how-to-build-a-habit-forming-product-ethically-the-drug-dealer-test ; https://idealgas.substack.com/p/the-manipulation-matrix
- Amplitude, repères de rétention : https://www.amplitude.com/blog/7-percent-retention-rule ; https://amplitude.com/benchmarks/technology-b2b-saas

**Contexte boby** : `~/boby-wip-plan-v3-20261013/plan-v3/PLAN_ATTAQUE_BOBY_2026-2027.md` (§1, §4, §11) et
`~/boby-wip-plan-v3-20261013/ETUDE_LOGICIEL_ET_MOBILE_2026-10-13.md` (§1), lus le 13 octobre 2026.
