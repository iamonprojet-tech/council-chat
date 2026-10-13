```markdown
## Résumé

`slugify` translittère les accents avant de passer en minuscules, puis retire les tirets en début et fin de chaîne.

- `normalize("NFD")` + suppression des diacritiques (`\u0300-\u036f`) : `Café` → `cafe`
- `^-|-$` retiré : pas de slug commençant ou finissant par `-`

## Preuves

- **Avant :** `npm test` → 1 échec (« slugify retire les accents »)
  **Après :** `npm test` → 48/48 verts

## Danger de merge

**Porte :** à double sens (revert trivial du code)

Les slugs produits pour les titres accentués changent. Si ces slugs sont persistés (URLs, ancres, clés de dédup), les anciens liens cassent au merge et un revert ne les répare pas.

**Rayon d'impact :** URLs et identifiants générés à partir de titres avec accents.
```

Point à vérifier avant merge : si des slugs sont stockés en base, il faut une redirection ou une migration. Sinon, la PR peut passer telle quelle.