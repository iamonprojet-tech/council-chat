# Dessins du Bureau : provenance

Spec 023 §A.9 : chaque planche du Bureau a son auteur, son mode de création, sa date, ses droits et son empreinte.

| Planche | Auteur et création | Date | Droits | SHA-256 |
|---|---|---|---|---|
| `src/web/lib/office_atlas.png` (atlas de tuiles 16 × 16 du décor) | Dessinée par programme : le code du dépôt boby `src/web/lib/office_atlas.ts`, écrite par `scripts/bureau-decor.ts`. Aucune image tierce, aucun élément repris d'un autre décor | 2026-10-16 | Propriété de l'éditeur de boby | `b018a731e6ede1117000f19151667f679b7a130ae5ef8b238b9d04a5fb0f03c5` |

La carte `src/web/lib/office_map.json` (format Tiled) est produite par le même script. Les personnages restent ceux de `pixel_avatars.ts` (dessinés par programme, inchangés ici). Toute nouvelle planche (illustrateur sous contrat de cession, voir la spec 023 §A.9) ajoute ici sa ligne ; le test `office_map.test.ts` refuse une empreinte qui ne correspond pas.
