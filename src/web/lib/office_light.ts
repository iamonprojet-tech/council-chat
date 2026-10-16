// Le bureau, lumière (plan Bureau v3, PR 11), logique pure : moment du jour au soleil de Paris (aube, jour,
// crépuscule, nuit), par tranche de 15 min, et scintillement doux des lanternes. Écrit par nous : seules des
// mesures d'autres logiciels ont servi (une lueur faite d'anneaux, un scintillement fait de sinus).

export type DayPhase = "aube" | "jour" | "crepuscule" | "nuit";

/** Paris : latitude et longitude (degrés). */
const LAT = 48.8566, LON = 2.3522;
const RAD = Math.PI / 180;

/** Lever et coucher du soleil à Paris ce jour-là, en minutes depuis minuit UTC (formules usuelles, à la minute près environ). */
export function sunUtc(d: Date): { rise: number; set: number } {
  const n = Math.floor((d.getTime() - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86_400_000) + 1;
  const decl = -23.44 * RAD * Math.cos(((2 * Math.PI) / 365) * (n + 10));
  const b = ((2 * Math.PI) / 364) * (n - 81);
  const eot = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b);
  const noon = 720 - 4 * LON - eot;
  const half = Math.acos((Math.sin(-0.833 * RAD) - Math.sin(LAT * RAD) * Math.sin(decl)) / (Math.cos(LAT * RAD) * Math.cos(decl))) / RAD;
  return { rise: noon - 4 * half, set: noon + 4 * half };
}

/** Durée d'une tranche de lumière : la lumière ne change qu'au début d'une tranche. */
export const LIGHT_SLOT_MS = 900_000;

/**
 * Moment du jour au début de la tranche de 15 min : aube de 30 min avant à 1 h après le lever, crépuscule de 1 h
 * avant à 30 min après le coucher, nuit avant et après, jour entre les deux.
 */
export function dayPhase(now: Date): DayPhase {
  const d = new Date(Math.floor(now.getTime() / LIGHT_SLOT_MS) * LIGHT_SLOT_MS);
  const m = d.getUTCHours() * 60 + d.getUTCMinutes();
  const { rise, set } = sunUtc(d);
  if (m < rise - 30 || m >= set + 30) return "nuit";
  if (m < rise + 60) return "aube";
  return m < set - 60 ? "jour" : "crepuscule";
}

/** Les lanternes d'Halloween sont allumées (et scintillent) hors du jour. */
export const lanternsLit = (season: string | null, phase: DayPhase): boolean => season === "halloween" && phase !== "jour";

/** Niveaux de scintillement : la lueur d'une lanterne n'a que ces intensités (anneaux quantifiés). */
export const FLICKER_LEVELS = 4;

/**
 * Intensité d'une lanterne (0 à FLICKER_LEVELS - 1) à `t` ms ; `null` (mouvement réduit, pause) : intensité fixe.
 * Deux sinus lents (0,45 et 1,2 Hz), une phase par lanterne : jamais de clignotement rapide (au plus 3 allers-retours par seconde, test).
 */
export function flicker(t: number | null, k: number): number {
  if (t === null) return 2;
  const s = t / 1000, phi = k * 2.39;
  const f = 0.5 + 0.3 * Math.sin(2 * Math.PI * 0.45 * s + phi) + 0.2 * Math.sin(2 * Math.PI * 1.2 * s + 1.7 * phi);
  return Math.min(FLICKER_LEVELS - 1, Math.max(0, Math.floor(f * FLICKER_LEVELS)));
}
