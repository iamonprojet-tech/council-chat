/** Normalise une valeur de setting booléen. Fail-closed sur valeur inconnue. */
export function readBoolSetting(value: unknown): boolean {
  if (value === true || value === "true" || value === "1") return true;
  if (value === false || value === "false" || value === "0") return false;
  return false;
}
