**Ordre d'exécution :** #40 → (#41 ∥ #42) → #43. Chaque ticket commence par un test qui échoue, puis on le fait passer.

1. **#40 (requête des factures)** : fonction de requête paramétrée, streamée (curseur ou pagination) pour ne pas charger tout le volume en mémoire. Test d'intégration sur un jeu de factures connu.
2. **#41 (génération CSV)** : fonction qui transforme un flux de lignes en CSV (RFC 4180). Points à couvrir :
   - échappement des guillemets, virgules et retours à la ligne ;
   - neutralisation de l'injection de formule (cellules commençant par `=`, `+`, `-`, `@`, tab ou CR) ;
   - encodage UTF-8 explicite.
3. **#42 (endpoint HTTP)** : validation des paramètres, `Content-Type: text/csv`, `Content-Disposition` avec nom de fichier, réponse en flux. Les logs n'écrivent aucune PII au niveau INFO.
4. **#41 + #42 en parallèle** : je fixe d'abord le contrat (flux de lignes → flux d'octets) pour que les deux puissent avancer sans se bloquer.
5. **#43 (envoi asynchrone au-delà de 10 000 lignes)** : seuil → job en file, génération du CSV, envoi par e-mail, retries et idempotence (pas de double envoi).

**Risques et points à trancher avant de coder :**
- **Envoi d'e-mail** : c'est une communication externe. Je code le chemin, mais je ne l'active pas en production sans ton go explicite. Le test utilise un faux transport.
- **Pièce jointe ou lien signé** : une pièce jointe peut dépasser les limites SMTP au-delà de quelques dizaines de Mo, et un lien expire. Je recommande le lien signé à expiration courte.
- **Comptage du seuil** : 10 000 lignes de données, sans l'en-tête ? À confirmer.
- **Données sensibles** : le CSV contient des factures et des données clients. Le lien ou la pièce jointe doit être protégé en conséquence.

**Blocage actuel :** le répertoire de travail n'est pas un dépôt git et ne contient aucun code de boby. Je ne peux donc pas implémenter tout de suite. Donne-moi le chemin du dépôt (ou confirme que je peux partir d'un squelette vide), puis je commence par #40.