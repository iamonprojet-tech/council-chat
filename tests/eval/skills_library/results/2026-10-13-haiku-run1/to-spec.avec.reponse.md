# Spec : export CSV des factures

**Statut :** pas de tracker d'issues accessible ici, donc la spec est rendue dans la réponse. Le label `ready-for-agent` n'a pas pu être appliqué. Le dépôt n'a pas non plus été exploré : les décisions ci-dessous reprennent uniquement la conversation.

## Énoncé du problème

Les comptables doivent sortir les factures de l'application pour les traiter dans leurs outils (Excel notamment). Aujourd'hui, l'écran Factures ne permet pas cette extraction.

## Solution

Depuis l'écran Factures, un comptable ou un admin peut filtrer les factures par période et par statut, puis exporter le résultat en CSV. Les petits exports se téléchargent immédiatement. Au-delà de 10 000 lignes, l'export se fait en tâche de fond et l'utilisateur reçoit un lien par e-mail, valable 24 h. Le fichier est en UTF-8 avec BOM et séparateur point-virgule, pour une ouverture directe dans Excel.

## Récits utilisateur

1. En tant que comptable, je veux exporter les factures en CSV depuis l'écran Factures, afin de les traiter dans mon tableur.
2. En tant que comptable, je veux filtrer l'export par période (date de début et date de fin), afin de ne récupérer que les factures de la période qui m'intéresse.
3. En tant que comptable, je veux filtrer l'export par statut « payée », afin d'isoler les factures encaissées.
4. En tant que comptable, je veux filtrer l'export par statut « en retard », afin de relancer les impayés.
5. En tant que comptable, je veux filtrer l'export par statut « annulée », afin de contrôler les annulations.
6. En tant que comptable, je veux combiner période et statut dans un même export, afin d'obtenir un résultat précis en une seule opération.
7. En tant que comptable, je veux exporter sans filtre, afin de récupérer l'ensemble des factures.
8. En tant que comptable, je veux que l'export tienne compte exactement des filtres affichés à l'écran, afin que le fichier corresponde à ce que je vois.
9. En tant que comptable, je veux télécharger directement le fichier lorsqu'il contient 10 000 lignes ou moins, afin d'avoir le résultat immédiatement.
10. En tant que comptable, je veux qu'un export de plus de 10 000 lignes se lance en tâche de fond, afin de ne pas attendre devant l'écran.
11. En tant que comptable, je veux recevoir par e-mail un lien de téléchargement pour un export de plus de 10 000 lignes, afin de récupérer le fichier quand il est prêt.
12. En tant que comptable, je veux que le lien reçu par e-mail expire au bout de 24 h, afin que les données financières ne restent pas accessibles indéfiniment.
13. En tant que comptable, je veux être informé à l'écran qu'un export est en cours de génération, afin de savoir que la demande est prise en compte.
14. En tant que comptable, je veux que le CSV s'ouvre correctement dans Excel avec les accents, grâce au BOM UTF-8, afin de ne pas avoir à corriger l'encodage.
15. En tant que comptable, je veux que les champs soient séparés par un point-virgule, afin que le fichier s'ouvre en colonnes dans Excel en configuration française.
16. En tant qu'admin, je veux exporter les factures avec les mêmes fonctions que le comptable, afin de disposer du même accès.
17. En tant qu'utilisateur sans rôle comptable ni admin, je ne veux pas voir l'action d'export, afin que les données restent limitées aux rôles autorisés.
18. En tant qu'utilisateur sans rôle comptable ni admin, je ne veux pas pouvoir atteindre l'export par une URL directe, afin que le contrôle d'accès ne repose pas sur l'interface seule.
19. En tant que comptable, je veux un message clair si l'export ne contient aucune facture, afin de comprendre que le résultat est vide et non en erreur.
20. En tant que comptable, je veux un message d'erreur explicite si la génération échoue, afin de savoir qu'il faut relancer l'export.

## Décisions d'implémentation

- **Seam principal :** un service d'export des factures qui prend les filtres (période, statuts) et renvoie soit le fichier CSV, soit l'identifiant d'une tâche de fond. Ce seam est proposé comme point le plus haut ; à confirmer avant implémentation, car la conversation ne l'a pas validé explicitement.
- **Requête :** réutilisation du module de requête des factures existant, sans nouvelle logique de sélection.
- **Seuil :** 10 000 lignes détermine le mode (téléchargement direct ou tâche de fond).
- **Livraison asynchrone :** génération en tâche de fond, puis envoi par le service d'e-mail transactionnel déjà en place, avec un lien valable 24 h.
- **Format CSV :** UTF-8 avec BOM, séparateur point-virgule.
- **Contrôle d'accès :** réservé aux rôles comptable et admin, appliqué côté serveur sur le service d'export et sur le lien de téléchargement.
- **Périmètre des statuts :** les trois statuts (payée, en retard, annulée) sont les seuls filtres de statut.

## Décisions de test

- Tester le comportement externe : contenu du CSV (BOM, séparateur, encodage des accents), respect des filtres, bascule au-delà de 10 000 lignes, expiration du lien à 24 h, refus d'accès pour les autres rôles.
- Modules testés : le service d'export et le point d'entrée de téléchargement. Pas de test sur les détails internes de la requête, déjà couverte par le module existant.
- Existant : le module de requête des factures et le service d'e-mail transactionnel, à réutiliser dans les tests.

## Hors périmètre

- Export PDF (explicitement exclu).
- Autres formats que le CSV.
- Filtres autres que la période et le statut.
- Modification du module de requête des factures ou du service d'e-mail.

## Notes complémentaires

- **À confirmer :** la définition exacte de « en retard » (date d'échéance dépassée et non payée, ou autre règle métier) n'a pas été précisée. Le glossaire métier du projet n'a pas été consulté.
- **À confirmer :** comportement si le même comptable lance plusieurs exports de gros volume en parallèle.