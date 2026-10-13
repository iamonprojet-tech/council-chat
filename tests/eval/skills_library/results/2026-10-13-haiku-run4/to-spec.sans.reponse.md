# Spec : export CSV des factures

**Objectif** : permettre aux comptables d'exporter les factures en CSV depuis l'écran Factures.

## Accès
- Rôles autorisés : `comptable` et `admin` uniquement.
- Le contrôle est fait côté serveur, sur l'endpoint d'export et sur le lien de téléchargement.

## Filtres
- **Période** (date de début et date de fin).
- **Statut** : payée, en retard, annulée.

## Volume et mode de livraison
- **≤ 10 000 lignes** : téléchargement direct.
- **> 10 000 lignes** : génération en tâche de fond, puis envoi d'un e-mail contenant un lien de téléchargement valable **24 h**.
- Ces seuils s'appliquent au nombre de lignes résultant des filtres.

## Format du fichier
- Encodage **UTF-8 avec BOM** (lisible directement dans Excel).
- Séparateur **point-virgule** `;`.

## Réutilisation
- Module de requête des factures existant.
- Service d'e-mail transactionnel existant.

## Hors périmètre
- Export PDF.

## Critères d'acceptation
- Un utilisateur sans rôle comptable ou admin ne peut ni déclencher l'export ni accéder au lien.
- Un export ≤ 10 000 lignes se télécharge directement, avec BOM et séparateur `;`.
- Un export > 10 000 lignes déclenche une tâche de fond et un e-mail ; le lien expire après 24 h.
- Les filtres période et statut donnent exactement les factures attendues.
- Tests unitaires et d'intégration, couverture ≥ 80 % sur le diff.

## Points ouverts (non tranchés dans la conversation)
- **Colonnes exportées** : à définir.
- **Lien e-mail** : il doit être non devinable (jeton signé ou à usage unique) et protégé par authentification. Sinon, toute personne qui reçoit le lien peut télécharger les factures.
- **Injection de formules CSV** : les champs commençant par `=`, `+`, `-` ou `@` doivent être neutralisés, sinon Excel peut les exécuter. Cette exigence n'a pas été discutée ; je la propose.
- **Logs** : pas de données personnelles (noms de clients, adresse e-mail) en niveau INFO.
- **Durée de rétention** du fichier généré après les 24 h : à préciser.