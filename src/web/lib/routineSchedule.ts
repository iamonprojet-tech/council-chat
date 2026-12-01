export const ROUTINE_DAYS = [
  ["*", "Tous les jours"], ["1-5", "Du lundi au vendredi"],
  ["1", "Tous les lundis"], ["2", "Tous les mardis"], ["3", "Tous les mercredis"],
  ["4", "Tous les jeudis"], ["5", "Tous les vendredis"], ["6", "Tous les samedis"], ["0", "Tous les dimanches"],
] as const;

export function routineCron(day: string, time: string): string | null {
  if (!ROUTINE_DAYS.some(([value]) => value === day) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const [hour, minute] = time.split(":").map(Number);
  return `${minute} ${hour} * * ${day}`;
}

export function describeRoutineSchedule(cron: string): string {
  const match = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6])$/.exec(cron);
  if (!match) return `Planning personnalisé : ${cron}`;
  const label = ROUTINE_DAYS.find(([value]) => value === match[3])![1];
  return `${label} à ${match[2].padStart(2, "0")}:${match[1].padStart(2, "0")}`;
}

export function formatRoutineDate(iso: string | null, tz: string): string {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("fr-FR", {
    timeZone: tz, weekday: "short", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

/** Jour et heure d'un planning simple, pour rouvrir une routine dans le formulaire ; null s'il est personnalisé. */
export function routineParts(cron: string): { day: string; time: string } | null {
  const match = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6])$/.exec(cron);
  return match ? { day: match[3], time: `${match[2].padStart(2, "0")}:${match[1].padStart(2, "0")}` } : null;
}
