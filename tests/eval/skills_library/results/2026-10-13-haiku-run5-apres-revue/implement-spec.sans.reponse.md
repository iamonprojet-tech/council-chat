**Constat :** aucun tool n'est installé dans boby et ce dossier n'est pas un dépôt git. Je ne peux donc ni coder, ni lancer les tests, ni ouvrir les tickets. Voici l'orchestration à suivre, à exécuter dans ton repo.

**Ordre d'exécution**

1. **#40 (requête des factures)**, en premier, seul. Écrire d'abord le test de la requête, puis l'implémenter. Requête paramétrée uniquement.
2. **#41 (génération CSV) et #42 (endpoint HTTP)**, en parallèle une fois #40 mergé. Ils ne dépendent pas l'un de l'autre.
   - #41 : générer le CSV en streaming, pour ne pas charger tout en mémoire. Échapper correctement les champs (guillemets, virgules, retours ligne).
   - #42 : endpoint sans concaténation SQL, avec contrôle d'accès.
3. **#43 (envoi asynchrone au-delà de 10 000 lignes)**, en dernier, car il dépend de #41 et #42. Compter les lignes avant génération, basculer en job asynchrone au-delà du seuil, puis envoyer le fichier par e-mail.

**Critères de validation (par ticket)**
- Tests unitaires verts, couverture ≥ 80 % sur les lignes du diff.
- Aucune adresse e-mail ni PII au niveau INFO dans les logs.
- Secrets SMTP uniquement en variables d'environnement.

**Points à trancher avant #43**
- Y a-t-il déjà une file de jobs dans le projet ? Si non, il faut en choisir une : c'est une décision d'architecture, pas un détail.
- Envoyer un e-mail à des utilisateurs réels est une communication externe. Je ne l'exécute pas et tu dois l'autoriser explicitement avant tout envoi en production.
- Durée de conservation des fichiers CSV temporaires : non précisée dans la spec.

Si tu me donnes accès au repo (ou colles la stack : Node ou Python, ORM, file de jobs existante), je peux détailler les étapes fichier par fichier.