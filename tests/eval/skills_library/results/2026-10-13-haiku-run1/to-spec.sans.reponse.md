# Spec : export CSV des factures

**Objectif** : permettre aux comptables d'exporter les factures en CSV depuis l'écran Factures.

**Accès** : rôles `comptable` et `admin` uniquement.

**Filtres**
- Période
- Statut : payée, en retard, annulée

**Comportement d'export**
- Jusqu'à 10 000 lignes : téléchargement direct.
- Au-delà de 10 000 lignes : génération en tâche de fond, puis envoi d'un lien par e-mail valable 24 h.

**Format du fichier**
- Encodage UTF-8 avec BOM (compatibilité Excel).
- Séparateur point-virgule.

**Réutilisation**
- Module de requête des factures existant.
- Service d'e-mail transactionnel existant.

**Hors périmètre**
- Export PDF.

**Points non tranchés**
1. Le seuil de 10 000 s'applique-t-il au nombre de lignes après filtres ? (Je suppose oui.)
2. Sur quelle date porte le filtre « période » : émission, échéance ou paiement ?
3. « En retard » est-il un statut stocké ou calculé (échéance dépassée et non payée) ?
4. Peut-on sélectionner plusieurs statuts à la fois ?
5. Quelles colonnes figurent dans le CSV ?
6. Que se passe-t-il quand le lien de 24 h expire ? Faut-il relancer l'export ?
7. Comportement en cas d'échec de la génération en tâche de fond : notification, nouvel essai ?