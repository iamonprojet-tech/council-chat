// Icônes pixel 9 × 9 des bulles du bureau, dessinées pour boby dans la palette de
// la scène (encre, terracotta, feuille, bleu, ocre, écran). Données seulement.

import type { BubbleIcon } from "./bureau_live.ts";
import type { Grid } from "./pixel_avatars.ts";

// Contour à l'encre du texte de la bulle (`currentColor`) : il suit le thème et l'attente d'accord.
// `p` (papier) sans couleur : le fond de la bulle passe au travers, en clair comme en sombre.
const PAL: Record<string, string> = {
  k: "currentColor", t: "#b5512f", g: "#5e8c4a", b: "#4f6d8f", o: "#c9963e", s: "#a9d0de", m: "#3b3a40",
};

const ART: Record<BubbleIcon, string[]> = {
  lire: [
    ".........",
    ".kk...kk.",
    "kppk.kppk",
    "kbbpkbbpk",
    "kpppkpppk",
    "kbbpkbbpk",
    "kpppkpppk",
    ".kkkkkkk.",
    ".........",
  ],
  ecrire: [
    "......kk.",
    ".....kttk",
    "....kttk.",
    "...kttk..",
    "..kttk...",
    ".kotk....",
    ".kok.....",
    "kk.......",
    ".........",
  ],
  commande: [
    "kkkkkkkkk",
    "kmmmmmmmk",
    "kmgmmmmmk",
    "kmmgmmmmk",
    "kmgmmmmmk",
    "kmmmmggmk",
    "kmmmmmmmk",
    "kkkkkkkkk",
    ".........",
  ],
  chercher: [
    ".kkk.....",
    "kssskk...",
    "ksppsk...",
    "kspssk...",
    ".kkkkk...",
    "....kok..",
    ".....kok.",
    "......kk.",
    ".........",
  ],
  web: [
    "..kkkkk..",
    ".kbgbbgk.",
    "kgggbbbbk",
    "kbgbbggbk",
    "kbbbbgggk",
    "kbbgbbgbk",
    ".kbbbbbk.",
    "..kkkkk..",
    ".........",
  ],
  reflechir: [
    ".........",
    "..kkkkk..",
    ".kpppppk.",
    "kpkpkpkpk",
    ".kpppppk.",
    "..kkkkk..",
    "...kk....",
    "..kk.....",
    ".........",
  ],
  attendre: [
    "kkkkkkkkk",
    ".k.....k.",
    "..koook..",
    "...kok...",
    "....k....",
    "...k.k...",
    "..k.o.k..",
    ".koooook.",
    "kkkkkkkkk",
  ],
  refuse: [
    "..ttttt..",
    ".tt...tt.",
    "tt...ttt.",
    "t...ttt.t",
    "t..ttt..t",
    "t.ttt...t",
    ".ttt..tt.",
    "..ttttt..",
    ".........",
  ],
  livrer: [
    ".kkk.....",
    "koookkkkk",
    "koooooook",
    "kooooogok",
    "koooogook",
    "kogoogook",
    "koogooook",
    "kkkkkkkkk",
    ".........",
  ],
};

export const ICONS: Record<BubbleIcon, Grid> = Object.fromEntries(
  Object.entries(ART).map(([k, rows]) => [k, rows.map((r) => [...r].map((ch) => PAL[ch] ?? null))]),
) as Record<BubbleIcon, Grid>;
