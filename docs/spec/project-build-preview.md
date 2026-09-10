# Construction de projet et aperçu statique — candidat

Base : da041e96, connexion CLI et relecture de résultats livrées. Le modèle
web-vitrine possède une commande factice ; le runner privé détruit ses sorties.

Objectif : préparer un site HTML/CSS, le construire dans Docker depuis Projets,
voir le journal et l'arrêt, consulter et télécharger le résultat après rechargement.
Le premier test décisif est une vraie construction qui produit dist/index.html,
avec identité de l'entrée, source inchangée et absence de cage avant publication.

## Contrat

- web-vitrine prépare nativement quatre fichiers d'une recette serveur fixe,
  dans un dossier réservé par mkdir exclusif et sans écrasement. Aucun appel
  MCP ni faux reçu d'approbation. Aucun code du site exécuté avant le build.
  Les agents conservent leurs confirmations génériques. La création initiale
  d'un projet n'est pas incluse dans la garantie d'idempotence des builds.
  Les quatre sources sont versionnées dans un commit limité à leurs chemins,
  puis l'arbre exact, les blobs et la propreté du dépôt sont vérifiés. Le moteur
  IA peut ainsi cloner ces sources ; toute modification étrangère fait échouer
  la préparation en conservant les fichiers.

- Réutiliser le runner workspace et son bail exclusif, sans second daemon.
  Build npm.build uniquement, copie privée attestée, réseau coupé, aucun secret.
- Le nettoyage Docker strict précède la collecte synchrone de dist. Une lecture
  bornée refuse liens, fichiers spéciaux, noms ambigus et contenu instable.
  Aucun artefact accessible avant suppression de la copie, markClean et release.
- Budgets de produit initiaux (pas des mesures de performance) : 2 048 fichiers,
  profondeur 16, 8 Mio par fichier, 20 Mio cumulés, 256 Kio d'entrée par flux de journal,
  délai 60 secondes. Stockage conservé : 256 Mio et 256 exports cumulés ;
  suppression explicite disponible dans la liste des résultats. Ces limites d'export ne constituent pas un quota des écritures
  du build dans la copie ; une qualification de builds hostiles généraux est exclue.
- Annulation mémorisée même si le processus termine avec code zéro. L'interface
  distingue demande d'arrêt, extinction confirmée et extinction non prouvée.
- Ressource build persistée avant lancement ; clé d'idempotence durable. Aucun
  relancement sur rechargement. Au redémarrage, ancien run transitoire interrompu,
  jamais déclaré réussi ni annulé avec preuve rétroactive d'extinction.
- Artefacts immuables, attachés au projet et au build, authentification Boby,
  aperçu statique isolé sans scripts, formulaire ou accès réseau externe.
  Export ZIP des octets conservés ; aperçu réussi ne signifie pas déployé.
  Fichiers, statut final et événement d'audit sont validés dans une transaction
  unique ; une panne d'audit empêche la publication du résultat.
- Fermeture des admissions, annulation et drain intégrés à l'arrêt du serveur.
  Une panne de persistance reste signalée ; elle ne raccourcit pas l'attente
  des autres tâches. Les drains sont tous attendus avant propagation des erreurs,
  sans deadline en cas de taint de sécurité.
  Une réponse retrouvée après réussite recharge aussi les exports, sans relancer
  une construction. Les extensions absentes de la table MIME sont servies en texte.
  Le cockpit reste personnel ; ce lot n'est pas une qualification multi-tenant.

## Critères de réception

1. Vrai Docker : sortie attendue, source inchangée, cage éteinte, aperçu et ZIP
   identiques au manifeste ; journal visible pendant exécution.
2. Arrêt réel pendant build puis exit 0 simulé au niveau contrat : aucun succès
   ni artefact ; confirmation d'arrêt après le nettoyage, jamais avant.
3. Nettoyage ambigu, export refusé, redémarrage et répétition de requête : résultat
   honnête, aucune publication partielle et aucune duplication.
4. Chemins malveillants, liens et sorties trop grandes refusés. HTTP non authentifié
   refusé ; document servi avec sandbox/CSP restrictive.
5. Parcours interface : modèle, préparation, construction, aperçu, export,
   rechargement. Gates prescrites et revue croisée avant livraison.

Hors périmètre : ports de développement, applications avec serveur, installation
npm depuis Internet, Vercel public, multi-utilisateur, reprise automatique après
crash, nouveaux moteurs IA. Ces capacités suivent leurs propres preuves.

État au 10 septembre, avant qualification finale : CANDIDAT. Tests ciblés,
Docker réel et parcours navigateur complet réussis dans un laboratoire isolé.
Les reçus externes au dépôt identifient le patch éprouvé ; les corrections
ultérieures doivent passer les gates finales. Aucun déploiement de ce lot
n'est attesté par cette spécification. Les succès du lot A ne le valident pas.


### Compatibilité des exports et retour de version

Les fichiers et tous leurs préfixes de dossiers doivent avoir une identité non
ambiguë : décomposition Unicode et conversion en majuscules pour comparer,
refus des variantes de casse et des collisions fichier/dossier. Cette clé est
conservative ; elle ne modélise pas toutes les restrictions des systèmes de fichiers.
La suppression et la publication conservent la cause initiale lorsqu'un trigger
SQLite a déjà annulé sa transaction. Un miroir JSONL indisponible après COMMIT
ne retire pas le résultat SQL et ne bloque pas les audits suivants.

Avant la version dotée de reçus d'application, cet ancien handler refuse toute
présence des marqueurs `reconcileOnly` et `expectedPreviousApplicationId`, même
`false`/`null`. Si la table future `patch_applications` contient au moins un reçu,
il refuse globalement les applications anciennes avec HTTP409 et
`PATCH_PROTOCOL_REQUIRES_NEWER_VERSION`. Le journal reste opaque et intact.
Cette barrière protège l'application de patches pendant un retour vers cette
version ; elle n'est pas un mode lecture seule global. Les autres chemins
d'écriture gardent leurs contrôles habituels. La répétition de release suivante
doit vérifier les vraies requêtes et reçus récents contre cet artefact signé.
