## Titre

`fix(slugify): retirer les accents et les tirets en bordure`

## Description

`slugify` ne retirait pas les accents : `"Café éléphant"` donnait `"caf-l-phant"`. Le fix décompose les caractères en NFD, supprime les marques diacritiques (U+0300 à U+036F), puis applique la normalisation existante.

Changement de comportement en plus du fix des accents : les tirets en début et en fin de chaîne sont supprimés. Avant, `"  Titre !  "` donnait `"-titre-"`, maintenant `"titre"`.

## Tests

- Avant : `npm test` → 1 échec (« slugify retire les accents »)
- Après : `npm test` → 48/48 verts

## Points à vérifier

- Aucun test ne couvre explicitement la suppression des tirets en bordure. Je recommande d'en ajouter un, par exemple `slugify("  Titre !  ") === "titre"`, pour verrouiller ce changement de comportement.
- Le diff ne contient pas le test d'accents lui-même. S'il est dans le même commit, rien à faire ; sinon, le référencer dans la PR.