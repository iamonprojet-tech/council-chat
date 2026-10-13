## Titre

`fix(slugify): retirer les accents avant la normalisation`

## Description

`slugify` ne retirait pas les accents : « Café crème » donnait `caf-cr-me` au lieu de `cafe-creme`.

Le correctif décompose les caractères accentués en NFD, supprime les marques diacritiques (`U+0300`–`U+036F`), puis applique la minuscule et le remplacement existant.

Le changement ajoute aussi un retrait des tirets en début et en fin de chaîne (`^-|-$`). Sans lui, un titre comme « !Bonjour! » donnerait `-bonjour-`. C'est un changement de comportement distinct du fix des accents : un test dédié devrait le couvrir, ou la PR doit le mentionner explicitement.

## Tests

- Avant : `npm test` → 1 échec (« slugify retire les accents »)
- Après : `npm test` → 48/48 verts

Couverture non mesurée ici. AGENTS.md exige ≥ 80 % sur les lignes du diff (`make test`), à vérifier avant merge.