# Résultats d'outils consultables dans la boucle native

État : CANDIDAT. Base `36eee0b47e7a3305a7ee17c9943c94e74a628908`, avec le
lot connexion CLI déjà qualifié séparément. Aucune promotion implicite.

## Objectif et problème reproduisible

`pushToolObservation` garde le préfixe de 8 000 unités UTF-16 d'une sortie.
Un verdict terminal ou une preuve centrale peuvent disparaître. Le transcript
persisté ne restaure pas le texte supprimé.

Préserver la garde de contenu non fiable, afficher une fenêtre début/fin et,
pour les runs persistés, donner une référence opaque vers le résultat complet
neutralisé. Le pilote peut chercher un texte littéral ou lire un passage ; le
propriétaire peut consulter les mêmes passages depuis la trace du run.

## Contrat

- Scan et neutralisation existants du résultat COMPLET avant stockage/rendu.
  Masquage des secrets reconnus avant stockage, transmission, aperçus et erreurs
  publiées. Cette règle ne constitue pas un détecteur exhaustif de secrets.
- Portage natif de la fenêtre Hermes avec notice MIT, aucun runtime Hermes.
- Table éphémère attachée à `agentic_runs`, référence aléatoire et identité
  propriétaire/run/conversation imposée par le serveur. Aucune lecture de
  fichiers arbitraires, URL ou autre run par l'outil de consultation.
- Limites choisies : 256 Kio UTF-8 par résultat, 1 Mio par run, 16 Mio de
  contenu au total, durée absolue d'une heure. Refus explicite lorsque saturé,
  purge opportuniste des contenus expirés ; aucun effacement de preuve Continuity.
- La référence n'est publiée qu'après stockage réussi. Si le stockage échoue,
  la fenêtre indique que le résultat complet est indisponible ; aucune fausse
  promesse de récupération. Les runs sans recorder conservent seulement la
  fenêtre, sans persistance annoncée.
- Lecture bornée de 2 à 1 000 unités UTF-16, query littérale bien formée de 160 au
  maximum, offset non négatif entier. Aucun regex/SQL/code fourni par le modèle.
  Empreinte du contenu contrôlée avant lecture. Frontières UTF-16 cohérentes.
  La recherche garde jusqu’à 160 unités avant la correspondance lorsque le
  plafond le permet, avec une unité supplémentaire éventuelle pour préserver
  une paire UTF-16, sans dépasser le plafond total ni retirer la correspondance ; une négation
  précédente ne doit pas être perdue par un découpage systématique au mot cherché.
- Outil interne disponible uniquement avec une capacité de stockage de run
  authentique ; bundle cloné, nom sans collision. Appels soumis aux compteurs,
  arrêt et scan existants. Résultat requalifié comme donnée non fiable.
- Reprise : même capacité liée au run persisté, mêmes références et expiration
  absolue ; aucun nouveau quota créé par reconnexion/reprise.
- API de consultation protégée par la session Boby et la propriété du run,
  sans cache. La trace contient référence, outil source, hash et taille, pas
  seulement une conclusion du modèle. Aucun contenu n'acquiert statut VERIFIED
  du fait de son stockage ou d'une réponse de l'IA.

## Tests avant qualification

Reproduire la perte terminale sur la base ; tests réels de boucle pour début,
milieu, fin, Unicode et scan d'une injection dans le milieu omis. Vérifier
propriété inter-run/inter-utilisateur, arguments invalides, saturation,
expiration, stockage en échec, intégrité et reprise. Rejouer les suites existantes.
Le parcours navigateur doit montrer la récupération du passage et sa provenance,
l’actualisation sans fermer le run, et le rejet des réponses de lecture tardives.
Une expérience avec fournisseur réel est distincte des tests simulés ; conserver
les deux verdicts séparément et ne pas inférer une supériorité générale.

## Références et périmètre

Étude locale : `../boby-hermes-study-20260908/DECISION_TECHNIQUE.md` depuis
le dossier projet parent. Mécanismes étudiés : collecteur Hermes, consultation
du contexte à la demande décrite par Cursor, attendu avant action et observation
décrits par Cognition. Le lien Refine Cycle fourni par Sami ajoute l'exigence
incident → test de reproduction → correction → rejeu ; aucun plugin de
modification automatique des skills/mémoires n'est installé.

Hors de ce lot : index vectoriel, auto-promotion de mémoire, déploiement,
modification de `src/server/safety/`, nouvelles permissions système. Le stockage
éphémère peut refuser ou expirer : la réponse doit le dire explicitement.
