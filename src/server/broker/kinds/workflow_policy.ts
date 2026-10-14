// Spec 025 §8.2, décision Q3 : un workflow n'est qualifiable qu'en version figée et à dépendances bornées ; jamais un workflow
// qui déploie ni qui utilise des secrets. Lecture textuelle volontairement plus stricte que YAML : en cas de doute, refus.
// La qualification humaine (`broker.github.qualified_workflows`) porte sur l'empreinte du fichier (blob Git, donc son contenu).
import { getSetting } from "../../db.ts";

const PINNED_ACTION = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+@[0-9a-f]{40}$/, PINNED_IMAGE = /^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/;

/** Motifs de refus de qualification (T-CI-1) ; tableau vide = qualifiable par un humain. */
export function workflowRefusals(yaml: string): string[] {
  const out = new Set<string>();
  if (/\benvironment\b/i.test(yaml)) out.add("environnement"); // environnement de déploiement
  if (/\bsecrets\b(?!\.GITHUB_TOKEN\b)/i.test(yaml)) out.add("secret"); // y compris `secrets: inherit`
  // Lecture explicite exigée ; le mot `write` refusé partout (scalaires pliés, blocs, flux : aucune forme n'y échappe).
  if (!/^permissions\s*:/m.test(yaml) || /\bwrite\b/i.test(yaml)) out.add("permissions");
  // Mots refusés partout, quelle que soit la forme de la clé : images non figées par le blob, jobs dépendants.
  if (/\b(?:container|services)\b/i.test(yaml)) out.add("conteneur");
  if (/\bneeds\b/i.test(yaml)) out.add("needs"); // jobs indépendants : l'ensemble relancé = exactement les jobs en échec
  if (/\bpull_request_target\b/i.test(yaml)) out.add("pull_request_target");
  // Échappements (`\u0065`, ligne coupée entre guillemets), balises, ancres, alias et fusions : clés déguisées, donc refus.
  // Clés explicites (`? clé`) : la clé et sa valeur peuvent être séparées par un commentaire.
  if (/\\[xuUN]|"[^"\n]*\\\n|(?:^|[\s:[,{-])(?:[&*][\w-]|![\w!<]|\?(?:[ \t]|$))|<<\s*:/m.test(yaml)) out.add("syntaxe");
  // Chaque occurrence du mot `uses` doit être une clé simple suivie d'une référence épinglée.
  const pinned = [...yaml.matchAll(/\buses['"]?[ \t]*:[ \t]*['"]?([^\s'"#,}\]]*)/g)].filter(({ 1: ref }) =>
    PINNED_IMAGE.test(ref) || (PINNED_ACTION.test(ref) && !ref.includes("/.github/workflows/"))).length;
  if (pinned !== (yaml.match(/\buses\b/gi)?.length ?? 0)) out.add("dependance_non_epinglee");
  return [...out];
}

/** Qualification humaine d'une version exacte : dépôt, chemin et empreinte du fichier. Réglage illisible = rien de qualifié. */
export function isQualified(repoId: number, path: string, blobSha: string): boolean {
  try {
    const list = JSON.parse(getSetting("broker.github.qualified_workflows") ?? "[]") as Array<Record<string, unknown>>;
    return Array.isArray(list) && list.some((q) => q?.repo_id === repoId && q.workflow_path === path && q.workflow_blob_sha === blobSha);
  } catch { return false; }
}
