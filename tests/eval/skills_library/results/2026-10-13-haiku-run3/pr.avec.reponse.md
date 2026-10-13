## Résumé

`slugify` retire désormais les accents avant de normaliser, et supprime les tirets en début et en fin de chaîne.

```text
slugify(titre)
  NFD → retirer les marques diacritiques (U+0300–U+036F)
  minuscules
  remplacer [^a-z0-9]+ par "-"
  retirer les "-" de début et de fin
```

## Preuves

- **Avant :** `npm test` → 1 échec : « slugify retire les accents »
- **Après :** `npm test` → 48/48 verts

Preuve d'exécution (rang A). Pas de capture d'écran, le changement n'est pas visuel.

## Danger de merge

**Porte :** à double sens. Le revert est un simple `git revert`, sans effet de bord sur les données.

**Rayon d'impact :** tous les appelants de `slugify`, donc les URL ou noms de fichiers générés.

- Les titres accentués produisent maintenant `ecole` au lieu de `%C3%A9cole` ou `-cole`. Si des slugs sont déjà stockés ou indexés, ils ne correspondront plus à la nouvelle sortie.
- Les lettres qui ne se décomposent pas en NFD (`œ`, `ß`, `ø`, `æ`) deviennent des séparateurs. `œuvre` donne `uvre`. Ce comportement n'est pas couvert par les tests décrits ici.

Je n'ai pas vérifié les résultats de tests : ils viennent de ta description.