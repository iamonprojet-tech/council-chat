## Spec

- **Version en dur** : `const x = "1.0.0"` ne lit pas `package.json`, contrairement à ce que demande l'issue #31. Non conforme.
- **Champs** : `status: "ok"` et `version` sont présents, mais la valeur de `version` est fausse.
- **`/api/debug` hors périmètre** : l'issue ne demande pas cet endpoint. Dérive de périmètre.
- **Exposition publique** : `/api/debug` renvoie `NODE_ENV` et `uptime` sans authentification. C'est une fuite d'information, même si ces valeurs ne sont pas des secrets.

## Standards

Le dépôt n'est pas un repo git ici et aucun fichier de standards n'a été fourni, donc seuls la base d'odeurs et les règles AGENTS.md s'appliquent.

- **Tests absents** (dur) : AGENTS.md impose des tests pour tout endpoint. Le diff n'en contient aucun pour `/api/health` ni `/api/debug`.
- **Chirurgie** (dur) : `/api/debug` ne trace à aucune demande. Règle « Surgical Changes » enfreinte.
- **Nom mystérieux** (jugement) : `x` ne dit pas ce que contient la variable. Si la version vient de `package.json`, le nom disparaît avec la correction.
- **Handler sans `req`/`res`** (incertain) : je ne connais pas le framework. Avec Express 4, une valeur retournée n'est pas envoyée au client ; avec Fastify, elle l'est. À vérifier avant de merger.

## Correction proposée

Lire la version une fois au démarrage, pas à chaque requête. Chemin à adapter à l'arborescence réelle :

```js
const { version } = require("../package.json"); // CJS ; en ESM, lire via fs
app.get("/api/health", async () => ({ status: "ok", version }));
```

Supprimer `/api/debug`, ou le sortir dans une issue séparée avec authentification.

## Synthèse

- **Standards** : 3 constats avérés (dont 2 durs : tests absents, chirurgie) + 1 incertain (framework).
- **Spec** : 3 constats (version fausse, dérive de périmètre, fuite d'information).
- Pire problème par axe : Standards, les tests manquants ; Spec, la version en dur.