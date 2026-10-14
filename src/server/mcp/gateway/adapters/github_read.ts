// Spec 025 §5.1, §6.1 : outils de lecture GitHub du bot « Veille PR ». Lecture seule, par le jeton de LECTURE du courtier
// (portée `broker:github:read`), jamais le jeton d'écriture ni la connexion `gh` personnelle : sans jeton, refus, aucun repli.
// Le jeton ne quitte pas `broker/` (§4.3) : `bootBroker` injecte ici un client GET limité aux gabarits ci-dessous. Gate
// `broker.enabled` (défaut OFF), reflétée par connect() et isConnected() ; contexte d'origine du serveur exigé (§5.2), comme pour
// `broker.*`. Les contenus lus (PR, journaux de CI) restent UNTRUSTED : la boucle agentique les neutralise comme toute sortie d'outil.
import { getSetting } from "../../../db.ts";
import type { KindReadClient } from "../../../broker/kinds/types.ts";
import { currentGatewayCallContext } from "../call_context.ts";
import type { McpServerId, ToolAdapter, ToolCallResult, ToolSpec } from "../types.ts";

export const GITHUB_READ_SERVER_ID = "github_read" as McpServerId;
const REPO = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/, R = "\\/repos\\/[A-Za-z0-9-]+\\/[A-Za-z0-9._-]+";
const MAX_PAGES = 3, LOG_LINES = 200, LOG_CHARS = 12_000; // listes : au plus 3 pages de 100
/** Seuls GET permis (§4.1) : le client injecté par `bootBroker` refuse tout autre chemin. */
export const GITHUB_READ_PATHS = [new RegExp(`^${R}\\/pulls\\/\\d+$`),
  new RegExp(`^${R}\\/actions\\/runs\\?head_sha=[0-9a-f]{40}&per_page=100&page=[1-${MAX_PAGES}]$`),
  new RegExp(`^${R}\\/actions\\/runs\\/\\d+(?:\\/jobs\\?per_page=100&page=[1-${MAX_PAGES}])?$`), new RegExp(`^${R}\\/actions\\/jobs\\/\\d+\\/logs$`)];
const CODES = new Set(["introuvable", "lecture_impossible", "jeton_lecture_absent"]); // seuls motifs rendus à l'agent
const TOOLS: Record<string, [key: string, description: string]> = {
  "github_read.pr_view": ["pr_number", "Lit une pull request GitHub { repo: \"owner/name\", pr_number } : titre, état, auteur, branches, tête, description."],
  "github_read.pr_checks": ["pr_number", "Exécutions de CI de la tête d'une pull request { repo: \"owner/name\", pr_number } : statut, conclusion, tentative (complete : liste entière)."],
  "github_read.run_view": ["run_id", "Lit une exécution de CI { repo: \"owner/name\", run_id } et ses jobs, avec les étapes en échec (jobs_complete : liste entière)."],
  "github_read.run_log_excerpt": ["job_id", `Fin du journal d'un job de CI { repo: "owner/name", job_id } (${LOG_LINES} dernières lignes).`],
};
const enabled = (): boolean => getSetting("broker.enabled") === "1";

let client: KindReadClient | null = null;
export function setGithubReadClient(next: KindReadClient | null): void { client = next; } // `bootBroker`, tests

type Any = Record<string, any>;
const fail = (code: string): never => { throw new Error(code); };
async function getOk(path: string): Promise<any> { // 404 ou 410 = introuvable ; toute autre anomalie = lecture impossible
  const r = await client!.get(path);
  if (r.status === 404 || r.status === 410) fail("introuvable");
  return r.status === 200 && r.body !== undefined ? r.body : fail("lecture_impossible");
}
const list = (v: unknown): Any[] => (Array.isArray(v) ? v : fail("lecture_impossible"));
/** Liste paginée, bornée ; `complete` faux si des éléments restent au-delà de la borne (constat Codex P2). */
async function pages(path: string, key: string): Promise<{ items: Any[]; complete: boolean }> {
  const items: Any[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const body = await getOk(`${path}&page=${page}`) as Any, batch = list(body?.[key]);
    items.push(...batch);
    if (batch.length < 100 || (Number.isSafeInteger(body.total_count) && items.length >= body.total_count)) return { items, complete: true };
  }
  return { items, complete: false };
}
const run = (r: Any) => ({ run_id: r.id, name: r.name, event: r.event, status: r.status, conclusion: r.conclusion, run_attempt: r.run_attempt,
  head_sha: r.head_sha, html_url: r.html_url });

async function read(tool: string, base: string, n: number): Promise<unknown> {
  if (tool === "github_read.pr_view") {
    const p = await getOk(`${base}/pulls/${n}`) as Any;
    return { number: p.number, title: p.title, state: p.state, draft: p.draft, merged: p.merged, author: p.user?.login, head_ref: p.head?.ref,
      head_sha: p.head?.sha, base_ref: p.base?.ref, updated_at: p.updated_at, html_url: p.html_url, body: p.body };
  }
  if (tool === "github_read.pr_checks") {
    const sha = (await getOk(`${base}/pulls/${n}`) as Any).head?.sha; // réponse UNTRUSTED : vérifiée avant d'entrer dans un chemin
    if (typeof sha !== "string" || !/^[0-9a-f]{40}$/.test(sha)) fail("lecture_impossible");
    const { items, complete } = await pages(`${base}/actions/runs?head_sha=${sha}&per_page=100`, "workflow_runs");
    return { head_sha: sha, complete, runs: items.map(run) };
  }
  if (tool === "github_read.run_view") {
    const r = await getOk(`${base}/actions/runs/${n}`) as Any;
    const { items, complete } = await pages(`${base}/actions/runs/${n}/jobs?per_page=100`, "jobs");
    return { ...run(r), jobs_complete: complete, jobs: items.map((j) => ({ job_id: j.id, name: j.name, status: j.status, conclusion: j.conclusion,
      failed_steps: (Array.isArray(j.steps) ? j.steps : []).filter((s: Any) => s?.conclusion === "failure").map((s: Any) => s.name) })) };
  }
  const text = await getOk(`${base}/actions/jobs/${n}/logs`); // texte brut (redirection suivie par gh)
  if (typeof text !== "string") fail("lecture_impossible");
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/), tail = lines.slice(-LOG_LINES).join("\n"), excerpt = tail.slice(-LOG_CHARS);
  return { job_id: n, total_lines: lines.length, truncated: lines.length > LOG_LINES || excerpt.length < tail.length, excerpt };
}

export class GithubReadAdapter implements ToolAdapter {
  readonly id = GITHUB_READ_SERVER_ID;

  async connect(_config?: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
    return enabled() ? { ok: true } : { ok: false, error: "courtier désactivé (réglage broker.enabled)" };
  }

  isConnected(): boolean {
    return enabled();
  }

  listTools(): ToolSpec[] {
    return Object.entries(TOOLS).map(([name, [, description]]) => ({ name, description, requiredScopes: ["gh:read"] }));
  }

  async call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    if (!enabled()) return { ok: false, error: "courtier désactivé" };
    if (currentGatewayCallContext()?.origin === undefined) return { ok: false, error: "contexte" };
    const key = TOOLS[tool]?.[0];
    if (key === undefined) return { ok: false, error: `unknown tool "${tool}" for github_read adapter` };
    const n = args[key];
    if (Object.keys(args).sort().join() !== [key, "repo"].sort().join() || typeof args.repo !== "string" || !REPO.test(args.repo)
      || !Number.isSafeInteger(n) || (n as number) < 1) return { ok: false, error: "arguments_invalides" };
    if (client === null) return { ok: false, error: "lecture_indisponible" }; // `bootBroker` pas passé
    try {
      return { ok: true, data: await read(tool, `/repos/${args.repo}`, n as number) };
    } catch (err) {
      // Motif fermé seulement : un message de transport n'atteint jamais l'agent.
      return { ok: false, error: err instanceof Error && CODES.has(err.message) ? err.message : "lecture_impossible" };
    }
  }
}
