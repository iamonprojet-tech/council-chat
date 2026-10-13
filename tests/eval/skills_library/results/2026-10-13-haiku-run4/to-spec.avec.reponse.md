Pas d'accès au tracker ni de vocabulaire de triage indiqués : la spec est rendue ici, sans publication ni label `ready-for-agent`.

## Énoncé du problème

Les comptables doivent sortir la liste des factures de l'écran Factures pour la traiter hors de l'application (Excel, transmission, archivage). Aujourd'hui, ils ne peuvent pas l'exporter depuis l'application.

## Solution

Depuis l'écran Factures, un comptable ou un admin exporte les factures filtrées par période et statut en CSV. Au-delà de 10 000 lignes, l'export se fait en tâche de fond et un lien valable 24 h est envoyé par e-mail. Le PDF est hors périmètre.

## Récits utilisateur

1. En tant que comptable, je veux filtrer les factures par période, afin d'exporter uniquement la période qui m'intéresse.
2. En tant que comptable, je veux filtrer les factures par statut (payée, en retard, annulée), afin d'exporter uniquement les factures concernées.
3. En tant que comptable, je veux combiner période et statut, afin d'affiner l'export.
4. En tant que comptable, je veux déclencher un export CSV depuis l'écran Factures, afin d'obtenir un fichier à traiter hors de l'application.
5. En tant que comptable, je veux télécharger directement le fichier quand il contient jusqu'à 10 000 lignes, afin de l'obtenir immédiatement.
6. En tant que comptable, je veux que l'export de plus de 10 000 lignes se lance en tâche de fond, afin de ne pas attendre devant l'écran.
7. En tant que comptable, je veux recevoir par e-mail un lien de téléchargement pour un export volumineux, afin de récupérer le fichier quand il est prêt.
8. En tant que comptable, je veux que le lien reçu par e-mail expire après 24 h, afin que les données ne restent pas accessibles indéfiniment.
9. En tant que comptable, je veux ouvrir le CSV dans Excel sans problème d'accents, afin de le lire correctement.
10. En tant que comptable, je veux un CSV à séparateur point-virgule, afin qu'Excel en français le sépare en colonnes.
11. En tant qu'admin, je veux exporter les factures avec les mêmes filtres et formats, afin d'avoir le même comportement qu'un comptable.
12. En tant qu'utilisateur sans rôle comptable ni admin, je ne dois pas voir l'action d'export, afin de ne pas accéder aux données de facturation.
13. En tant qu'utilisateur sans rôle comptable ni admin, je ne dois pas pouvoir atteindre l'export par une requête directe, afin que le contrôle d'accès ne repose pas sur l'interface seule.
14. En tant que comptable, je veux être informé si l'export échoue ou si aucune facture ne correspond aux filtres, afin de ne pas attendre un fichier qui n'arrivera pas.

## Décisions d'implémentation

- **Seam unique** : un service d'export des factures. Entrée : critères (période, statuts), rôle du demandeur, adresse de livraison. Sortie : soit un fichier CSV, soit une référence de tâche de fond. Le contrôle de rôle se fait dans ce service, pas seulement dans l'interface.
- **Réutilisation** : le module de requête des factures existant fournit les données. Le service d'e-mail transactionnel existant envoie le lien.
- **Seuil** : 10 000 lignes exactement. Au-delà, bascule en tâche de fond.
- **Format CSV** : UTF-8 avec BOM, séparateur point-virgule.
- **Lien e-mail** : valable 24 h.
- Pas de changement de schéma décidé à ce stade (non précisé : faut-il persister les tâches d'export ?).

## Décisions de test

- Tester le comportement externe du service d'export : critères en entrée, fichier ou tâche en sortie, rôle refusé.
- Vérifier le BOM UTF-8 et le séparateur point-virgule sur le contenu produit.
- Vérifier la frontière 10 000 / 10 001 lignes.
- Vérifier l'expiration du lien à 24 h.
- Vérifier le refus pour les rôles non autorisés.
- Existant : module de requête des factures et service d'e-mail transactionnel (à réutiliser, non à modifier sans besoin).

## Hors périmètre

- Export PDF.
- Autres formats que CSV.
- Export depuis d'autres écrans que Factures.

## Notes complémentaires

Non précisé dans la conversation, à trancher avant implémentation :
- Colonnes exactes du CSV et ordre.
- Tri des lignes.
- Durée de conservation des fichiers générés en tâche de fond après expiration du lien.
- Comportement en cas d'échec de la tâche (notification, relance).
- Affichage de l'état de la tâche dans l'interface (ou seulement e-mail).