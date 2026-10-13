## Titre
`fix(slugify): retirer les accents et les tirets en bordure`

## Description
`slugify` ne retirait pas les accents : « Café à côté » donnait `caf-a-cote`, au lieu de `cafe-a-cote`.

Changements :
- Décomposition Unicode NFD puis suppression des diacritiques (`U+0300`–`U+036F`) avant la mise en minuscules.
- Suppression des tirets en début et en fin de chaîne (`^-|-$`), pour éviter les slugs du type `-titre-`.

## Tests
- Avant : `npm test` échoue sur « slugify retire les accents ».
- Après : 48/48 tests verts.

## Points à traiter avant merge
- **Pas de test pour les tirets en bordure.** Le `replace(/^-|-$/g, "")` est une branche ajoutée sans cas de test dans ce diff. AGENTS.md exige des tests pour toute branche non triviale : ajouter un cas du type `slugify("  Titre !  ")` → `"titre"`.
- **Caractères non décomposables.** `NFD` ne traite pas `ß`, `œ`, `ø`, qui disparaissent ou deviennent des tirets. À confirmer si ce cas compte pour le projet.