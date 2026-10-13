# Spec : export CSV des factures

**Objectif** : permettre aux comptables d'exporter les factures en CSV depuis l'écran Factures.

**Accès** : rôles `comptable` et `admin` uniquement. Les autres rôles ne voient pas l'action.

**Filtres**
- Période (date de début et date de fin)
- Statut : payée, en retard, annulée

**Format du fichier**
- CSV en UTF-8 avec BOM (compatibilité Excel)
- Séparateur : point-virgule
- Colonnes : non définies, à confirmer

**Livraison selon le volume**
- Jusqu'à 10 000 lignes : téléchargement direct.
- Au-delà : génération en tâche de fond, puis envoi par e-mail d'un lien valable 24 h.

**Hors périmètre** : export PDF.

**Réutilisation prévue** (non vérifié dans le code, à confirmer) : le module de requête des factures existant et le service d'e-mail transactionnel en place.

**Points ouverts**
1. Liste et ordre des colonnes exportées.
2. Format des dates de période, et comportement si la période est vide.
3. Séparateur décimal des montants (virgule ou point).
4. Nom du fichier exporté.
5. Le seuil de 10 000 s'applique-t-il avant ou après application des filtres ?
6. Le lien e-mail est-il réservé à l'utilisateur qui a demandé l'export ? Est-il à usage unique ?
7. Faut-il journaliser les exports (qui, quand, quels filtres) ?

**Critères de validation**
- Un export de moins de 10 000 lignes se télécharge directement et s'ouvre dans Excel avec les accents corrects.
- Un export au-delà de 10 000 lignes envoie un e-mail avec un lien qui expire à 24 h.
- Un utilisateur sans les rôles comptable ou admin reçoit un refus.