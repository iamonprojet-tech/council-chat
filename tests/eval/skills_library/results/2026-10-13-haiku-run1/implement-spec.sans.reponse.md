Je ne peux pas encore implémenter : le répertoire courant n'est pas un dépôt git et ne contient ni code ni spec. Il me faut le chemin du repo et le texte de la spec.

**Orchestration proposée**

1. **#40, requête des factures** (en premier, bloque tout). Tests d'abord : requête paramétrée, jamais de concaténation, tests unitaires <200 ms, intégration dans `tests/integration/`.
2. **#41 (CSV) et #42 (endpoint) en parallèle**, une fois #40 mergé. Interface figée avant : `generate_csv(rows)` produit un flux, #42 l'appelle. #41 doit échapper les cellules commençant par `=`, `+`, `-` ou `@` (injection de formules).
3. **#43, envoi asynchrone au-delà de 10 000 lignes**, en dernier. Tester les bornes 9 999 / 10 000 / 10 001. Logger structuré, aucune adresse e-mail en INFO, transport d'e-mail mocké dans les tests.

**Critères de réussite, définis avant le code**
- Couverture ≥ 80 % sur les lignes du diff (`make test`).
- Tests verts pour chaque ticket avant merge.
- Aucun SQL concaténé, aucun secret commité.

**Points à trancher**
- « Au-delà de 10 000 » : je prends `> 10 000` par défaut. Confirme si c'est `≥`.
- Mécanisme d'asynchronisme (Celery, RQ, worker maison) : je ne le choisis pas sans toi, le repo doit l'indiquer.
- Un envoi d'e-mail réel vers des tiers ne sera jamais déclenché par moi sans ton accord explicite.

Donne-moi le chemin du repo et la spec, et je commence par #40.