// Council deploy gate boby v3.
//
// Quand un job arrive en PATCH_READY (l'agent claude a écrit un diff
// dans le worktree), on lance un council d'IA (claude + codex en
// parallèle) qui audite le diff et rend un verdict structuré
// (PASS / WARN / BLOCK + findings + next_action).
//
// Le résultat est persisté en DB (council_sessions + council_votes)
// puis injecté dans le message Telegram du 2e approval pour que Bibi
// décide en connaissance de cause.
//
// Cf audit codex 22-mai (/tmp/codex-audit-22mai-pm.log) qui a identifié
// cette feature comme le PROCHAIN move utile vers boby v3 vision.

import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { db } from "../db.ts";

export type CouncilAgent = "claude" | "codex";
export type CouncilVerdict = "PASS" | "WARN" | "BLOCK" | "ERROR";

const DEFAULT_CLAUDE_BIN = "/home/ubuntu/.local/bin/claude";
const DEFAULT_CODEX_BIN = "/usr/bin/codex";
const DEFAULT_TIMEOUT_MS = 180_000; // 3 min/agent ; en parallèle donc ~3 min mur
const MAX_DIFF_FOR_AGENT_BYTES = 24 * 1024; // 24 KB max au prompt — claude/codex coupent au-delà

export interface CouncilVote {
  agent: CouncilAgent;
  verdict: CouncilVerdict;
  findings: string[];
  nextAction: string;
  durationMs: number;
  rawOutput: string;
  error?: string;
}

export interface CouncilSession {
  id: string;
  jobId: string;
  votes: CouncilVote[];
  diffBytes: number;
  startedAt: string;
  finishedAt: string;
  summary: string;
}

/**
 * Lance le council sur un diff, persiste, retourne la session complète.
 * Best-effort : si un agent crash/timeout, on le marque ERROR mais on
 * continue avec les autres (Bibi voit l'erreur dans le résumé).
 */
export async function runCouncilOnDiff(
  jobId: string,
  diff: string,
  agents: CouncilAgent[] = ["claude", "codex"],
): Promise<CouncilSession> {
  const sessionId = randomUUID();
  const startedAt = new Date().toISOString();
  db.prepare(
    "INSERT INTO council_sessions (id, job_id, diff_bytes, created_at) VALUES (?, ?, ?, ?)",
  ).run(sessionId, jobId, diff.length, startedAt);

  const prompt = buildCouncilDiffPrompt(jobId, diff);
  const votes = await Promise.all(agents.map((a) => runAgentVote(a, prompt)));

  // Persist votes
  for (const vote of votes) {
    db.prepare(
      `INSERT INTO council_votes
         (id, session_id, agent, verdict, findings_json, next_action, duration_ms, raw_output, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      randomUUID(),
      sessionId,
      vote.agent,
      vote.verdict,
      JSON.stringify(vote.findings),
      vote.nextAction,
      vote.durationMs,
      vote.rawOutput.slice(0, 8000),
      new Date().toISOString(),
    );
  }

  const summary = buildSessionSummary(votes);
  const finishedAt = new Date().toISOString();
  db.prepare(
    "UPDATE council_sessions SET finished_at = ?, summary = ? WHERE id = ?",
  ).run(finishedAt, summary, sessionId);

  return {
    id: sessionId,
    jobId,
    votes,
    diffBytes: diff.length,
    startedAt,
    finishedAt,
    summary,
  };
}

/**
 * Pour un message Telegram lisible : "Council : claude=PASS, codex=WARN
 * (3 findings). Recommandation : approuver avec attention."
 */
export function buildSessionSummary(votes: readonly CouncilVote[]): string {
  if (votes.length === 0) return "Council : aucun vote.";
  const blocks = votes.filter((v) => v.verdict === "BLOCK").length;
  const warns = votes.filter((v) => v.verdict === "WARN").length;
  const errs = votes.filter((v) => v.verdict === "ERROR").length;
  let recommendation: string;
  if (blocks > 0) recommendation = "REJETER recommandé (≥1 BLOCK)";
  else if (warns > 0) recommendation = "approuver avec attention (≥1 WARN)";
  else if (errs === votes.length) recommendation = "council indispo, décide manuellement";
  else recommendation = "APPROUVER ok (aucun WARN/BLOCK)";
  const parts = votes.map((v) => {
    const fd = v.findings.length > 0 ? ` (${v.findings.length} findings)` : "";
    return `${v.agent}=${v.verdict}${fd}`;
  });
  return `Council : ${parts.join(", ")}. ${recommendation}.`;
}

/**
 * Bloc texte enrichi à injecter dans le message Telegram du 2e approval.
 * Format compact, lisible sur mobile.
 */
export function formatCouncilForTelegram(session: CouncilSession, maxBytes = 1800): string {
  const lines: string[] = [
    `🏛 ${session.summary}`,
    "",
  ];
  for (const vote of session.votes) {
    const icon = vote.verdict === "PASS" ? "✅" : vote.verdict === "WARN" ? "⚠️" : vote.verdict === "BLOCK" ? "🛑" : "❓";
    lines.push(`${icon} ${vote.agent.toUpperCase()} — ${vote.verdict}`);
    if (vote.error) {
      lines.push(`   erreur : ${vote.error.slice(0, 200)}`);
    } else {
      for (const f of vote.findings.slice(0, 5)) {
        lines.push(`   • ${f.slice(0, 200)}`);
      }
      if (vote.findings.length > 5) lines.push(`   …+${vote.findings.length - 5} autres`);
      if (vote.nextAction) lines.push(`   → ${vote.nextAction.slice(0, 200)}`);
    }
  }
  const text = lines.join("\n");
  if (text.length <= maxBytes) return text;
  return text.slice(0, maxBytes) + "\n…(tronqué)";
}

// --- Internals -----------------------------------------------------------

function buildCouncilDiffPrompt(jobId: string, diff: string): string {
  const truncatedDiff =
    diff.length > MAX_DIFF_FOR_AGENT_BYTES
      ? diff.slice(0, MAX_DIFF_FOR_AGENT_BYTES) + "\n…(diff tronqué)"
      : diff;
  return [
    `Tu fais partie du council boby. Un autre agent a produit un patch et tu dois l'auditer.`,
    `Job ID : ${jobId.slice(0, 8)}.`,
    ``,
    `Évalue le diff suivant et rends un verdict JSON STRICTEMENT au format ci-dessous, rien d'autre, pas de markdown autour, pas de "voici" :`,
    ``,
    `{`,
    `  "verdict": "PASS" | "WARN" | "BLOCK",`,
    `  "findings": ["finding 1", "finding 2", ...],`,
    `  "next_action": "1 phrase impérative"`,
    `}`,
    ``,
    `Critères :`,
    `- PASS = patch propre, mergeable tel quel.`,
    `- WARN = quelques accrocs (style, lisibilité, edge cases mineurs) non-bloquants, mais à savoir.`,
    `- BLOCK = bug réel, faille sécu, régression évidente, ou patch qui rate la cible.`,
    ``,
    `Concision : findings = phrases courtes, ciblées (où + quoi). Max 5 findings.`,
    ``,
    `Diff à auditer :`,
    ``,
    truncatedDiff,
  ].join("\n");
}

async function runAgentVote(agent: CouncilAgent, prompt: string): Promise<CouncilVote> {
  const start = Date.now();
  try {
    const raw = await spawnAgent(agent, prompt);
    const durationMs = Date.now() - start;
    const parsed = parseVerdictJSON(raw);
    return {
      agent,
      verdict: parsed.verdict,
      findings: parsed.findings,
      nextAction: parsed.nextAction,
      durationMs,
      rawOutput: raw,
    };
  } catch (err) {
    return {
      agent,
      verdict: "ERROR",
      findings: [],
      nextAction: "",
      durationMs: Date.now() - start,
      rawOutput: "",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function spawnAgent(agent: CouncilAgent, prompt: string): Promise<string> {
  const timeoutMs = Number(process.env.BOBY_COUNCIL_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
  if (agent === "claude") {
    const bin = process.env.BOBY_CLAUDE_BIN ?? DEFAULT_CLAUDE_BIN;
    // Pas de --dangerously-skip-permissions (audit codex P1) : on veut
    // juste un verdict JSON, pas d'écriture de fichier.
    return spawnCapture(bin, ["--print", prompt], timeoutMs);
  }
  if (agent === "codex") {
    const bin = process.env.BOBY_CODEX_BIN ?? DEFAULT_CODEX_BIN;
    return spawnCapture(bin, ["exec", prompt], timeoutMs);
  }
  return Promise.reject(new Error(`agent council inconnu: ${agent}`));
}

function spawnCapture(bin: string, args: readonly string[], timeoutMs: number): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(bin, args as string[], {
      env: { ...process.env, HOME: process.env.HOME ?? "/home/ubuntu" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let resolved = false;

    const timer = setTimeout(() => {
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      if (!resolved) {
        resolved = true;
        reject(new Error(`timeout ${timeoutMs}ms sur ${bin}`));
      }
    }, timeoutMs);

    child.stdout.on("data", (c: Buffer) => { stdout += c.toString("utf8"); });
    child.stderr.on("data", () => { /* swallow */ });
    child.on("error", (err) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on("exit", (code) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(`${bin} exit code ${code}`));
    });
  });
}

/**
 * Parse robustement la sortie d'un agent council. Le prompt demande un
 * JSON strict mais les LLMs adorent ajouter du markdown / explicatif
 * autour. On extrait le 1er JSON-looking block et on le parse.
 *
 * Si le parse rate ou que les champs manquent → fallback à un vote
 * ERROR avec le raw output comme finding (Bibi pourra debug).
 */
export function parseVerdictJSON(raw: string): {
  verdict: CouncilVerdict;
  findings: string[];
  nextAction: string;
} {
  // Trouve le 1er {...} balanced dans la sortie. Pas un parser parfait,
  // mais suffisant pour les sorties usuelles des LLMs (1 objet à plat).
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) {
    return { verdict: "ERROR", findings: [`pas de JSON dans la sortie: ${raw.slice(0, 200)}`], nextAction: "" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[0]);
  } catch (err) {
    return {
      verdict: "ERROR",
      findings: [`JSON.parse failed: ${err instanceof Error ? err.message : String(err)}`],
      nextAction: "",
    };
  }
  if (!parsed || typeof parsed !== "object") {
    return { verdict: "ERROR", findings: ["sortie n'est pas un objet"], nextAction: "" };
  }
  const obj = parsed as Record<string, unknown>;
  const verdictRaw = obj.verdict;
  const verdict: CouncilVerdict =
    verdictRaw === "PASS" || verdictRaw === "WARN" || verdictRaw === "BLOCK"
      ? verdictRaw
      : "ERROR";
  const findings = Array.isArray(obj.findings)
    ? obj.findings.map((f) => String(f)).filter((f) => f.length > 0)
    : [];
  const nextAction = typeof obj.next_action === "string"
    ? obj.next_action
    : typeof obj.nextAction === "string"
      ? obj.nextAction
      : "";
  return { verdict, findings, nextAction };
}
