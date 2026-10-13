# Spec : export CSV des factures

**Objectif** : permettre aux comptables d'exporter les factures en CSV depuis l'écran Factures.

**Accès** : rôles `comptable` et `admin` uniquement. Les autres rôles ne voient pas l'action.

**Filtres**
- Période (plage de dates).
- Statut : payée, en retard, annulée.

**Format**
- UTF-8 avec BOM (compatibilité Excel).
- Séparateur `;`.
- Hors périmètre : PDF.

**Seuil de livraison**
- Jusqu'à 10 000 lignes : téléchargement direct.
- Au-delà : génération en tâche de fond, puis envoi d'un lien par e-mail valable 24 h.

**Réutilisation**
- Module de requête des factures existant.
- Service d'e-mail transactionnel existant.

**Critères d'acceptation**
1. Un comptable ou admin peut filtrer par période et statut, puis télécharger le CSV.
2. Le fichier s'ouvre dans Excel sans erreur d'encodage et avec les colonnes séparées par `;`.
3. Un export de plus de 10 000 lignes ne bloque pas l'interface. Le destinataire reçoit un e-mail avec un lien valable 24 h.
4. Un rôle non autorisé reçoit un refus (403 ou équivalent) sur l'endpoint.
5. Tests unitaires et d'intégration sur le seuil de 10 000 lignes, les filtres et le contrôle d'accès.

**Points à confirmer avant implémentation**
- Définition exacte de « en retard » (échéance dépassée et non payée, ou autre règle métier).
- Colonnes du CSV (non définies dans la discussion).
- Le lien de 24 h est-il à usage unique ou réutilisable pendant sa validité ?
- Le lien est-il envoyé uniquement à l'utilisateur qui a demandé l'export ?
- Non vérifié : l'existence réelle du module de requête et du service d'e-mail mentionnés dans la conversation. Je ne les ai pas contrôlés dans le code.