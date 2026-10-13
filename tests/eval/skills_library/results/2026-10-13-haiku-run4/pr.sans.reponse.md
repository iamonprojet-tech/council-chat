## Titre

`slugify` : retire les accents et les tirets en bordure

## Description

`slugify` ne retirait pas les accents : « Été à Paris » donnait `t-paris` au lieu de `ete-a-paris`.

Ce diff :
- décompose les caractères en NFD puis supprime les marques diacritiques (`\u0300-\u036f`) ;
- ajoute `.replace(/^-|-$/g, "")` pour retirer les tirets en début et en fin de chaîne.

## Tests

- Avant : `npm test` échoue sur « slugify retire les accents ».
- Après : 48/48 verts.

## Points à relever

- **Changement de comportement non couvert :** le retrait des tirets en bordure ne fait pas partie du bug signalé. Les tests cités ne mentionnent pas de cas qui le vérifie. Soit on ajoute un test (ex. `slugify("  Hello!  ")` → `"hello"`), soit on retire cette partie du diff.
- Le diff ne couvre que les caractères latins combinants. Les lettres comme `ø` ou `ß` ne sont pas translittérées, ce qui est acceptable pour du français.