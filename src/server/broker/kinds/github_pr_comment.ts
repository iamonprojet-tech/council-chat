// Spec 025 §8.1 : `github.pr_comment`. Contrat recopié le 2026-10-14 de docs.github.com (REST « Issue comments »,
// X-GitHub-Api-Version 2026-03-10) : POST /repos/{owner}/{repo}/issues/{issue_number}/comments { body } → 201 Created, 403,
// 404, 410, 422 « Validation failed, or the endpoint has been spammed » ; déclenche des notifications ; aucune précondition sur
// head_sha ni la visibilité (fenêtre résiduelle §3.5 acceptée par Bibi, Q13 : contrôle après envoi). GET …/comments : `since`
// (dernière mise à jour), `per_page` ≤ 100, `page`, ordre d'identifiant croissant ; 200, 404, 410.
import { sha256Canonical, type JsonValue } from "../../continuity/canonical.ts";
import { checkText } from "../text_policy.ts";
import type { EffectKind, KindReadClient, Obj, Observation, Presence } from "./types.ts";

type Payload = { repo: string; pr_number: number; body: string };
type Target = { repo_id: number; full_name: string; visibility: string; pr_node_id: string; pr_number: number; state: string;
  locked: boolean; head_sha: string; base_ref: string };
type Live = { t: Target; merged: boolean } | "absent" | "inconnu";
const REPO = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/, R = "\\/repos\\/[A-Za-z0-9-]+\\/[A-Za-z0-9._-]+";
const MAX_PAGES = 10; // au-delà de 1 000 commentaires depuis la proposition : « inconnu », jamais « absent »
const same = (a: Target, b: Target): boolean => sha256Canonical(a) === sha256Canonical(b);

/** Lecture en direct du dépôt puis de la PR ; 404 ou 410 = cible disparue ; toute autre anomalie = inconnu (UNTRUSTED). */
async function readLive(read: KindReadClient, fullName: string, n: number): Promise<Live> {
  try {
    const repo = await read.get(`/repos/${fullName}`);
    const pull = repo.status === 200 ? await read.get(`/repos/${fullName}/pulls/${n}`) : repo;
    if (pull.status === 404 || pull.status === 410) return "absent";
    if (pull.status !== 200) return "inconnu";
    const a = repo.body as Record<string, any>, b = pull.body as Record<string, any>;
    const t: Target = { repo_id: a.id, full_name: a.full_name, visibility: a.visibility, pr_node_id: b.node_id, pr_number: b.number,
      state: b.state, locked: b.locked, head_sha: b.head?.sha, base_ref: b.base?.ref };
    const typed = Number.isSafeInteger(t.repo_id) && Number.isSafeInteger(t.pr_number) && typeof t.locked === "boolean" && typeof b.merged === "boolean"
      && [t.full_name, t.visibility, t.pr_node_id, t.state, t.head_sha, t.base_ref].every((v) => typeof v === "string");
    return typed ? { t, merged: b.merged } : "inconnu";
  } catch { return "inconnu"; }
}

async function presence(p: Payload, t: Target, at: Observation, read: KindReadClient): Promise<Presence> {
  const since = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.exec(at.since)?.[0];
  let first: Presence | null = null;
  try {
    for (let page = 1; since !== undefined && page <= MAX_PAGES; page++) {
      const r = await read.get(`/repos/${t.full_name}/issues/${t.pr_number}/comments?since=${since}Z&per_page=100&page=${page}`);
      if (r.status !== 200 || !Array.isArray(r.body)) break; // une présence déjà lue reste un indice
      for (const c of r.body as Array<Record<string, any>>) {
        const created = Date.parse(c?.created_at);
        if (!Number.isSafeInteger(c?.id) || !Number.isSafeInteger(c.user?.id) || typeof c.body !== "string" || Number.isNaN(created)) {
          return first ?? { kind: "inconnu" }; // élément illisible : il pourrait être le nôtre, jamais une preuve d'absence
        }
        // `since` filtre la dernière modification : un ancien commentaire réécrit depuis n'est pas une création postérieure.
        if (c.user.id !== at.actor_id || c.body !== p.body || created < Date.parse(`${since}Z`)) continue;
        const ref = { comment_id: c.id, node_id: String(c.node_id), html_url: String(c.html_url) };
        if (at.ref?.comment_id === c.id) return { kind: "present_avec_preuve", ref, attribution: "notre_tentative" };
        first ??= { kind: "present_avec_preuve", ref, attribution: "indice" }; // même auteur, même texte : indice, pas preuve
      }
      if (r.body.length < 100) return first ?? { kind: "absence_observee" };
    }
  } catch { /* lecture impossible */ }
  return first ?? { kind: "inconnu" }; // l'absence exige la liste complète ; un indice lu se conserve
}

/** Cible relue identique à la cible figée (dépôt, PR ouverte non fusionnée, même tête). */
async function targetCheck(read: KindReadClient, frozen: Target): Promise<"conforme" | "divergence" | "inconnu"> {
  const live = await readLive(read, frozen.full_name, frozen.pr_number);
  if (live === "inconnu") return "inconnu";
  return live !== "absent" && same(live.t, frozen) && !live.merged ? "conforme" : "divergence";
}

export const GITHUB_PR_COMMENT: EffectKind<Payload, Target> = {
  id: "github.pr_comment", version: 1, capabilities: ["external_write"], operationClass: "NON_REPLAYABLE", standingRuleEligible: false,
  reads: [new RegExp(`^${R}$`), new RegExp(`^${R}\\/pulls\\/\\d+$`),
    new RegExp(`^${R}\\/issues\\/\\d+\\/comments\\?since=[0-9T:-]+Z&per_page=100&page=\\d+$`)],
  write: new RegExp(`^${R}\\/issues\\/\\d+\\/comments$`),
  parsePayload(raw) {
    const r = raw as Partial<Payload>;
    if (raw === null || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).sort().join() !== "body,pr_number,repo"
      || typeof r.repo !== "string" || !REPO.test(r.repo) || !Number.isSafeInteger(r.pr_number) || r.pr_number! < 1
      || r.pr_number! > 1_000_000 || typeof r.body !== "string" || r.body === "") throw new Error("github.pr_comment: charge invalide");
    return { repo: r.repo, pr_number: r.pr_number!, body: r.body };
  },
  async resolveTarget(p, read) {
    const live = await readLive(read, p.repo, p.pr_number);
    if (typeof live === "string" || live.merged || live.t.state !== "open" || live.t.locked) throw new Error("github.pr_comment: PR non commentable");
    return live.t;
  },
  frozenTarget: (t) => ({ ...t }),
  dedupKey: (p, t) => sha256Canonical([t.repo_id, t.pr_node_id, t.head_sha, sha256Canonical(p.body)]),
  textChecks: (p) => checkText(p.body),
  preview(p, t) {
    const alerts = checkText(p.body).filter((f) => f.level === "alerte");
    if (t.visibility === "public") alerts.unshift({ level: "alerte", code: "depot_public", detail: "PUBLIC : lisible par tous" });
    return { quoi: `Commenter la PR #${t.pr_number} du dépôt ${t.full_name}`, depot: t.full_name, visibilite: t.visibility,
      public: t.visibility === "public", notifies: ["auteur de la PR", "abonnés de la PR", ...alerts.filter((a) => a.code === "mention").map((a) => a.detail!)],
      combien: `1 commentaire, ${[...p.body].length} caractères`, reversible: "Oui, supprimable ; les notifications déjà envoyées restent",
      cout: "0 €", texte: p.body, alertes: alerts as unknown as JsonValue };
  },
  // Identité, puis effet déjà constaté (avant tout autre changement, §3.4 et P2-3), puis avancement.
  async revalidate(p, frozen, read, at) {
    const live = await readLive(read, frozen.full_name, frozen.pr_number);
    if (live === "inconnu") return "inconnu";
    if (live === "absent" || live.t.repo_id !== frozen.repo_id || live.t.full_name !== frozen.full_name
      || live.t.pr_node_id !== frozen.pr_node_id) return "cible_modifiee";
    const seen = await presence(p, frozen, at, read);
    if (seen.kind !== "absence_observee") return seen.kind === "inconnu" ? "inconnu" : "effet_deja_observe";
    return same(live.t, frozen) && !live.merged ? "compatible" : "cible_modifiee";
  },
  execute: (p, t, write) => write.post(`/repos/${t.full_name}/issues/${t.pr_number}/comments`, { body: p.body }),
  interpret: (r) => (r.status === 201 && Number.isSafeInteger((r.body as Obj | null)?.id) ? "succes" : r.status === 422 ? "refus_certain" : "incertain"),
  ref: (r) => { const c = r.body as Obj; return { comment_id: c.id, node_id: String(c.node_id), html_url: String(c.html_url) }; },
  presence,
  postCheck: (_p, frozen, read) => targetCheck(read, frozen),
  recheck: (_p, frozen, read) => targetCheck(read, frozen), // dépôt et PR seuls : relecture courte avant le feu vert
};
