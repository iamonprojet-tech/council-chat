// Avatar pixel de l'utilisateur (le chef du bureau, spec 023 A.2 quater) :
// quelques choix guidés parmi nos propres palettes, aucun asset externe, aucune
// photo. La description (des identifiants de choix) reste dans ce navigateur.

import type { Frame, Grid, Look, Pose, Style } from "./pixel_avatars.ts";
import { PORTRAIT_H, recipeOf, spriteOf } from "./pixel_composer.ts";

/** Teints : clair et son ombre. */
export const SKINS: ReadonlyArray<readonly [string, string]> = [
  ["#F3D2B5", "#DDB696"], ["#E8B796", "#CF9A78"], ["#D9A27E", "#BF8763"],
  ["#B07A55", "#93623F"], ["#8C5B3D", "#73472D"], ["#5E3B27", "#4A2D1D"],
];
/** Cheveux : couleur et son ombre. */
export const HAIRS: ReadonlyArray<readonly [string, string]> = [
  ["#2B1D16", "#1A110C"], ["#5A3A28", "#452C1E"], ["#8A4A2A", "#6E3A20"],
  ["#D9B266", "#B8913F"], ["#9A948C", "#7D7770"], ["#B5512F", "#954D24"],
];
/** Hauts : couleur et son ombre. */
export const TOPS: ReadonlyArray<readonly [string, string]> = [
  ["#2F6B5A", "#245446"], ["#3B4A6B", "#2E3A55"], ["#B5512F", "#9F4528"],
  ["#C9963E", "#A87A2C"], ["#6B7A36", "#56632A"], ["#55555F", "#43434B"],
];
/** Coiffures proposées, dans l'ordre de l'éditeur. */
export const STYLES: ReadonlyArray<{ id: Style; label: string }> = [
  { id: "short", label: "Courts" },
  { id: "pixie", label: "Coupe garçonne" },
  { id: "bob", label: "Carré" },
  { id: "bun", label: "Chignon" },
  { id: "twobuns", label: "Deux chignons" },
  { id: "curly", label: "Bouclés courts" },
  { id: "curlylong", label: "Bouclés longs" },
  { id: "beanie", label: "Bonnet" },
];

export interface UserAvatar {
  skin: number;
  hair: number;
  style: Style;
  top: number;
  glasses: boolean;
}

export const DEFAULT_AVATAR: UserAvatar = { skin: 1, hair: 1, style: "short", top: 1, glasses: false };
export const AVATAR_KEY = "boby.bureau.avatar.v1";

const inRange = (v: unknown, n: number): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) < n;

/** Lecture tolérante : une valeur abîmée ou étrangère redonne l'avatar par défaut. */
export function parseAvatar(raw: string | null): UserAvatar {
  try {
    const a = JSON.parse(raw ?? "null") as Partial<UserAvatar> | null;
    if (
      a && inRange(a.skin, SKINS.length) && inRange(a.hair, HAIRS.length) && inRange(a.top, TOPS.length) &&
      STYLES.some((s) => s.id === a.style) && typeof a.glasses === "boolean"
    ) return { skin: a.skin, hair: a.hair, style: a.style as Style, top: a.top, glasses: a.glasses };
  } catch { /* abîmée */ }
  return DEFAULT_AVATAR;
}

export function loadAvatar(store: Pick<Storage, "getItem">): UserAvatar {
  try { return parseAvatar(store.getItem(AVATAR_KEY)); } catch { return DEFAULT_AVATAR; }
}

export function saveAvatar(store: Pick<Storage, "setItem">, a: UserAvatar): void {
  try { store.setItem(AVATAR_KEY, JSON.stringify(a)); } catch { /* quota */ }
}

/** Tirage au hasard ; `rnd` renvoie un nombre dans [0, 1[. */
export function randomAvatar(rnd: () => number): UserAvatar {
  const pick = (n: number): number => Math.floor(rnd() * n);
  return { skin: pick(SKINS.length), hair: pick(HAIRS.length), style: STYLES[pick(STYLES.length)].id, top: pick(TOPS.length), glasses: rnd() < 0.5 };
}

/** Le terracotta de l'interface marque « vous » ; il n'est la couleur d'aucune IA. */
export const YOU_COLOR = "#B5512F";

export function avatarLook(a: UserAvatar, name: string): Look {
  const [skin, skinS] = SKINS[a.skin];
  const [hair, hairS] = HAIRS[a.hair];
  const [top, topS] = TOPS[a.top];
  return {
    name, color: YOU_COLOR, skin, skinS, hair, hairS, top, topS, pants: "#3A3A40", shoes: "#22201E",
    style: a.style, hat: TOPS[a.top][0], hatS: TOPS[a.top][1], acc: a.glasses ? ["glasses"] : [],
  };
}

/**
 * Personnage de l'utilisateur, au composeur des IA et à leur taille (18 × 32) : col clair pour le
 * distinguer. Les avatars enregistrés (mêmes choix) sont dessinés ainsi, sans migration.
 */
export function avatarFigure(a: UserAvatar, pose: Pose, frame: Frame): Grid {
  const r = recipeOf(avatarLook(a, "Vous"), { cloth: "collar", brow: "flat", mouth: "smile" });
  return spriteOf(`vous:${JSON.stringify(a)}`, r, pose, frame);
}

/** Portrait, même cadrage que les IA. */
export function avatarPortrait(a: UserAvatar): Grid {
  return avatarFigure(a, "front", 3).slice(0, PORTRAIT_H);
}
