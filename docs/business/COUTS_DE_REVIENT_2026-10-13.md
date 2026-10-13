# Coûts de revient de boby : base de fixation des prix

Date : 13 octobre 2026. Montants en euros **HT** sauf mention contraire. Conversion retenue : **1 $ = 0,86 €** (hypothèse H0). Les sources sont listées en fin de document (consultées le 13 oct. 2026). Toute valeur sans source est marquée **[H]** (hypothèse) et numérotée.

## Résumé (chiffres clés)

1. **Coûts fixes éditeur : environ 540 €/mois** (scénario central, hors outillage IA de développement), fourchette 300 à 990 €/mois ; **740 €/mois** avec l'outillage IA de développement (fourchette haute 1 440 €).
2. **L'infra pure reste loin du plafond** : 15 à 145 €/mois (central 57 €) ; ce qui pèse, c'est le juridique amorti (250 €), la comptabilité (100 €) et l'assurance (40 €).
3. **Coût variable hors support : moins de 0,25 € par client et par mois** (relais push et Telegram gratuits côté fournisseurs, sauvegarde chiffrée R2 à 0,015 $/Go). Les frais Stripe ajoutent 1,28 € (Pro) à 2,55 € (Équipe 3 sièges).
4. **Le support est le seul vrai coût variable** : à 60 €/h, chaque minute mensuelle coûte 1 € par client. Scénario central : 15 min/mois en Pro, 15 min + 7,5 min/siège en Équipe.
5. **Pro à 39 € : marge contributive 57 %** (22,42 €) au scénario central ; 83 % si le support tombe à 5 min, 19 % s'il monte à 30 min (non-dev mal accompagné).
6. **Équipe à 29 €/siège, 3 sièges : marge 53 %** (46,25 €) ; 65 % à 10 sièges.
7. **Prix minimum pour 70 % de marge (central)** : Pro **57 €/mois** ; Équipe **47 €/siège à 3 sièges** (34 € à 10 sièges). Alternative recommandée : Pro 39 € **avec onboarding facturé à part** (support ramené à 10 min, marge 70,3 %) et Équipe **socle 49 €/équipe + 29 €/siège** (69 % à 3 sièges, 70 % à 10).
8. **Seuil de rentabilité (fixes centraux 740 €)** : **34 clients Pro** ou **17 équipes de 3 sièges** ; avec une rémunération fondateur de 3 500 €/mois [H] : **190 Pro** ou **92 équipes**.
9. **Local sur devis** : trois configurations, de **9 000 à 14 000 € HT** (Mac Studio M5 Ultra), **22 000 à 33 000 €** (station 1× RTX PRO 6000 96 Go, config mesurée en interne sur Qwen3.8-27B), **39 000 à 55 000 €** (serveur 2× RTX PRO 6000), maintenance 3 000 à 6 500 €/an.
10. **Hypothèses les plus fragiles** : minutes de support réelles (non mesurées), coût d'un utilisateur Gratuit et ratio Gratuit/payant, prime RC pro pour un logiciel agentique, honoraires d'avocat, volatilité des prix GPU (RTX 5090 à 6 600 € le 9 oct. 2026, +1 100 € en 26 jours).

---

## 1. Coûts fixes mensuels de l'éditeur

Trois colonnes : **Bas** (strict minimum), **Central** (recommandé pour 10 à 300 clients), **Haut** (prudent).

### 1.1 Serveurs et services en ligne

| Poste | Bas | Central | Haut | Base de calcul |
|---|---:|---:|---:|---|
| VPS services éditeur (relais de notifications, API de licences, mises à jour, site dynamique) | 10,40 | 10,40 | 19,96 | OVHcloud VPS-3 (6 vCores, 12 Go) « à partir de » 10,40 € ; Haut = VPS-4 (8 vCores, 24 Go) 19,96 € [S1] |
| VPS staging séparé | 3,81 | 3,81 | 7,21 | VPS-1 3,81 € / VPS-2 7,21 € [S1] |
| Sauvegarde de l'infra éditeur | 1 | 3 | 10 | [H1] snapshots + copie R2 |
| Cloudflare (DNS, Tunnel, Workers) | 0 | 4,30 | 21,50 | Workers Paid 5 $/mois, 10 M requêtes incluses [S2] ; Haut = + 20 $ de plan de zone [H2] |
| Gestion des clés de licence | 0 | 20,64 | 42,14 | Keygen Weekender 24 $ (500 utilisateurs actifs), Startup 49 $ (2 500) [S3] ; Bas = auto-hébergé [H3] |
| microVM d'exécution isolée (profil Résidence UE, décision 13) | 0 | 15 | 30 | Estimation du plan §10, sans devis [H4] |
| E-mail transactionnel + supervision | 0 | 0 | 15 | [H5] offres gratuites au démarrage |
| Stockage des mises à jour signées (R2) | inclus | inclus | inclus | 10 Go gratuits, sortie de données gratuite [S4] |
| **Sous-total infra** | **15,2** | **57,1** | **145,8** | **Plafond 300 € respecté dans les 3 scénarios** |

Note : si le VPS de production actuel (12 vCPU, 48 Go) reste à la charge de l'éditeur, ajouter son prix réel ; il est surdimensionné pour les seuls services éditeur. Les hausses 2026 (OVHcloud jusqu'à +45 % au 1er avril, Hetzner deux hausses en avril et juin, CPX22 de 7,99 à 19,49 €) montrent que ces prix ne sont pas stables [S5][S6].

### 1.2 Outils

| Poste | Bas | Central | Haut | Base de calcul |
|---|---:|---:|---:|---|
| GitHub Team (dépôt privé) | 3,44 | 6,88 | 31,88 | 4 $/utilisateur/mois « pour les 12 premiers mois », 3 000 min d'Actions incluses [S7] ; Central = 2 sièges (suppléant, décision 18) ; Haut = + 25 € de minutes macOS (10× le tarif Linux, 0,062 à 0,08 $/min) [S8] |
| Apple Developer Program (signature, notarisation macOS, APNs) | 8,25 | 8,25 | 8,25 | 99 €/an [H6] (99 $ aux États-Unis, 99 € historique UE [S9], à confirmer) |
| Signature Windows (Azure Artifact Signing Basic) | 0 | 8,59 | 8,59 | 9,99 $/mois, 5 000 signatures [S10] ; 0 si Windows hors périmètre (question g) |
| Noms de domaine (.com + .fr + 1 défensif) | 1,80 | 3 | 5 | .com 13,49 € HT/an et .fr 7,79 € HT/an au renouvellement chez OVHcloud [S11] |
| E-mail professionnel | 6,80 | 13,60 | 16,20 | Google Workspace Starter 6,80 €/utilisateur (annuel) ou 8,10 € (mensuel) [S12] |
| Outil de support (boîte partagée, tickets) | 0 | 0 | 20 | [H7] |
| **Sous-total outils** | **20,3** | **40,3** | **89,9** | |

### 1.3 Entreprise

| Poste | Bas | Central | Haut | Base de calcul |
|---|---:|---:|---:|---|
| Expert-comptable en ligne (SASU) | 70 | 100 | 150 | Fourchette 70 à 150 €/mois en ligne [S13] ; Dougs « Sérénité » cité à 99 € HT [S14] |
| Assurance RC pro (+ cyber) | 15 | 40 | 80 | Hiscox 175 à 275 €/an pour un consultant informatique [S15] ; Central et Haut relevés [H8] car un logiciel agentique qui agit sur le poste du client est un risque supérieur ; vérifier l'exclusion « code généré par IA » signalée par certains contrats [S16] |
| Juriste (CLUF, CGV, DPA, accord de pilote, note CGU), amorti 24 mois | 166,67 | 250 | 416,67 | 4 000 / 6 000 / 10 000 € [H9], soit 5 à 12 jours à 500-950 €/jour (taux affichés par des avocats IT) [S17] |
| Marque (INPI, EUIPO), amortie 24 mois | 7,92 | 43,33 | 62,50 | INPI 1 classe 190 €, EUIPO 1 classe 850 € [H10] (tarifs officiels à vérifier) |
| Banque pro | 9 | 11 | 49 | Qonto Basic 9 € (annuel) / 11 € (mensuel), Essential 49 € [S18] |
| **Sous-total entreprise** | **268,6** | **444,3** | **758,2** | |

### 1.4 Totaux

| | Bas | Central | Haut |
|---|---:|---:|---:|
| **Fixes hors outillage IA de développement** | **304** | **542** | **994** |
| Outillage IA de développement (abonnements du groupe de travail) | 0 | 200 | 450 |
| **Fixes complets hors rémunération** | **304** | **742** | **1 444** |
| Rémunération fondateur (option) | | + 3 500 | |

[H11] Outillage IA : ordre de grandeur, les montants réels sont dans le tableau de trésorerie de Bibi.
[H12] Rémunération : 3 500 €/mois de coût total, soit environ 2 000 € net en SASU (ratio à valider avec le comptable). Le temps de support compté plus bas étant du temps fondateur, le seuil « avec rémunération » est prudent (léger double compte).

---

## 2. Coût variable par client et par mois

### 2.1 Hypothèses de calcul

- **Coût horaire du support : 60 €/h, soit 1 €/minute** [H13]. Base : TJM moyen d'un développeur freelance de 3 à 7 ans en 2026, 435 €/jour, soit 62 €/h sur 7 h [S19]. C'est un coût d'opportunité (ou le prix d'un support sous-traité), pas un salaire.
- **Minutes de support** [H14] : 0,5 ticket par utilisateur et par mois (fourchette publiée 0,3 à 1,2 [S20]) × 20 min par ticket = 10 min, plus l'onboarding (60 min) amorti sur 12 mois = 5 min. **Pro central = 15 min**. Équipe : 15 min par compte (responsable, export d'audit, budgets) + 7,5 min par siège. Scénarios : optimiste 5 min, pessimiste 30 min (non-dev, produit jeune).
- **Relais push** : APNs (inclus dans le programme Apple) et FCM sans coût par message [H15] ; **Telegram Bot API gratuite**, environ 30 messages/s, payant seulement au-delà (0,1 Star par message, réservé aux bots à plus de 100 000 utilisateurs actifs) [S21]. Coût marginal estimé 0,05 €/client (part de Workers au-delà des 10 M requêtes incluses) [H16].
- **Sauvegarde chiffrée** : R2 Standard 0,015 $/Go-mois, opérations d'écriture 4,50 $/million, sortie gratuite [S4]. Hypothèse 5 Go par client Pro avec versions (0,07 €) et 5 Go par siège Équipe [H17]. Arrondi 0,10 €.
- **Licences et mises à jour** : 24 $/500 utilisateurs = 0,04 €/client [S3] ; téléchargements sans frais de sortie [S4]. Arrondi 0,05 €.
- **Paiement (Stripe France)** : cartes standard EEE 1,5 % + 0,25 €, cartes premium EEE 2,8 % + 0,25 €, prélèvement SEPA 0,35 €, **Stripe Billing 0,7 %** du volume, Stripe Tax 0,5 %, litige 20 € [S22]. Les frais s'appliquent au **montant TTC** encaissé (client français, TVA 20 %).
- **Litiges et remboursements** : 0,10 €/client/mois [H18] (un litige à 20 € pour 200 mois-clients).

### 2.2 Tableau par offre (scénario central, carte standard, paiement mensuel)

| Poste | Gratuit (1 utilisateur) | Pro 39 € | Équipe 3 × 29 € = 87 € | Équipe 10 × 29 € = 290 € |
|---|---:|---:|---:|---:|
| Relais push + Telegram | 0 (pas de validation mobile) | 0,05 | 0,15 | 0,50 |
| Sauvegarde chiffrée | 0 | 0,10 | 0,30 | 1,00 |
| Licences + mises à jour | 0,02 | 0,05 | 0,15 | 0,50 |
| Support humain | 1,00 (1 min de tri des rapports d'erreur [H19]) | 15,00 | 37,50 | 90,00 |
| Stripe (Billing inclus) | 0 | 1,28 | 2,55 | 7,91 |
| Litiges | 0 | 0,10 | 0,10 | 0,10 |
| **Coût variable total** | **≈ 1,0** | **16,58** | **40,75** | **100,01** |
| **Marge contributive** | **≈ -1,0** | **22,42 (57,5 %)** | **46,25 (53,2 %)** | **189,99 (65,5 %)** |

Variantes de paiement : carte premium (fréquente chez les clients pro) Pro 1,89 € au lieu de 1,28 € ; prélèvement SEPA 0,68 € ; Équipe 3 sièges 3,90 € (premium) ou 1,08 € (SEPA). Stripe Tax ajoute 0,5 % si le guichet OSS l'impose. **Pousser le SEPA et la facturation annuelle** fait gagner 0,6 à 2,8 € par mois et par client.

### 2.3 Sensibilité au support (c'est la variable qui décide du prix)

| Scénario support | Pro 39 € : marge | Équipe 3 sièges : marge | Équipe 10 sièges : marge |
|---|---:|---:|---:|
| Optimiste (Pro 5 min ; Équipe 10 min + 2,5/siège) | 32,42 € (83 %) | 66,25 € (76 %) | 244,99 € (84 %) |
| **Central (15 min ; 15 + 7,5/siège)** | **22,42 € (57 %)** | **46,25 € (53 %)** | **189,99 € (66 %)** |
| Pessimiste (30 min ; 30 + 15/siège) | 7,42 € (19 %) | 8,75 € (10 %) | 99,99 € (34 %) |

**Charge du Gratuit** : à 1 €/mois par utilisateur gratuit actif et 5 gratuits par payant [H20], la marge Pro centrale tombe à 17,42 € (45 %), et le prix à 70 % monte à **76 €**. Le Gratuit doit rester sans support humain réel (documentation, assistant intégré, rapports automatiques).

### 2.4 TVA (traitée à part)

- Prix exprimés HT ; la TVA collectée (20 % en France) est reversée et ne change pas la marge, sauf via les frais Stripe calculés sur le TTC (déjà intégrés).
- B2B dans l'UE : autoliquidation, facture HT. B2C hors France : TVA du pays du client via le guichet OSS au-delà de 10 000 € de ventes B2C intra-UE [H21].
- Franchise en base au démarrage : seuils réformés récemment, **à valider avec le comptable** [H22].

---

## 3. Offre Local sur devis

Principe : boby + une IA open source installée chez le client, adaptée à son métier. Référence de qualité « bonne IA » : **Qwen3.8-27B mesuré en interne** sur RTX PRO 6000 Blackwell en NVFP4 + MTP : 83,9 jetons/s en flux unique, environ 700 jetons/s agrégés, GPQA Diamond 87,9 % hors troncatures (`~/qwen38-27b/RESULTATS.md` et bancs publics internes). Les configurations sont dimensionnées autour de ce modèle.

### 3.1 Matériel (prix réels relevés)

| Config | Matériel | Prix relevé | HT estimé | Usage visé |
|---|---|---|---:|---|
| **A. Poste compact** | Mac Studio M5 Ultra, 96 Go, 1 To | 6 599 € TTC [S23] | 5 499 | Modèle ~27-32B quantifié, 1 à 5 utilisateurs, silencieux, bureau. Variante 256 Go : + 4 400 € TTC [S23] pour les gros modèles MoE |
| **B. Station GPU** | 1× RTX PRO 6000 Blackwell 96 Go + station (CPU, 128 Go RAM, alimentation 1 600 W, 4 To NVMe) | Carte : 14 299 € (plus bas France, 17 juil. 2026) à 15 390 € (plus bas Europe, 19 sept. 2026) [S24] ; station 3 500 à 5 000 € TTC [H23] | 14 800 à 17 000 | Qwen3.8-27B NVFP4 (mesuré), 10 à 30 utilisateurs, réentraînement LoRA sur place possible |
| **C. Serveur équipe** | 2× RTX PRO 6000 Blackwell + châssis serveur | 2 × 14 299 à 15 390 € + châssis 6 000 à 9 000 € TTC [H24] | 28 800 à 33 200 | Modèles plus gros ou 30 à 80 utilisateurs, redondance |

À écarter : RTX 5090 32 Go à **6 599,95 € chez LDLC le 9 oct. 2026** (+1 100 € en 26 jours) [S25], trop peu de mémoire pour ce prix. DGX Spark : 4 699 $ (Founders Edition après hausse) [S26], option d'entrée possible mais débit mémoire limité [H25].

### 3.2 Services (coût de revient à 435 €/jour fondateur [S19], prix de vente 800 €/jour [H26])

| Prestation | A | B | C | Contenu |
|---|---|---|---|---|
| Installation | 2 j | 2,5 j | 3 j | Système, pilotes, serveur d'inférence (MLX ou vLLM), boby, profils d'exécution, tests, formation 2 h |
| Adaptation métier par documents | 3 j | 5 j | 6 j | Inventaire et ingestion des documents, connecteurs, jeu de 50 questions métier pour évaluer avant/après |
| Réentraînement (option LoRA) | non proposé | 9 j | 12 j | Préparation des données, entraînement, évaluation, retour arrière ; calcul sur la machine du client, ou location RTX PRO 6000 à 1,99 $/h (RunPod, juillet 2026) [S27], soit 50 à 150 € pour 24 à 72 h |
| Déplacement | 200 € | 300 € | 400 € | [H27] |
| Maintenance annuelle | 4 j | 5 j | 7 j | Mises à jour de modèle trimestrielles, sécurité, réévaluation ; hors garantie matériel constructeur |

### 3.3 Fourchette de devis (matériel refacturé + 10 % [H28])

| | Coût de revient | Devis HT (sans LoRA) | Devis HT (avec LoRA) | Maintenance HT/an |
|---|---:|---:|---:|---:|
| **A. Mac Studio** | ≈ 7 900 | **10 250** (14 300 en 256 Go) | n/a | **3 000** + licences Équipe |
| **B. 1× RTX PRO 6000** | 18 400 à 20 600 | **22 600 à 25 000** | **29 900 à 32 400** | **4 500** + licences |
| **C. 2× RTX PRO 6000** | 33 100 à 37 500 | **39 300 à 44 100** | **49 200 à 54 000** | **6 500** + licences |

Fourchette à annoncer : **9 000 à 55 000 € HT**, plus 3 000 à 6 500 €/an. Marge sur les services à 800 €/j : 46 % ; marge totale du devis : 18 à 25 %, car le matériel est quasi refacturé au coût. Pour viser 70 % sur un service, il faudrait facturer 1 450 €/j, hors marché. **La marge du Local vient de la maintenance et des licences récurrentes**, pas de l'installation.

Recommandations : (1) faire **acheter le matériel directement par le client** sur une liste fournie (pas d'avance de trésorerie, pas de risque de prix) ; (2) **validité de devis 15 jours** et prix matériel indexé, vu la volatilité 2026 ; (3) électricité à la charge du client (B en charge 8 h/jour : environ 140 kWh/mois [H29]).

---

## 4. Seuil de rentabilité et prix

### 4.1 Combien de clients pour couvrir les fixes (prix d'hypothèse, support central)

| Fixes mensuels | Montant | Clients Pro à 39 € (22,42 €) | Équipes de 3 à 29 € (46,25 €) |
|---|---:|---:|---:|
| Bas | 304 € | 14 | 7 |
| Central hors outillage IA | 542 € | 25 | 12 |
| **Central complet** | **742 €** | **34** | **17** |
| Haut | 1 444 € | 65 | 32 |
| Central + fondateur 3 500 € | 4 242 € | 190 | 92 |

Sensibilité (fixes centraux 742 €, puis + fondateur) : Pro avec support 5 min, 23 puis 131 clients ; support 30 min, 100 puis 572 clients. Équipe 3 sièges support optimiste, 12 puis 65 ; pessimiste, 85 puis 485.

### 4.2 Prix minimum pour 70 % de marge contributive

| Offre | Support optimiste | Support central | Support pessimiste |
|---|---:|---:|---:|
| Pro (carte standard) | 20,29 € | **56,83 €** | 111,66 € |
| Pro (carte premium) | 21,51 € | 60,27 € | 118,41 € |
| Pro, 10 min de support (onboarding facturé à part) | | **38,56 €** | |
| Pro, central + charge de 5 gratuits | | 76 € | |
| Équipe, par siège, 3 sièges | 22,48 € | **46,84 €** | 92,53 € |
| Équipe, par siège, 10 sièges | 13,65 € | **33,75 €** | 66,65 € |

### 4.3 Grilles qui atteignent 70 % au scénario central

| Grille | Marge |
|---|---:|
| Pro 39 € + onboarding facturé à part (forfait 490 € du plan §7), support courant ramené à 10 min | 70,3 % |
| Pro 59 € (onboarding inclus) | 71,0 % |
| Pro 49 € (onboarding inclus) | 65,6 % |
| **Équipe : socle 49 €/équipe + 29 €/siège**, 3 sièges (136 €) | 69,1 % |
| idem 5 sièges (194 €) | 69,6 % |
| idem 10 sièges (339 €) | 70,1 % |
| Équipe 29 €/siège sans socle, 3 sièges | 53,2 % |

**Prix conseillés** : Pro **39 € avec onboarding payant** ou **49 à 59 € tout compris** ; Équipe **socle 49 € + 29 €/siège** (ou 47 €/siège à 3 sièges sans socle). Le coût par compte (responsable, export d'audit, budgets) justifie un socle par équipe plutôt qu'un prix par siège seul.

---

## 5. Ce qui reste incertain et comment le mesurer

| Incertitude | Effet | Mesure |
|---|---|---|
| **Minutes de support par client et par profil** (dev / non-dev) | Fait passer la marge Pro de 83 % à 19 % | Chronométrer chaque ticket dans l'outil de support pendant les pilotes S9-S13 ; séparer onboarding et support courant ; viser une médiane sur 4 semaines |
| **Coût et nombre d'utilisateurs Gratuit** | Peut retirer 5 €/payant ou plus | Compter les rapports d'erreur et questions par utilisateur gratuit actif ; ratio gratuits/payants après 3 mois |
| **Prime RC pro / cyber** pour un logiciel qui agit sur les postes clients | 15 à 80 €/mois, voire plus ; risque d'exclusion IA | 3 devis (Hiscox, Orus, courtier), en lisant les exclusions « code généré par IA » et « dommages immatériels » |
| **Honoraires juridiques** (CLUF, CGV, DPA, accord de pilote) | 4 000 à 10 000 € | 3 devis d'avocats IT au forfait avant S9 |
| **Mix de cartes** (premium, business, étrangères) | 0,6 à 1,4 €/client | Rapport Stripe après le premier mois de facturation |
| **Taille des sauvegardes** | Négligeable jusqu'à ~50 Go/client | Mesurer le répertoire de données chez les pilotes |
| **Prix GPU et Mac** (hausse mémoire 2026) | ± 30 % sur le devis Local | Relevé hebdomadaire (comparateur) ; devis à 15 jours |
| **Prix d'infra 2026** (OVHcloud, Hetzner en hausse ; GitHub Team garanti 12 mois seulement) | Quelques dizaines d'€ | Revue trimestrielle des factures |
| **Tarifs Apple et INPI/EUIPO en euros** | Faible | Vérifier sur les sites officiels à l'adhésion |
| **Durée de vie client** (churn) | Change l'amortissement de l'onboarding | Rétention mensuelle des premiers payants |
| **Régime de TVA** (franchise, OSS) | Trésorerie, pas la marge | Point avec le comptable avant la première facture |

Non inclus dans le coût de revient : acquisition (salons, publicité, commissions d'intégrateur), environnement Souverain (payé par le client, plan §10), coûts d'IA (payés par le client).

---

## Hypothèses (récapitulatif)

H0 1 $ = 0,86 € · H1 sauvegarde infra 1-10 € · H2 plan de zone Cloudflare 20 $ · H3 Keygen auto-hébergé possible · H4 microVM 15-30 € (plan §10, sans devis) · H5 e-mail transactionnel gratuit au démarrage · H6 Apple 99 €/an · H7 outil de support 0-20 € · H8 RC pro relevée pour risque agentique · H9 juriste 4 000-10 000 € · H10 INPI 190 €, EUIPO 850 € · H11 outillage IA 200-450 € · H12 rémunération 3 500 € coût total · H13 support 60 €/h · H14 minutes de support · H15 APNs/FCM sans frais par message · H16 relais 0,05 €/client · H17 5 Go de sauvegarde · H18 litiges 0,10 € · H19 Gratuit 1 min/mois · H20 5 gratuits par payant · H21 seuil OSS 10 000 € · H22 franchise TVA à valider · H23 station 3 500-5 000 € · H24 châssis serveur 6 000-9 000 € · H25 débit mémoire DGX Spark · H26 prix de vente 800 €/j · H27 déplacements · H28 matériel + 10 % · H29 consommation électrique.

## Sources (consultées le 13 octobre 2026)

- [S1] OVHcloud, pages VPS 2027 (prix « à partir de » HT) : https://www.ovhcloud.com/fr/vps/vps-ireland/
- [S2] Cloudflare Workers, tarifs : https://developers.cloudflare.com/workers/platform/pricing/
- [S3] Keygen, tarifs : https://keygen.sh/pricing
- [S4] Cloudflare R2, tarifs : https://developers.cloudflare.com/r2/pricing/
- [S5] Hausse VPS 2026 OVHcloud et Hetzner : https://digitiz.fr/hausse-prix-vps-2026/
- [S6] Hetzner, hausse de juin 2026 : https://privatedevops.com/news/hetzner-june-2026-cloud-price-increase-what-to-do ; relevé août 2026 : https://kimmo.suominen.com/stuff/cpc-2026-08.txt
- [S7] GitHub, tarifs : https://github.com/pricing
- [S8] GitHub Actions, facturation (multiplicateur macOS) : https://docs.github.com/en/billing/concepts/product-billing/github-actions ; https://depot.dev/github-actions-price-calculator
- [S9] Prix UE du programme Apple (historique) : https://www.cultofmac.com/news/apple-increases-dev-program-membership-prices-europe
- [S10] Azure Artifact Signing : https://azure.microsoft.com/en-us/products/artifact-signing ; https://devclass.com/2026/01/14/code-signing-windows-apps-may-be-easier-and-more-secure-with-new-azure-artifact-service/
- [S11] Prix des domaines OVHcloud (relevé juillet 2026) : https://www.lafabriquedunet.fr/logiciels/tendances/quel-est-le-prix-dun-nom-de-domaine
- [S12] Google Workspace France : https://workspace.google.com/intl/fr_fr/landing/partners/referral/trial.html
- [S13] Keobiz, tarif comptable SASU : https://www.keobiz.fr/le-mag/tarif-comptable-sasu/
- [S14] Avis Dougs 2026 : https://investimieux.com/avis-dougs-comptabilite-holding-sci-lmnp/
- [S15] Comparatif RC pro informatique : https://reassurez-moi.fr/guide/pro/assurance-metiers/informatique ; https://www.france-epargne.fr/academy/assurances-professionnelles/meilleurs-assureurs-rc-pro-comparatif
- [S16] RC pro freelance 2026 (exclusions IA) : https://www.freelance-solution.fr/?p=2773
- [S17] Avocats IT (taux affichés) : https://www.malt.fr/profile/matthieuciutti ; coût moyen des CGV : https://www.captaincontrat.com/articles-droit-commercial/combien-coute-redaction-cgv
- [S18] Qonto, tarifs : https://selectra.info/finance/banques/qonto ; https://www.moneyvox.fr/banque-pro/actualites/107300/qonto-testez-le-compte-pro-sans-frais-pendant-3-mois
- [S19] TJM développeurs freelances 2026 : https://lefreelance.fr/articles/tjm-developpeur-freelance/
- [S20] Volume de tickets SaaS B2B : https://count.co/metric/company-support-trends
- [S21] Telegram, FAQ bots (limites, diffusions payantes) : https://core.telegram.org/bots/faq
- [S22] Stripe France, tarifs : https://stripe.com/fr/pricing
- [S23] Mac Studio M5 Ultra (6 599 €, option 256 Go +4 400 €) : https://consomac.fr/news-24449-apple-devoile-ses-mac-studio-avec-puces-m5-max-et-m5-ultra.html ; https://www.macg.co/mac/2026/08/surprise-apple-presente-un-nouveau-mac-studio-avec-des-puces-m5-max-ou-m5-ultra-310585
- [S24] RTX PRO 6000 Blackwell, historique de prix : https://gpuprix.com/france/gpus/rtx-pro-6000-blackwell ; https://gpuprix.com/eu/gpus/rtx-pro-6000-blackwell
- [S25] RTX 5090 chez LDLC, relevé du 9 oct. 2026 : https://www.materiel-gamer.com/rtx-5090-a-6-59995-euros-chez-ldlc-notre-releve-du-9-octobre-montre-1-100-euros-de-plus-en-26-jours-la-rtx-5080-gagne-100-euros-la-rtx-5070-ti-130-et-la-rtx-5070-na-pas-bouge/
- [S26] DGX Spark, hausse de prix : https://www.cowcotland.com/news/99865/faire-de-l-ia-a-la-maison-avec-un-nvidia-dgx-spark-coutera-700-dollars-de-plus.html
- [S27] RunPod, baisse RTX PRO 6000 à 1,99 $/h (juillet 2026) : https://pricingsaas.com/companies/runpod/diffs/2026W29
