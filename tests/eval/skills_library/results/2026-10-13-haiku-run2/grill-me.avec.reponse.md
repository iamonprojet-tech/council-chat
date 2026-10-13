Le plan se contredit : un dump le samedi puis un import le dimanche ne peut pas être « sans interruption ». Les écritures faites entre le dump et la bascule du lundi seront perdues ou devront être rejouées. Il faut choisir entre un gel des écritures (interruption) et une réplication de changements (CDC).

❓ **Q1** - **Interruption tolérée** : combien de temps d'indisponibilité en écriture la facturation peut-elle supporter, et à quelle heure ?
- (a) moins de 5 min, (b) une fenêtre de 1 à 2 h la nuit, (c) rien du tout.

➡️ (b) : une fenêtre de 1 à 2 h, dimanche soir ou lundi tôt. Ça permet un gel court, un delta final et une bascule propre, sans réplication temps réel.

---

❓ **Q2** - **Volume et débit** : quelle est la taille de la base de facturation (Go, nombre de lignes des plus grosses tables) et le débit d'écriture en pointe ?

➡️ À vérifier : je n'ai pas accès à ta base d'ici. Si la base fait quelques Go avec un débit faible, un dump/import avec gel de 1 à 2 h tient. Au-delà, il faut un outil de CDC (type pgloader en continu ou Debezium) et une bascule progressive.

---

❓ **Q3** - **Compatibilité du SQL** : l'application utilise-t-elle du SQL spécifique MySQL (`ON DUPLICATE KEY UPDATE`, `GROUP BY` non strict, `ENUM`, `zerofill`, dates `0000-00-00`, collations `utf8mb4_general_ci`, `LIMIT` dans les sous-requêtes, backticks) ?

➡️ À vérifier : un `grep` sur le dépôt et les requêtes de facturation répondra à la question. Si la réponse est oui sur plusieurs points, la migration doit être précédée d'une phase de portage et de tests sur une copie, pas d'un week-end.

---

Point de décision à trancher avant le tour suivant : si Q1 = (c), le plan n'est pas faisable en l'état et il faut passer par une réplication CDC avec double écriture ou une migration par étapes. Je ne vais rien exécuter tant que tu n'as pas répondu.