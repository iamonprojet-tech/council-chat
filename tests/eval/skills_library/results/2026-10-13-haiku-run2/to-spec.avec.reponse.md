## Énoncé du problème

Les comptables n'ont pas de moyen d'extraire les factures de l'écran Factures pour les traiter hors de l'application (Excel, logiciel comptable). Ils doivent aujourd'hui passer par un autre moyen, que la demande ne précise pas.

## Solution

Depuis l'écran Factures, un comptable ou un admin choisit une période et un statut (payée, en retard, annulée), puis télécharge un CSV des factures correspondantes.
- Jusqu'à 10 000 lignes : téléchargement direct.
- Au-delà : la génération part en tâche de fond, et un lien valable 24 h est envoyé par e-mail une fois le fichier prêt.
- Le CSV est en UTF-8 avec BOM, séparateur point-virgule, lisible directement dans Excel.
- Les autres rôles ne voient pas l'action d'export.

## Récits utilisateur

1. En tant que comptable, je veux filtrer les factures par période, afin d'exporter uniquement la période que je traite.
2. En tant que comptable, je veux filtrer les factures par statut (payée, en retard, annulée), afin d'exporter les factures qui m'intéressent.
3. En tant que comptable, je veux combiner période et statut, afin d'affiner l'export.
4. En tant que comptable, je veux télécharger directement un CSV jusqu'à 10 000 lignes, afin d'obtenir le fichier immédiatement.
5. En tant que comptable, je veux que l'export de plus de 10 000 lignes se lance en tâche de fond, afin de ne pas attendre devant l'écran.
6. En tant que comptable, je veux recevoir par e-mail un lien de téléchargement pour un export volumineux, afin de récupérer le fichier quand il est prêt.
7. En tant que comptable, je veux que ce lien expire au bout de 24 h, afin de limiter l'accès aux données financières.
8. En tant que comptable, je veux ouvrir le CSV dans Excel sans corriger l'encodage des accents, afin de l'exploiter tout de suite.
9. En tant que comptable, je veux que les colonnes soient séparées par des points-virgules, afin que l'import dans Excel soit correct en français.
10. En tant que comptable, je veux que l'export respecte les filtres affichés à l'écran, afin que le fichier corresponde à ce que je vois.
11. En tant que comptable, je veux être averti si l'export ne contient aucune facture, afin de ne pas télécharger un fichier vide sans le savoir.
12. En tant qu'admin, je veux exporter les factures avec les mêmes filtres, afin d'avoir le même comportement que le comptable.
13. En tant qu'utilisateur sans rôle comptable ou admin, je ne veux pas voir l'action d'export, afin de ne pas accéder aux données financières.
14. En tant qu'utilisateur sans droit, si j'appelle directement l'export, je veux un refus d'accès, afin que la restriction ne repose pas seulement sur l'interface.
15. En tant que destinataire du lien, je veux qu'un lien expiré m'indique clairement qu'il n'est plus valable, afin de savoir que je dois relancer l'export.

## Décisions d'implémentation

- Réutiliser le module de requête des factures existant pour appliquer les filtres, afin de ne pas dupliquer la logique de filtrage.
- Réutiliser le service d'e-mail transactionnel existant pour l'envoi du lien.
- Seuil de 10 000 lignes : au-dessus, l'export passe en tâche de fond. Le seuil est une constante de configuration, pas une valeur figée dans le code.
- Le lien de téléchargement utilise un jeton non devinable, à durée de vie de 24 h. Le jeton n'est jamais journalisé.
- Format CSV : UTF-8 avec BOM, séparateur point-virgule.
- Contrôle d'accès côté serveur, rôles comptable et admin uniquement.
- Logs : pas d'adresse e-mail ni de jeton au niveau INFO (règle AGENTS.md).
- Point à trancher : « en retard » est-il un statut stocké ou calculé à partir de la date d'échéance ? Non vérifié, je n'ai pas accès au code.

## Décisions de test

- Tester le comportement externe uniquement : fichier produit, colonnes, encodage, séparateur, contenu filtré, contrôle d'accès, expiration du lien.
- Modules à tester : filtrage (période, statut, combinaison), génération CSV, seuil de bascule en tâche de fond, envoi et expiration du lien, contrôle d'accès par rôle.
- Tests existants similaires : non vérifié, pas d'accès au dépôt.

## Hors périmètre

- Export PDF.
- Formats autres que CSV.
- Export vers un logiciel comptable par API.
- Planification d'exports récurrents.

## Notes complémentaires

- Pas de tracker d'issues accessible ici : la spec est rendue dans cette réponse, le label `ready-for-agent` n'est pas appliqué.
- Seams : je propose un seul point d'entrée, la requête d'export des factures, qui gère filtrage, bascule et génération. Non vérifié dans le code existant.