J'ai assez de matière vérifiée. Voici la checklist.

---

# CHECKLIST LÉGAL + ASSURANCE — Lancer une activité d'audit cyber en solo en FRANCE

> **AVERTISSEMENT** : ceci n'est PAS un conseil juridique. C'est une checklist opérationnelle pour structurer le lancement. Pour les clauses contractuelles et la qualification de vos missions, faites valider votre kit par un avocat IT/cyber et confirmez votre couverture exacte avec un courtier en assurance. Montants, seuils et codes vérifiés en juin 2026 — re-vérifiez à la date de votre inscription (la fiscalité bouge tous les ans).

---

## 1) VÉHICULE JURIDIQUE — micro-entreprise

L'audit / conseil en sécurité informatique **n'est PAS une profession réglementée** : aucun diplôme exigé pour s'immatriculer. La micro-entreprise est le véhicule le plus simple pour démarrer en solo.

- [ ] **S'inscrire sur le Guichet unique** — point d'entrée légal **obligatoire** depuis le 1er janvier 2023 (il a remplacé les CFE). Deux portails pointent vers le même service :
  - [https://formalites.entreprises.gouv.fr/](https://formalites.entreprises.gouv.fr/) (redirige vers le guichet INPI)
  - [https://procedures.inpi.fr/](https://procedures.inpi.fr/) (le moteur réel)
  - [https://www.autoentrepreneur.urssaf.fr/](https://www.autoentrepreneur.urssaf.fr/) (portail info statut micro + gestion URSSAF)
  - **L'immatriculation est GRATUITE.** Ne payez jamais de « frais d'enregistrement » de 30–200 € : ce sont des sites pirates qui imitent le guichet. ([economie.gouv.fr — créer une micro-entreprise](https://www.economie.gouv.fr/entreprises/gerer-sa-micro-entreprise/comment-creer-une-micro-entreprise))
- [ ] **Préparer les pièces** : pièce d'identité (recto/verso couleur), justificatif de domicile < 3 mois, déclaration de non-condamnation, n° de sécurité sociale. SIRET délivré sous 1 à 4 semaines.
- [ ] **Choisir le bon code APE / activité** : pour du **conseil / audit en sécurité informatique**, le code attendu est **6202A « Conseil en systèmes et logiciels informatiques »** (le code APE = code NAF, c'est la même chose). Ce code couvre explicitement les experts cybersécurité et l'audit. ([Fiche INSEE 62.02A](https://www.insee.fr/fr/metadonnees/nafr2/sousClasse/62.02a))
  - À la saisie, déclarez bien une activité de **conseil** (ne vous laissez pas piéger par le mot « systèmes » qui peut vous router vers le greffe / vente de matériel).
  - **Note nomenclature** : la NAF 2025 (déclinaison de NACE 2.1) remplace 6202A par **6220G** (même libellé). Déploiement progressif à partir de janvier 2026, application statistique pleine vers 2027. Vérifiez le code qui vous est effectivement attribué dans votre espace Guichet unique. ([INSEE 62.20G](https://www.insee.fr/fr/metadonnees/naf2025/sousClasse/62.20G))
  - Si vous distinguez « programmation / développement d'outils » vs « conseil/audit », sachez que 6201Z = programmation. Pour de l'audit pur, restez sur 6202A/6220G.
- [ ] **Vérifier les plafonds de CA** (prestations de services, valeurs 2026) :
  - **Plafond du régime micro-entreprise : 83 600 €/an** de CA. Au-delà sur **2 années consécutives**, sortie du régime au 1er janvier suivant. ([Seuils 2026 — autoentrepreneur.urssaf.fr](https://www.autoentrepreneur.urssaf.fr/portail/accueil/sinformer-sur-le-statut/toutes-les-actualites/2026--modification-des-seuils-de.html))
  - **Seuils proratisés** si création en cours d'année.
- [ ] **Gérer la TVA — seuil DIFFÉRENT du seuil micro** (source de confusion n°1) :
  - **Franchise en base de TVA (prestations de services) : seuil de base 37 500 € / seuil majoré 41 250 €.** Sous le seuil → vous ne facturez PAS la TVA (mention obligatoire sur facture : *« TVA non applicable, art. 293 B du CGI »*).
  - Dépassement du **seuil majoré (41 250 €)** → assujettissement à la TVA **immédiat, dès le jour du dépassement**. Au-delà, n° de TVA intracommunautaire obligatoire sur chaque facture.
  - Ces seuils ont été **maintenus** par la loi n° 2025-1044 du 3 nov. 2025 (abrogation du projet d'abaissement à 25 000 €). ([LégiFiscal — seuils 2026](https://www.legifiscal.fr/actualites-fiscales/4436-nouveaux-seuils-micro-entreprises-annee-2026.html))
  - Conséquence concrète : vous pouvez **rester micro** (< 83 600 €) tout en **facturant la TVA** (> 41 250 €). Mettez en place un suivi de CA qui vous alerte à l'approche de 37 500 €.
- [ ] **Ouvrir un compte bancaire dédié** (obligatoire au-delà de 10 000 € de CA/an deux années de suite ; recommandé dès le départ).

---

## 2) ASSURANCE RC PRO / CYBER — quasi-incontournable pour du pentest

L'audit cyber n'étant pas réglementé, la RC Pro n'est **pas légalement obligatoire** — MAIS elle est **systématiquement exigée par contrat** par les clients (boutiques pentest, ESN, équipes AppSec) avant tout test. Sans elle, vous ne signez pas. Et un test qui tourne mal (indispo, données altérées, dépassement de périmètre) = sinistre potentiellement chiffré en dizaines de k€.

- [ ] **Souscrire une RC Pro « prestataire informatique »** couvrant explicitement le **conseil + audit/test d'intrusion**. Ce qu'elle couvre : dommages causés au client par négligence/erreur/omission dans la mission (indispo de service, perte/altération de données, manquement contractuel, retard, défaut de conseil). Assureurs réels positionnés FR sur l'IT freelance :
  - **Hiscox** — référence du marché IT freelance, siège FR 49 av. de l'Opéra 75002 Paris, devis en ligne, formules à partir de ~175 €/an (RC Pro seule) jusqu'à ~500 €/an (RC Pro + RC exploitation). ([hiscox.fr — RC Pro informatique](https://www.hiscox.fr/))
  - **Stoïk** — assurtech FR, offre **« Cyber Pro IT » combinant RC Pro + Cyber en un seul contrat** (conçue pour ESN, éditeurs, sociétés de conseil) ; supprime les « trous de garantie » entre les deux polices. Distribution via courtage. ([stoik.com — Cyber Pro IT](https://www.stoik.com/cyber-pro-it))
  - À comparer aussi (cités sur le marché freelance IT FR) : **Orus**, **Wemind**, **Stello**, **AIG**, **Generali**, **AXA**, **Chubb**, **Beazley**. ([Comparatif RC Pro freelance — Plateya](https://www.plateya.fr/blog/detail/rc-pro-freelance-et-independant-comparez-les-meilleurs-tarifs))
- [ ] **Distinguer RC Pro et garantie Cyber** et vérifier les deux volets :
  - **RC Pro** = vous causez un dommage AU CLIENT (votre faute).
  - **Cyber (1ère partie)** = VOUS êtes victime / vos propres données ou systèmes compromis. Utile car vous manipulez des données sensibles de clients (rapports d'audit, identifiants, preuves d'exploitation).
- [ ] **Lire les EXCLUSIONS ligne par ligne** — c'est là que tout se joue pour du pentest :
  - Vérifier que le test d'intrusion / exploitation active **n'est pas exclu** (beaucoup de polices génériques excluent « les actes intentionnels d'intrusion »).
  - Surveiller les exclusions cyber classiques : **absence de sauvegarde**, **logiciels obsolètes**, dépassement de périmètre.
  - Vérifier la **couverture géographique** (France / UE / international) selon vos clients.
- [ ] **Confirmer les plafonds de garantie** demandés par vos clients (souvent **≥ 500 000 €** en RC Pro pour des contrats de sous-traitance pentest) et les **franchises**.
- [ ] **Déclarer EXACTEMENT votre périmètre d'activité** à l'assureur (conseil + audit + test d'intrusion + remédiation). L'assureur ne couvre **que les activités déclarées** : un pentest non déclaré = sinistre non couvert.
- [ ] **Garder l'attestation RC Pro à jour** — vos clients la demanderont avant chaque mission ; joignez-la systématiquement au devis.

---

## 3) CONTRACTUEL — l'autorisation écrite est votre bouclier pénal

C'est le point le plus critique pour un solo qui fait du pentest. **Sans autorisation écrite préalable du propriétaire du système, un test d'intrusion = accès frauduleux à un STAD** au sens de **l'article 323-1 du Code pénal (3 ans / 100 000 €)**, peu importe votre bonne intention. La jurisprudence (Cass. crim. 16 janv. 2018) confirme : la conscience de l'absence d'autorisation suffit à caractériser le délit. ([Article 323-1 — Légifrance](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000047052655))

- [ ] **CGV + devis minimal** : identité (SIRET, mention « TVA non applicable art. 293 B » si franchise), objet de la mission, prix (ex. forfait « Verdict d'exploitabilité » 750 €), délais (48–72 h), modalités de paiement, propriété intellectuelle du livrable, confidentialité, limitation de responsabilité.
- [ ] **Autorisation écrite préalable OBLIGATOIRE avant TOUT test** — clause / document signé par une personne **habilitée à engager le propriétaire du système** (et non un simple interlocuteur technique). C'est ce qui neutralise le caractère « frauduleux ». Conserver ce mandat (contrat, ordre de mission, courriel d'habilitation) pour pouvoir le produire en cas de litige. ([Hackeur éthique et droit pénal — Me Ristord](https://consultation.avocat.fr/blog/matthieu-ristord/article-2976146-hackeur-ethique-et-droit-penal.html))
- [ ] **Convention / ordre de mission d'audit** définissant **précisément** :
  - le **périmètre exact** (IP, domaines, applis, comptes) — un accès licite qui déborde le périmètre bascule en **maintien frauduleux** (Cass. crim. récente) ;
  - les **techniques autorisées et leurs limites** — attention : l'autorisation d'accès ne couvre pas tout. L'**altération de données (art. 323-3 CP)** reste sanctionnable même habilité ; cadrez donc explicitement ce qui peut être modifié/exfiltré/rejoué ;
  - la **fenêtre de test** (dates/heures), le **niveau d'intrusivité**, les **conditions d'arrêt d'urgence** et le contact d'escalade.
- [ ] **Attester que le client est bien propriétaire OU dûment mandaté** sur les systèmes testés (si le système appartient à un tiers — hébergeur, SaaS — exiger l'autorisation de ce tiers).
- [ ] **Clause de confidentialité (NDA)** réciproque : vous manipulez des preuves d'exploitation et des identifiants. Encadrer stockage chiffré, durée de conservation des preuves, destruction post-mission.
- [ ] **Clause de détention d'outils offensifs** : l'**art. 323-3-1 CP** encadre la détention d'outils d'intrusion ; le **« motif légitime »** (mission de sécurité dûment justifiée par contrat) est votre protection. Le contrat documenté justifie ce motif.
- [ ] **Procédure si découverte de vulnérabilité hors périmètre** : ne pas l'exploiter ; signaler au client. À défaut d'interlocuteur de bonne foi, l'**art. L.2321-4 du Code de la défense** permet de signaler une vulnérabilité **à la seule ANSSI** de bonne foi, sans divulgation publique (protection partielle — n'empêche pas une plainte du propriétaire). ([CERT-FR / ANSSI](https://cyber.gouv.fr/reglementation/cybersecurite-systemes-dinformation/declaration-de-vulnerabilit%C3%A9s/))

---

## 4) RGPD — dès que vous touchez des données personnelles du client

Un audit/pentest accède quasi systématiquement à des données personnelles (comptes utilisateurs, logs, BDD). Vous agissez alors comme **sous-traitant** au sens de **l'article 28 du RGPD**.

- [ ] **Signer un contrat de sous-traitance / DPA** (Data Processing Agreement) écrit avec le client — **obligatoire** (art. 28.3 RGPD). Doit décrire concrètement : finalité (audit), durée, nature des données, mesures de sécurité, sort des données en fin de mission. Le client (responsable de traitement) doit pouvoir mandater un auditeur tiers — c'est exactement votre cas. ([CNIL — Clauses contractuelles types sous-traitant](https://www.cnil.fr/fr/clauses-contractuelles-types-entre-responsable-de-traitement-et-sous-traitant))
- [ ] **Minimisation** : n'accéder/extraire que les données strictement nécessaires à la preuve d'exploitabilité. Pseudonymiser/masquer dans le rapport autant que possible.
- [ ] **Sécurité (art. 32)** : chiffrer les données collectées (preuves, captures, identifiants), transmissions HTTPS/VPN, traçabilité, gestion des habilitations. ([CNIL — Sécurité : gérer la sous-traitance](https://www.cnil.fr/fr/securite-gerer-la-sous-traitance))
- [ ] **Conservation / destruction** : définir contractuellement la durée de conservation des preuves et **détruire** (ou restituer) en fin de mission, avec attestation.
- [ ] **Notification d'incident** : clause prévoyant que vous informez le client « dans les plus brefs délais » si vous découvrez une violation de données pendant la mission.
- [ ] **Registre des activités de sous-traitance** : tenir un registre minimal (qui, quoi, quand, mesures). Vous restez responsable même en cas de sous-traitance ultérieure. ([CNIL — Guide du sous-traitant PDF](https://www.cnil.fr/sites/cnil/files/atoms/files/rgpd-guide_sous-traitant-cnil.pdf))

---

## Récap actionnable — ordre d'exécution

1. **Immatriculation** sur [formalites.entreprises.gouv.fr](https://formalites.entreprises.gouv.fr/), code **6202A** (→ 6220G), activité = conseil. Gratuit. → SIRET sous 1–4 sem.
2. **Suivi CA** : alerte à 37 500 € (TVA) et 83 600 € (régime micro).
3. **RC Pro + Cyber** déclarant explicitement le pentest (Hiscox / Stoïk + comparer Orus/Wemind), exclusions lues, plafond ≥ 500 k€, attestation en main.
4. **Kit contractuel** : CGV + devis + **modèle d'autorisation écrite / ordre de mission** (périmètre, techniques, fenêtre, arrêt d'urgence) + NDA. → faire valider par un avocat IT.
5. **DPA art. 28** prêt à signer dès qu'il y a des données personnelles.

**Verrous non négociables** : jamais de test sans autorisation écrite signée par un habilité (art. 323-1 CP) ; ne jamais sortir du périmètre (maintien frauduleux) ; RC Pro à jour avant chaque mission.

**Sources** : [autoentrepreneur.urssaf.fr — seuils 2026](https://www.autoentrepreneur.urssaf.fr/portail/accueil/sinformer-sur-le-statut/toutes-les-actualites/2026--modification-des-seuils-de.html) · [LégiFiscal seuils 2026](https://www.legifiscal.fr/actualites-fiscales/4436-nouveaux-seuils-micro-entreprises-annee-2026.html) · [formalites.entreprises.gouv.fr](https://formalites.entreprises.gouv.fr/) · [INPI procedures](https://procedures.inpi.fr/) · [economie.gouv.fr micro-entreprise](https://www.economie.gouv.fr/entreprises/gerer-sa-micro-entreprise/comment-creer-une-micro-entreprise) · [INSEE 62.02A](https://www.insee.fr/fr/metadonnees/nafr2/sousClasse/62.02a) · [INSEE 62.20G (NAF 2025)](https://www.insee.fr/fr/metadonnees/naf2025/sousClasse/62.20G) · [Hiscox FR](https://www.hiscox.fr/) · [Stoïk Cyber Pro IT](https://www.stoik.com/cyber-pro-it) · [Comparatif RC Pro freelance Plateya](https://www.plateya.fr/blog/detail/rc-pro-freelance-et-independant-comparez-les-meilleurs-tarifs) · [Art. 323-1 Code pénal — Légifrance](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000047052655) · [Hackeur éthique & droit pénal](https://consultation.avocat.fr/blog/matthieu-ristord/article-2976146-hackeur-ethique-et-droit-penal.html) · [CNIL clauses types sous-traitant](https://www.cnil.fr/fr/clauses-contractuelles-types-entre-responsable-de-traitement-et-sous-traitant) · [CNIL sécurité sous-traitance](https://www.cnil.fr/fr/securite-gerer-la-sous-traitance) · [CNIL guide sous-traitant PDF](https://www.cnil.fr/sites/cnil/files/atoms/files/rgpd-guide_sous-traitant-cnil.pdf) · [ANSSI déclaration de vulnérabilités (art. L.2321-4)](https://cyber.gouv.fr/reglementation/cybersecurite-systemes-dinformation/declaration-de-vulnerabilit%C3%A9s/)
