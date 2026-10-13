Le plan tel qu'écrit ne tient pas l'objectif « sans interruption » : un dump samedi puis une bascule lundi perd toutes les écritures faites entre le dump et la bascule. Il faut soit une fenêtre d'arrêt en écriture, soit une réplication CDC pendant la migration. Je n'ai pas accès à ton dépôt ni à ta prod ici, donc les faits techniques ci-dessous sont **à vérifier**.

❓ **Q1** - **Interruption acceptable ?** : Tu veux zéro coupure, mais le dump → import → bascule décrit une fenêtre d'arrêt. Quelle interruption max les clients tolèrent-ils ? (a) zéro écriture perdue sans arrêt visible, (b) quelques minutes d'arrêt en écriture à une heure creuse, (c) une fenêtre de plusieurs heures le week-end.

➡️ (b). Une coupure de quelques minutes en écriture à une heure creuse est réaliste et bien plus sûre qu'une réplication CDC cross-moteur sur une base de facturation. Si le SLA interdit même ça, il faut CDC (Debezium ou AWS DMS) avec double-écriture ou bascule par drain, ce qui est nettement plus lourd.

---

❓ **Q2** - **Volume et taux d'écriture** : Quelle taille fait la base, et combien d'écritures par minute en heure creuse et en pointe (factures, paiements, webhooks Stripe, etc.) ?

➡️ À vérifier. Si la base tient en quelques Go avec une faible écriture, un dump/restore de quelques minutes à une heure tient. Au-delà, la fenêtre d'arrêt grossit et il faut revoir le plan.

---

❓ **Q3** - **Couplage au dialecte MySQL** : Le code applicatif et les migrations utilisent-ils des spécificités MySQL ? (`ON DUPLICATE KEY`, `AUTO_INCREMENT`, `TINYINT(1)` comme booléen, `ENUM`, `zero dates`, collations `_ci`, `GROUP BY` non strict, `LIMIT` dans les sous-requêtes, procédures stockées, triggers).

➡️ Supposer oui. Faire un audit du code et du schéma avant tout, et tester le schéma converti (pgloader ou équivalent) sur une copie de prod. C'est la source la plus fréquente d'échecs le lundi matin.

---

❓ **Q4** - **Test de répétition** : As-tu déjà exécuté la migration complète sur une copie récente, chronométrée, avec les vérifications de données (comptes, sommes de factures, échantillons) ?

➡️ Non, et c'est le prérequis. Trois répétitions chronométrées au minimum. La durée réelle de la fenêtre d'arrêt se mesure là, pas sur le papier.

---

❓ **Q5** - **Plan de retour arrière** : Si la bascule échoue lundi à 10h, que fait-on ? Qui décide, à partir de quel seuil, et comment on réconcilie les écritures faites sur PostgreSQL pendant l'essai ?

➡️ Définir avant le week-end : une heure limite de décision (ex. dimanche 22h), un rollback vers MySQL resté en lecture seule et intact, et un script de rejeu des écritures si PostgreSQL a déjà reçu des données. Sans ça, le plan n'a pas de sortie.

---

**Frontière suivante** (dépend de Q1 et Q2) : la stratégie exacte (dump+arrêt, ou CDC), le choix de l'outil (pgloader, DMS, Debezium) et le calendrier de facturation (évite-t-on une date d'émission ou de prélèvement le lundi ?). Réponds aux Q1 à Q5 et je pose le tour suivant.