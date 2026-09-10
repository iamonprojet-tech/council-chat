# Mes IA — premier parcours Codex sur le serveur

9 septembre 2026. Spécification du lot autorisé par Bibi (« ok go alors »),
issue du plan de connexions CLI puis API accepté dans la tâche. Base exacte :
36eee0b47e7a3305a7ee17c9943c94e74a628908. Candidat isolé avant promotion.

## Résultat attendu

Dans Réglages → Mes IA, identifier le compte Codex du serveur, ouvrir le
parcours officiel par code temporaire si nécessaire, annuler ce parcours,
puis tester une vraie réponse par le connecteur du conseil. Préserver modèle,
effort et activation choisis. Connexion reconnue et réponse vérifiée sont
deux preuves distinctes. Le coût/quota inconnu reste inconnu.

Le premier profil est celui du propriétaire de cette instance personnelle,
sur le serveur Boby. Son compte CLI est partagé avec ses autres usages sur
cette machine. Pas de logout global ni de transfert de credentials du Mac.
Pas de profils API, de composant Mac, de multi-utilisateur ou de modification
Docker dans ce lot. Aucune écriture sous src/server/safety/.

## Contrat

- Protocole officiel `codex app-server --stdio`, vérifié sur la version
  installée 0.153.4 : initialize, account/read, account/login/start avec
  chatgptDeviceCode, account/login/cancel et account/login/completed.
- Routes privées sous /api/connectors/codex/connection ; contrôle de session
  et d'origine existant conservé. Aucune nouvelle route publique.
- Corps fournisseur non fiable : projection fermée, limites de taille et
  durée, URL de vérification HTTPS officielle seulement. Aucun token, sortie
  stderr brute ou code temporaire dans logs, audit, prompts ou stockage web.
- Une seule cérémonie par instance ; code accessible à sa session Boby
  initiatrice. Annulation/expiration terminent le processus dédié. Fermer
  Boby termine les processus. Aucune inférence sur GET ou au montage UI.
- Le test explicite réutilise la sonde existante et son délai. Un résultat
  périmé ne devient pas une preuve neuve. Toute nouvelle connexion invalide
  la santé d'inférence précédente.
- Un compte déjà enregistré peut être reconnecté par une action explicite,
  notamment après expiration de son accès. Annuler préserve le compte précédent
  s'il existe encore ; aucun logout préalable ou implicite n'est exécuté.

## Acceptation

Tests déterministes : compte absent/connecté, annulation, expiration, login
réussi/refusé, sortie malformée ou trop grande, timeout, double clic, autre
session, erreur transport, absence de secrets-canaris, auth/origine des routes.
E2E navigateur : carte accessible, états et erreurs honnêtes, test explicite,
aucun appel modèle au simple affichage. Sonde live bornée sur Codex uniquement,
puis réponse visible dans un cockpit isolé construit depuis ce candidat.

Les fixtures prouvent les contrats, pas un login humain réellement exécuté.
La production ne devient livrée qu'après gates du dépôt, revue croisée,
signature, artefact vérifié et promotion. Etat initial : NON EXÉCUTÉ.


## Précision après revue indépendante du 9 septembre 2026

La preuve affichée est liée à la génération opaque du contexte de connexion,
au compte public, au modèle et à l’effort. La génération change lors d’une
cérémonie de connexion, d’un changement de métadonnées du fichier d’authentification
et au redémarrage du serveur. Elle ne contient ni identifiant de session Boby,
ni métadonnée de ce fichier. Une génération absente empêche d’afficher une preuve.

Le contrôle conservateur des métadonnées d’authentification reste actif : un
renouvellement légitime peut invalider une réponse/sonde pourtant réussie. La
cause exacte n’est pas déduite de ces métadonnées. Le RPC officiel observé expose
email/plan, sans identité stable de compte/espace suffisante pour supprimer ce
contrôle en conservant la détection des changements extérieurs. Aucun jeton
n’est lu pour contourner cette limite. Deux remarques MEDIUM de la revue portent
sur ce compromis de disponibilité ; elles ne sont pas déclarées corrigées.
