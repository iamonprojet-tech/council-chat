# Une preuve ancienne ne déconnecte pas le compte

Base B09 a67cda4a. Panne reproduite le 16 septembre dans l'API authentifiée :
Claude disponible et Codex disponible/authentifié mais inférence non testée.
Le TTL de quinze minutes demeure une limite de fraîcheur de la preuve, jamais
une affirmation sur la validité courante du compte.

Le premier correctif vise les demandes explicites de conversation. Il sépare
`request_ready` (préflight local permettant de tenter) et `health.ok` (réponse
récente validée). Aucun appel fournisseur supplémentaire n'est déclenché par
GET, l'ouverture de page ou l'expiration. La demande utilisateur est l'essai
réel, sous les gardes existantes ; aucune réussite n'est inventée.

Si aucun connecteur n'est admissible, la sélection reste vide et l'envoi d'une
demande ordinaire est désactivé. Aucun connecteur fictif caché ne le remplace.

Les refus connus, désactivations, délais de récupération et circuits ouverts
restent bloquants. L'identité de configuration est capturée avant le préflight,
revérifiée avant dispatch et pendant/après réponse. Une invalidation locale de
Codex ne doit ni valider ni dégrader sa nouvelle connexion, y compris si une
ancienne sonde se termine après ce changement. Un arrêt conserve aussi le dernier
fragment déjà reçu mais encore en attente de diffusion. Pour les autres
fournisseurs, l'empreinte détecte les changements de chemins/configuration mais
pas la rotation d'une clé toujours présente : l'isolation de toutes les identités
fournisseurs reste à construire. Les connecteurs internes de tests
conservent leur chemin explicite. Gemini n'est pas activé.

Ce correctif ne prétend pas livrer la disponibilité de toutes les missions du
moteur, l'isolation SaaS, ni une garantie de validité OAuth à distance. Ces
parcours doivent être qualifiés séparément sans supprimer leurs garde-fous.

Acceptation : succès vieilli sous horloge contrôlée, préparation sans inférence,
demande complète non vide, refus authentification/désactivation/circuit,
changement pendant préflight puis avant appel et pendant réponse, lecture après
redémarrage. Revue indépendante et gates release requises avant promotion.

## Dépendance bloquant la qualification

Le snapshot OSV du 16 septembre détecte Hono 4.12.34 dans le verrou existant.
Les avis officiels GHSA-crvj-82cr-hjcx, GHSA-g6gw-c38x-mqfc et
GHSA-gqvv-2mrq-wpjv indiquent tous une correction à partir de 4.13.5. Le candidat
verrouille cette version 4.x, compatible avec les contraintes des dépendances
parentes. L'exposition effective de chaque chemin Boby n'est pas présumée ;
le nouveau scan OSV et les tests de compatibilité doivent qualifier ce verrou.

Sources :
- https://github.com/honojs/hono/security/advisories/GHSA-crvj-82cr-hjcx
- https://github.com/honojs/hono/security/advisories/GHSA-g6gw-c38x-mqfc
- https://github.com/honojs/hono/security/advisories/GHSA-gqvv-2mrq-wpjv
