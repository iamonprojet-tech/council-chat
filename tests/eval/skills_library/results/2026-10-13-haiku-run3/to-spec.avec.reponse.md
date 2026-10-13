# Spec : Export CSV des factures

## Énoncé du problème

Les comptables ne peuvent pas sortir la liste des factures de l'application. Ils doivent la reconstituer à la main pour leur travail de comptabilité.

## Solution

Depuis l'écran Factures, un comptable ou un admin peut filtrer les factures par période et par statut, puis exporter le résultat en CSV :
- en téléchargement direct jusqu'à 10 000 lignes ;
- au-delà, l'export se génère en tâche de fond et un lien valable 24 h est envoyé par e-mail.

Le fichier est en UTF-8 avec BOM, séparateur point-virgule, lisible directement dans Excel.

## Récits utilisateur

1. En tant que comptable, je veux exporter les factures depuis l'écran Factures, afin de les travailler hors de l'application.
2. En tant que comptable, je veux filtrer l'export par période (date de début et date de fin), afin de n'exporter que le trimestre ou le mois qui m'intéresse.
3. En tant que comptable, je veux filtrer l'export par statut « payée », afin d'obtenir les encaissements.
4. En tant que comptable, je veux filtrer l'export par statut « en retard », afin de préparer les relances.
5. En tant que comptable, je veux filtrer l'export par statut « annulée », afin de contrôler les annulations.
6. En tant que comptable, je veux combiner période et statut, afin d'obtenir un export précis.
7. En tant que comptable, je veux que le fichier s'ouvre correctement dans Excel avec les accents, afin de ne pas corriger les caractères à la main.
8. En tant que comptable, je veux que les colonnes soient séparées par des points-virgules, afin d'importer le fichier sans configuration dans Excel en français.
9. En tant que comptable, je veux télécharger directement un export de 10 000 lignes ou moins, afin de l'avoir immédiatement.
10. En tant que comptable, je veux qu'un export de plus de 10 000 lignes parte en tâche de fond, afin de continuer à travailler pendant la génération.
11. En tant que comptable, je veux recevoir par e-mail un lien de téléchargement lorsqu'un gros export est prêt, afin de récupérer le fichier plus tard.
12. En tant que comptable, je veux que ce lien expire au bout de 24 h, afin que les données financières ne restent pas accessibles indéfiniment.
13. En tant que comptable, je veux être averti clairement si l'export échoue, afin de ne pas croire à tort que j'ai un fichier complet.
14. En tant qu'admin, je veux exporter les factures avec les mêmes filtres et formats que le comptable, afin de disposer du même outil.
15. En tant qu'utilisateur sans rôle comptable ou admin, je ne vois pas le bouton d'export, afin de ne pas accéder aux données financières.
16. En tant qu'utilisateur sans rôle comptable ou admin, si j'appelle directement l'export, la requête est refusée, afin qu'un contrôle d'accès existe côté serveur et pas seulement dans l'interface.
17. En tant que comptable, je veux que l'export respecte les filtres affichés à l'écran au moment du clic, afin que le fichier corresponde à ce que je vois.
18. En tant que comptable, je veux que l'export d'un fichier vide produise un fichier avec uniquement les en-têtes de colonnes, afin de savoir que l'export a bien tourné et qu'il n'y avait rien à exporter.

## Décisions d'implémentation

- **Seam proposé (à confirmer)** : un service d'export unique qui prend les filtres (période, statuts), déclenche soit une génération directe, soit une tâche de fond selon le seuil de 10 000 lignes, et renvoie soit le fichier, soit l'identifiant de la tâche. Ce service est le seul point d'entrée, à la fois pour l'écran et pour la tâche de fond.
- **Réutilisation** : la requête des factures existante est réutilisée pour récupérer les lignes, sans nouvelle logique de filtrage. Le service d'e-mail transactionnel existant envoie le lien.
- **Seuil** : 10 000 lignes exactement pour le téléchargement direct. Au-delà, génération asynchrone.
- **Format CSV** : UTF-8 avec BOM, séparateur `;`, guillemets sur les champs contenant `;`, retours à la ligne ou guillemets.
- **Lien e-mail** : jeton aléatoire non devinable, durée de validité 24 h, lié à l'utilisateur qui a demandé l'export. Le téléchargement re-vérifie le rôle à l'ouverture du lien.
- **Contrôle d'accès** : rôles `comptable` et `admin` uniquement, vérifiés côté serveur sur chaque appel (directement et via le lien).
- **Logs** : aucune adresse e-mail, ni jeton, ni contenu de facture en niveau INFO. Identifiants de tâche et compteurs seulement.
- **Définition du statut « en retard »** : non précisée dans la conversation. Elle doit être alignée sur la définition déjà utilisée dans l'application, non vérifiée ici.
- **Erreurs** : une tâche en échec remonte un statut d'erreur visible dans l'écran, et un e-mail d'échec est envoyé.

## Décisions de test

- Tester uniquement le comportement externe : contenu du CSV (BOM, séparateur, accents, guillemets), filtres appliqués, seuil de 10 000 lignes, expiration du lien à 24 h, refus pour les rôles non autorisés.
- Modules à tester : le service d'export (chemin direct et chemin asynchrone), le contrôle d'accès, la génération CSV, l'envoi du lien.
- Tests unitaires pour la génération CSV et le calcul du seuil. Tests d'intégration pour la tâche de fond et l'envoi d'e-mail, dans `tests/integration/`.
- Existant : non vérifié dans le contexte. Il faut consulter les tests du module de requête des factures avant d'écrire les nouveaux.

## Hors périmètre

- Export PDF.
- Export d'autres entités que les factures (clients, avoirs, paiements).
- Formats autres que CSV (Excel natif, JSON).
- Export planifié ou récurrent.
- Modification de l'écran Factures au-delà de l'ajout du bouton et des filtres d'export.
- Historique des exports.

## Notes complémentaires

- Je n'ai pas accès au tracker d'issues ni au dépôt depuis cette session. La spec est donc rendue ici, non publiée, et le label `ready-for-agent` n'est pas appliqué.
- Le seam proposé et le statut « en retard » sont des hypothèses à valider avant implémentation.