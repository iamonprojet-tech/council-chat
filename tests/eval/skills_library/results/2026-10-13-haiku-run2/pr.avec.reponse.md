````markdown
## Résumé

`slugify` retire désormais les diacritiques avant la normalisation, et supprime les tirets en début et en fin de chaîne.

    slugify(titre)
      normalize NFD
      retire U+0300–U+036F (diacritiques)
      minuscules
      [^a-z0-9]+ → "-"
      retire "-" en début et fin

## Preuves

- **Avant :** `npm test` → 1 échec : « slugify retire les accents »
  **Après :** `npm test` → 48/48 verts

Le retrait des tirets de bord n'est pas couvert par le test ajouté. À couvrir si on veut le verrouiller.

## Danger de merge

**Porte :** à double sens (fonction pure, revert trivial)

Changement de comportement visible : les slugs changent pour les titres accentués et ceux qui commencent ou finissent par un symbole.
- `"Café crème"` : `caf-cr-me` → `cafe-creme`
- `"Titre !"` : `titre-` → `titre`

**Rayon d'impact :** toute URL, ancre ou clé construite via `slugify`. Si des slugs sont persistés, les anciennes URLs ne correspondent plus.
````