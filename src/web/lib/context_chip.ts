/** Nom court d'un dossier joint (dernier segment du chemin, sans barre finale) ; le chemin entier reste en infobulle. */
export function contextName(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}
