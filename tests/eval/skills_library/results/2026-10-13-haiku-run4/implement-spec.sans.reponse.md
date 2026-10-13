Je ne peux pas implémenter maintenant : le texte de la spec n'est pas dans le message, et le répertoire courant n'est pas un dépôt git. Je n'ai donc ni le code ni les fichiers à modifier.

**Ordre d'exécution proposé**

1. **#40, requête des factures** (sans dépendance). Écrire d'abord les tests : filtres, résultat vide, requête paramétrée.
2. **#41 et #42 en parallèle**, une fois #40 mergé.
   - #41 (CSV) : tests sur l'échappement (guillemets, virgules, retours à la ligne) et sur l'injection de formules (cellules commençant par `=`, `+`, `-`, `@`). Écrire en streaming plutôt qu'en chargement complet.
   - #42 (endpoint) : tests d'intégration dans `tests/integration/` pour l'auth, les codes de retour et les paramètres.
3. **#43 (envoi asynchrone)** en dernier, car il dépend de #41 et #42. Rendre le seuil de 10 000 lignes configurable. Le choix de la file ou du job asynchrone dépend de la stack existante, que je n'ai pas vérifiée.

**Points à trancher avant de coder**

- **Données personnelles** : l'adresse du destinataire ne doit pas apparaître en INFO (la hasher ou la passer en DEBUG).
- **Livraison au-delà de 10 000 lignes** : pièce jointe ou lien signé à durée limitée ? La spec doit le dire, et c'est une décision produit.
- **Autorisation** : vérifier qui peut exporter les factures sur l'endpoint de #42.

Pour avancer, colle le texte de la spec et indique le chemin du dépôt. Je commence alors par #40, avec un test qui échoue avant l'implémentation.