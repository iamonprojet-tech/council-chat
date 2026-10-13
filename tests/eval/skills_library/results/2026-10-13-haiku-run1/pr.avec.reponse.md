```markdown
## Résumé

`slugify` supprime maintenant les accents avant de convertir en slug, et retire les tirets en début et fin de chaîne :

```diff
 export function slugify(titre: string): string {
-  return titre.toLowerCase().replace(/[^a-z0-9]+/g, "-");
+  return titre.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
+    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
 }
```

Effet : `"Déjà vu"` donne `deja-vu` au lieu de `d-j-vu`.

## Preuves

- **Avant :** `npm test` → 1 échec (« slugify retire les accents »)
  **Après :** `npm test` → 48/48 verts

## Danger de merge

**Porte :** à double sens (revert simple, fonction pure)

Les slugs déjà générés pour des titres accentués changent. Si ces slugs sont stockés en base ou servent d'URL publiques, les liens existants cassent.

**Rayon d'impact :** tous les appelants de `slugify` (URLs, clés de stockage, éventuels tests de snapshot), non vérifiés depuis ce diff.
```

Avant de merger, vérifie qu'aucun slug persistant n'est généré par `slugify`. Si c'est le cas, il faut une migration ou une redirection.