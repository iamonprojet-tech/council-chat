# Restauration des frontières de permissions et d'exécution

## Contrats vérifiables

### Activation MCP

- Activer ou désactiver une intégration ne confère aucun scope.
- Toute mutation d'activation sans liste de scopes explicite révoque les scopes
  précédents (`grantedScopes: []`); seule une liste explicite peut en accorder.
- `fs:read` et `fs:write` sont ajoutés et retirés indépendamment.
- L'état vide (`enabled: true`, `grantedScopes: []`) est persistant et restaurable.
- Le contrat est identique pour toutes les intégrations du registre.

### Agentique et Projet lecture seule

- Quand le containment egress est requis, le CLI pilote ne s'exécute jamais sur l'hôte.
- Il s'exécute via `runInSandbox`, sur un daemon Docker rootless, avec `noSudo`, un
  workspace de transport monté en lecture seule et l'egress limité au gateway dédié.
- La clé fournisseur reste dans le sidecar gateway; la cage ne reçoit qu'un token de run.
- L'absence de clé, d'image, de daemon rootless ou de lifecycle sain ferme l'exécution.
- Une réponse texte terminale n'est acceptée que si la cage termine avec code `0`,
  sans signal ni annulation; seule la capture d'un appel d'outil autorisé peut
  provoquer son arrêt interne après teardown causal prouvé.
- Les outils Projet lecture seule restent limités à `fs:read`; le CLI en cage n'obtient
  aucun montage en écriture du projet.
- Le mode `READ_ONLY` est persisté avec le run, lié à la confirmation HMAC du plan et
  conservé lors d'une reprise ou d'une récupération; aucune reprise ne peut l'élargir
  en `WRITE`.
- Une récupération relit sa source au moment de la décision et exige que sa frontière
  courante soit identique à la frontière source signée et à celle du remplacement.

### WorkOrder

- Un WorkOrder sandbox approuvé passe par le même `runInSandbox` et son lease/journal
  causal; aucune commande Docker mutatrice ne vit dans l'executor WorkOrder.
- L'exécution se fait dans un worktree jetable, au travers du courier scellé RW.
- Le dépôt cible ne reçoit aucune écriture avant la décision humaine d'application.
- Avant consommation de l'approbation, le préflight initialise et réconcilie le
  lifecycle autoritaire, vérifie le daemon rootless, les images et les clés de
  l'agent ainsi que du reviewer lorsque la contre-revue est active, puis valide Git.
- `runInSandbox` revalide le même lifecycle à l'usage; aucune lecture d'un simple
  drapeau `ready` ne remplace cette vérification.
- Annulation, timeout, transport inconnu ou nettoyage non prouvé ne deviennent jamais
  un succès et ne déclenchent aucun repli hôte.
- Une annulation ou une défaillance de la cage reviewer force le run en erreur,
  nettoie le worktree ou le met en quarantaine, et rend l'application impossible.

## Preuves requises

- Tests de contrat API/UI et restauration de l'état MCP.
- Tests unitaires fail-closed des deux transports et de leurs options d'isolation.
- Tests LIVE sur un daemon rootless jetable dédié, avec workspaces jetables et preuve
  d'absence de ressources Docker résiduelles. Une suite ignorée faute de daemon ne vaut
  pas preuve et impose un verdict `BLOCKED` pour la preuve concernée.
