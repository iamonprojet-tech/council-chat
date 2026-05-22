// Deploy gate boby v3 — entre PATCH_READY et DONE.
//
// Une fois que le runner a produit un patch (fichiers modifiés dans le
// worktree), il faut :
//   1. Commit les changements de l'agent dans la branche du worktree.
//   2. Push la branche sur origin.
//   3. Ouvrir une PR via `gh` CLI pour que Bibi puisse review sur GitHub
//      (CI run + commits visibles + history persistante).
//
// La transition d'état effective (AWAITING_DEPLOY_APPROVAL → DONE) est
// pilotée par le telegram-bridge après le 2e approval Bibi.
//
// Convention de message commit :
//   "boby: {intent_summary}\n\nJob: {jobId}"
//
// Convention de titre PR :
//   "boby[{jobId-short}]: {intent_summary}"

import { spawnSync } from "node:child_process";

export interface DeployJobInput {
  jobId: string;
  worktreePath: string;
  branch: string;
  intent: unknown;
}

export interface DeployResult {
  prUrl: string;
  commitSha: string;
  branch: string;
}

const COMMIT_MSG_MAX = 200;
const PR_TITLE_MAX = 70;

/**
 * Lit le diff complet du worktree (vs HEAD). Inclut les fichiers
 * untracked via `git diff HEAD` + `git ls-files --others`. Limité à
 * `maxBytes` (défaut 32 KB) pour ne pas saturer Telegram (qui cap à
 * ~4 KB par message).
 */
export function readJobDiff(
  worktreePath: string,
  maxBytes = 32 * 1024,
): string {
  // Untracked: on les ajoute virtuellement via intent-to-add pour qu'ils
  // apparaissent dans le diff. Pas de side-effect : on retire ensuite
  // (git reset --N).
  const untracked = runGit(["ls-files", "--others", "--exclude-standard"], worktreePath, true);
  if (untracked.trim().length > 0) {
    runGit(["add", "--intent-to-add", "--", ...untracked.trim().split("\n")], worktreePath, true);
  }
  const diff = runGit(["diff", "HEAD"], worktreePath, true);
  // Cleanup intent-to-add markers
  if (untracked.trim().length > 0) {
    runGit(["reset", "--", ...untracked.trim().split("\n")], worktreePath, true);
  }
  if (diff.length <= maxBytes) return diff;
  return diff.slice(0, maxBytes) + `\n…(tronqué, ${diff.length - maxBytes} bytes de plus)\n`;
}

/**
 * Commit, push, open PR. Idempotent côté commit (skip si rien à
 * commit), idempotent côté push (gh re-uses la branche si déjà pushée),
 * MAIS gh pr create échoue si la PR existe déjà — c'est OK, on
 * retourne l'URL existante via gh pr view.
 */
export function pushAndOpenPR(input: DeployJobInput): DeployResult {
  const { worktreePath, branch, jobId, intent } = input;
  const summary = summarizeIntent(intent);

  // 1. Stage + commit (si nécessaire). git config user.* est inherité
  // du repo parent.
  runGit(["add", "-A"], worktreePath);
  const status = runGit(["status", "--porcelain=v1"], worktreePath);
  if (status.trim().length > 0) {
    const commitMsg = buildCommitMessage(summary, jobId);
    runGit(
      ["-c", "user.email=boby@council-chat.local", "-c", "user.name=boby", "commit", "-m", commitMsg],
      worktreePath,
    );
  }
  const commitSha = runGit(["rev-parse", "HEAD"], worktreePath).trim();

  // 2. Push. -u pour set upstream, --force-with-lease pour respecter
  // l'existant remote si quelqu'un a écrit dessus (sécurité).
  runGit(["push", "-u", "--force-with-lease", "origin", branch], worktreePath);

  // 3. Open PR via gh. Si la PR existe déjà, on récupère son URL via
  // `gh pr view` plutôt que de planter.
  const prTitle = buildPrTitle(summary, jobId);
  const prBody = buildPrBody(summary, jobId);
  const create = spawnSync(
    "gh",
    ["pr", "create", "--base", "main", "--head", branch, "--title", prTitle, "--body", prBody],
    { cwd: worktreePath, encoding: "utf8" },
  );
  if (create.status === 0) {
    return { prUrl: create.stdout.trim(), commitSha, branch };
  }
  // Cas où la PR existe déjà
  const view = spawnSync("gh", ["pr", "view", branch, "--json", "url", "--jq", ".url"], {
    cwd: worktreePath,
    encoding: "utf8",
  });
  if (view.status === 0) {
    return { prUrl: view.stdout.trim(), commitSha, branch };
  }
  throw new Error(
    `gh pr create a échoué (status=${create.status}):\n${create.stderr}\nAND gh pr view (status=${view.status}):\n${view.stderr}`,
  );
}

// --- Helpers --------------------------------------------------------------

function runGit(args: string[], cwd: string, allowFail = false): string {
  const res = spawnSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (res.status !== 0) {
    if (allowFail) return res.stdout ?? "";
    throw new Error(
      `git ${args.join(" ")} a échoué (cwd=${cwd}, status=${res.status}):\n${res.stderr ?? ""}`,
    );
  }
  return res.stdout;
}

function summarizeIntent(intent: unknown): string {
  if (typeof intent === "string") return intent.slice(0, COMMIT_MSG_MAX);
  if (intent && typeof intent === "object") {
    const obj = intent as Record<string, unknown>;
    if (typeof obj.intent === "string") return obj.intent.slice(0, COMMIT_MSG_MAX);
    if (typeof obj.prompt === "string") return obj.prompt.slice(0, COMMIT_MSG_MAX);
    if (typeof obj.text === "string") return obj.text.slice(0, COMMIT_MSG_MAX);
  }
  try {
    return JSON.stringify(intent).slice(0, COMMIT_MSG_MAX);
  } catch {
    return "(intent non-sérialisable)";
  }
}

function buildCommitMessage(summary: string, jobId: string): string {
  // Single-line subject + trailer. Trailers servent à tracer le job
  // dans le git log (git log --grep="Boby-Job:").
  const subject = summary.length > COMMIT_MSG_MAX - 10
    ? summary.slice(0, COMMIT_MSG_MAX - 13) + "..."
    : summary;
  return `boby: ${subject.replace(/\n+/g, " ")}\n\nBoby-Job: ${jobId}\n`;
}

function buildPrTitle(summary: string, jobId: string): string {
  const shortId = jobId.slice(0, 8);
  const prefix = `boby[${shortId}]: `;
  const room = PR_TITLE_MAX - prefix.length;
  const short = summary.length > room ? summary.slice(0, room - 3) + "..." : summary;
  return prefix + short.replace(/\n+/g, " ");
}

function buildPrBody(summary: string, jobId: string): string {
  return [
    "## Intent reçu",
    "",
    "```",
    summary,
    "```",
    "",
    "## Provenance",
    "",
    `- Job: \`${jobId}\``,
    "- Agent: claude (via boby pipeline)",
    "- Approuvé sur Telegram (1ère approval = plan, 2ème approval = diff)",
    "",
    "🤖 Generated by boby",
  ].join("\n");
}
