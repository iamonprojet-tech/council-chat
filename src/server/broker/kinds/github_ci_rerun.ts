// Spec 025 §8.2 : `github.ci_rerun_failed`, classé irréversible. Contrat recopié le 2026-10-14 de docs.github.com (REST
// « Workflow runs », X-GitHub-Api-Version 2026-03-10) : POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs
// « Re-run all of the failed jobs and their dependent jobs in a workflow run » ; corps facultatif `enable_debug_logging` ;
// seul 201 Created est documenté, donc tout le reste est incertain. GET …/runs/{run_id} et …/attempts/{n} (même schéma) :
// `run_attempt`, `workflow_id`, `path`, `event`, `status`, `conclusion`, `head_sha`, `pull_requests`, `triggering_actor`,
// `run_started_at`, `repository` ; 200. Aucune précondition sur `run_attempt` : fenêtre résiduelle acceptée par Bibi (Q13).
import { sha256Canonical } from "../../continuity/canonical.ts";
import type { EffectKind, KindReadClient, Obj, Presence } from "./types.ts";
import { isQualified, workflowRefusals } from "./workflow_policy.ts";

type Payload = { repo: string; run_id: number };
type Target = { repo_id: number; full_name: string; run_id: number; workflow_id: number; workflow_path: string; workflow_blob_sha: string;
  event: string; head_sha: string; head_branch: string; run_attempt: number; status: string; conclusion: string; pr_number: number;
  failed_jobs: string[]; dependent_jobs: string[] };
type Any = Record<string, any>;
const REPO = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/, R = "\\/repos\\/[A-Za-z0-9-]+\\/[A-Za-z0-9._-]+";
const FAILED = ["failure", "timed_out", "cancelled", "startup_failure"];

class Unreadable extends Error {} // lecture impossible ou réponse inattendue : jamais une conclusion
async function getJson(read: KindReadClient, path: string): Promise<Any | null> { // 404 ou 410 = absent
  const r = await read.get(path);
  if (r.status === 404 || r.status === 410) return null;
  if (r.status !== 200 || r.body === null || typeof r.body !== "object") throw new Unreadable(path);
  return r.body as Any;
}
const refuse = (code: string): never => { throw new Error(`github.ci_rerun_failed: ${code}`); };

async function liveRun(read: KindReadClient, fullName: string, runId: number): Promise<{ repo: Any; run: Any } | null> {
  const repo = await getJson(read, `/repos/${fullName}`);
  const run = repo === null ? null : await getJson(read, `/repos/${fullName}/actions/runs/${runId}`);
  return repo === null || run === null ? null : { repo, run };
}
const sameRun = (repo: Any, run: Any, t: Target): boolean => repo.id === t.repo_id && repo.full_name === t.full_name
  && run.id === t.run_id && run.repository?.id === t.repo_id && run.workflow_id === t.workflow_id && run.path === t.workflow_path
  && run.event === t.event && run.head_sha === t.head_sha;

/** Version du fichier de workflow à un commit : empreinte du blob et contenu décodé. */
async function workflowAt(read: KindReadClient, fullName: string, path: string, ref: string): Promise<{ sha: string; text: string }> {
  const f = await getJson(read, `/repos/${fullName}/contents/${path}?ref=${ref}`);
  if (f?.type !== "file" || f.encoding !== "base64" || typeof f.content !== "string" || !/^[0-9a-f]{40}$/.test(f.sha)) refuse("workflow_non_qualifie");
  return { sha: f!.sha, text: Buffer.from(f!.content, "base64").toString("utf8") };
}

export const GITHUB_CI_RERUN_FAILED: EffectKind<Payload, Target> = {
  id: "github.ci_rerun_failed", version: 1, capabilities: ["external_write", "irreversible", "rate_limited"],
  operationClass: "DESTRUCTIVE", standingRuleEligible: false, // m3, question 12 : jamais par règle permanente
  reads: [new RegExp(`^${R}$`), new RegExp(`^${R}\\/actions\\/runs\\/\\d+(?:\\/attempts\\/\\d+(?:\\/jobs\\?per_page=100)?)?$`),
    new RegExp(`^${R}\\/contents\\/\\.github\\/workflows\\/[A-Za-z0-9._-]+\\?ref=[0-9a-f]{40}$`)],
  write: new RegExp(`^${R}\\/actions\\/runs\\/\\d+\\/rerun-failed-jobs$`),
  parsePayload(raw) {
    const r = raw as Partial<Payload>;
    if (raw === null || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).sort().join() !== "repo,run_id"
      || typeof r.repo !== "string" || !REPO.test(r.repo) || !Number.isSafeInteger(r.run_id) || r.run_id! < 1) throw new Error("github.ci_rerun_failed: charge invalide");
    return { repo: r.repo, run_id: r.run_id! };
  },
  async resolveTarget(p, read) {
    const live = await liveRun(read, p.repo, p.run_id) ?? refuse("cible_modifiee");
    const { repo, run } = live, prs = run.pull_requests;
    if (run.event !== "pull_request" || run.status !== "completed" || run.conclusion !== "failure" || !Array.isArray(prs) || prs.length !== 1
      || !/^\.github\/workflows\/[A-Za-z0-9._-]+$/.test(run.path) || !/^[0-9a-f]{40}$/.test(run.head_sha) || !/^[0-9a-f]{40}$/.test(prs[0]?.base?.sha)
      || !Number.isSafeInteger(run.run_attempt) || run.repository?.id !== repo.id) refuse("cible_modifiee");
    // Le run de PR s'exécute sur un commit de fusion que l'API ne donne pas : la version doit être la même côté PR et côté base.
    const [head, base] = [await workflowAt(read, repo.full_name, run.path, run.head_sha), await workflowAt(read, repo.full_name, run.path, prs[0].base.sha)];
    if (head.sha !== base.sha || workflowRefusals(head.text).length > 0 || !isQualified(repo.id, run.path, head.sha)) refuse("workflow_non_qualifie");
    const jobs = await getJson(read, `/repos/${repo.full_name}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
    if (!Array.isArray(jobs?.jobs) || jobs.total_count !== jobs.jobs.length) refuse("cible_modifiee"); // plus de 100 jobs : non pris en charge
    const names = (keep: (c: unknown) => boolean): string[] => jobs!.jobs.filter((j: Any) => keep(j?.conclusion)).map((j: Any) => String(j.name)).sort();
    return { repo_id: repo.id, full_name: repo.full_name, run_id: run.id, workflow_id: run.workflow_id, workflow_path: run.path,
      workflow_blob_sha: head.sha, event: run.event, head_sha: run.head_sha, head_branch: String(run.head_branch ?? ""), run_attempt: run.run_attempt,
      status: run.status, conclusion: run.conclusion, pr_number: prs[0].number, failed_jobs: names((c) => FAILED.includes(c as string)),
      dependent_jobs: names((c) => c !== "success" && !FAILED.includes(c as string)) }; // jobs non lancés, relancés comme dépendants
  },
  frozenTarget: (t) => ({ ...t }),
  dedupKey: (_p, t) => sha256Canonical([t.repo_id, t.run_id, t.run_attempt]),
  textChecks: () => [],
  preview(_p, t) {
    const jobs = [...t.failed_jobs, ...t.dependent_jobs];
    return { quoi: `Relancer les jobs en échec de l'exécution n° ${t.run_id} (tentative ${t.run_attempt}) et les jobs qui en dépendent`,
      depot: t.full_name, branche: t.head_branch, pr: t.pr_number, workflow: `${t.workflow_path} (version ${t.workflow_blob_sha.slice(0, 12)}, qualifiée)`,
      evenement: t.event, jobs_en_echec: t.failed_jobs, jobs_dependants: t.dependent_jobs, combien: `${jobs.length} jobs (en échec + dépendants)`,
      reversible: "Non : ce que les jobs font ne se défait pas ; annulable tant qu'ils tournent", cout: "inconnu",
      alertes: t.run_attempt > 1 ? [{ level: "alerte", code: "relance_deja_tentee" }] : [] };
  },
  // Identité, qualification toujours valide, puis tentative supérieure (effet déjà observé), puis avancement.
  async revalidate(_p, frozen, read) {
    try {
      const live = await liveRun(read, frozen.full_name, frozen.run_id);
      if (live === null || !sameRun(live.repo, live.run, frozen)) return "cible_modifiee";
      if (!isQualified(frozen.repo_id, frozen.workflow_path, frozen.workflow_blob_sha)) return "workflow_non_qualifie";
      if (!Number.isSafeInteger(live.run.run_attempt)) return "inconnu";
      if (live.run.run_attempt > frozen.run_attempt) return "effet_deja_observe";
      return live.run.run_attempt === frozen.run_attempt && live.run.status === "completed" && live.run.conclusion === "failure" ? "compatible" : "cible_modifiee";
    } catch { return "inconnu"; }
  },
  execute: (_p, t, write) => write.post(`/repos/${t.full_name}/actions/runs/${t.run_id}/rerun-failed-jobs`, {}),
  interpret: (r) => (r.status === 201 ? "succes" : "incertain"), // 201 sans corps = succès (§4.1)
  // Tentative suivante : notre compte et démarrée après `since` = notre tentative ; autre acteur = tiers ; sinon simple indice.
  async presence(_p, t, at, read): Promise<Presence> {
    try {
      const next = await getJson(read, `/repos/${t.full_name}/actions/runs/${t.run_id}/attempts/${t.run_attempt + 1}`);
      if (next === null) return { kind: "absence_observee" };
      const actor = next.triggering_actor?.id, started = Date.parse(next.run_started_at);
      if (!Number.isSafeInteger(actor) || Number.isNaN(started) || next.run_attempt !== t.run_attempt + 1) return { kind: "inconnu" };
      const ref: Obj = { run_id: t.run_id, run_attempt: next.run_attempt, triggering_actor_id: actor };
      return { kind: "present_avec_preuve", ref, attribution: actor !== at.actor_id ? "tiers" : started >= Date.parse(at.since) ? "notre_tentative" : "indice" };
    } catch { return { kind: "inconnu" }; }
  },
  async postCheck(_p, frozen, read) {
    try {
      const live = await liveRun(read, frozen.full_name, frozen.run_id);
      return live !== null && sameRun(live.repo, live.run, frozen) && isQualified(frozen.repo_id, frozen.workflow_path, frozen.workflow_blob_sha)
        ? "conforme" : "divergence";
    } catch { return "inconnu"; }
  },
};
