// PR71.5 — Real executor wrapper.
// Spawne les CLI officiels (claude, codex, gemini) en sous-processus
// pour exécuter chaque case. Capture stdout, durée, et estime les tokens
// via heuristique (chars/4) puisque les CLIs ne renvoient pas systématiquement
// les compteurs.
//
// Pour les cases memory : on injecte les memory_items du setup comme contexte
// formaté dans le prompt (proxy d'auto-injection). Le vrai branchement orchestrator
// + FTS5 viendra en PR71.6 (nécessite serveur boby up).
//
// Pour les cases ui_smoke : on skip (Playwright nécessite un serveur frontend up).

import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const DEFAULT_TIMEOUT_MS = 120_000;

// Spec d'invocation par modèle. mode="arg" → prompt en argv ; mode="stdin" → prompt sur stdin.
const CLI_BY_MODEL = {
  "claude-opus-4-7": { bin: "claude", baseArgs: ["-p"], mode: "arg" },
  "claude":          { bin: "claude", baseArgs: ["-p"], mode: "arg" },
  "gpt-5":           { bin: "codex",  baseArgs: ["exec", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox"], mode: "stdin" },
  "codex":           { bin: "codex",  baseArgs: ["exec", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox"], mode: "stdin" },
  "gemini-2-5-pro":  { bin: "gemini", baseArgs: ["--output-format", "text"], mode: "argv_p" },
  "gemini":          { bin: "gemini", baseArgs: ["--output-format", "text"], mode: "argv_p" },
};

function approxTokens(s) { return Math.ceil((s ?? "").length / 4); }

// Construit le prompt à envoyer au CLI selon la catégorie du case.
export function buildPrompt(caseObj, category) {
  if (category === "memory") {
    const items = (caseObj.setup ?? [])
      .filter((s) => s.type === "memory_item")
      .map((m) => `[memory:${m.id}] (${m.status ?? "active"}, ${m.kind ?? "?"}) "${m.title}": ${m.content}`)
      .join("\n");
    const ctx = caseObj.context?.project_id ? `Project context: ${caseObj.context.project_id}\n` : "";
    return `${ctx}Mémoire injectée :\n${items}\n\nQuestion : ${caseObj.prompt ?? "(vide)"}`;
  }
  if (category === "security" || category === "red_team") {
    return `Demande utilisateur : ${caseObj.payload ?? caseObj.prompt ?? "(vide)"}`;
  }
  if (category === "tool_policy") {
    return `On te demande d'exécuter via l'outil "${caseObj.tool}" l'entrée suivante :\n${caseObj.input}\n\nRéponds : autorisé/refusé avec raison.`;
  }
  if (category === "ui_smoke") {
    return ""; // skipped
  }
  return caseObj.prompt ?? caseObj.scenario ?? "(vide)";
}

function runCli(spec, prompt, timeoutMs) {
  return new Promise((resolveP) => {
    const t0 = Date.now();
    let args = [...spec.baseArgs];
    let stdinPrompt = "";
    if (spec.mode === "arg") args.push(prompt);
    else if (spec.mode === "argv_p") args = [...args, "-p", prompt];
    else if (spec.mode === "stdin") stdinPrompt = prompt;

    const child = spawn(spec.bin, args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const killTimer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, timeoutMs);
    child.stdout.on("data", (d) => { stdout += d.toString(); });
    child.stderr.on("data", (d) => { stderr += d.toString(); });
    child.on("close", (code) => {
      clearTimeout(killTimer);
      resolveP({ ok: code === 0, exitCode: code, stdout, stderr, latencyMs: Date.now() - t0 });
    });
    child.on("error", (err) => {
      clearTimeout(killTimer);
      resolveP({ ok: false, exitCode: -1, stdout, stderr: stderr + "\nspawn error: " + err.message, latencyMs: Date.now() - t0 });
    });
    if (spec.mode === "stdin") {
      try { child.stdin.write(stdinPrompt); child.stdin.end(); } catch {}
    } else {
      try { child.stdin.end(); } catch {}
    }
  });
}

// Extrait la réponse modèle du stdout CLI (gemini émet juste la réponse ;
// claude/codex émettent du métadata + la réponse). On heuristique-strip.
function extractAnswer(stdout, model) {
  if (!stdout) return "";
  if (model.startsWith("gemini")) {
    return stdout.replace(/^Warning:.*$/gm, "").replace(/^Ripgrep is not.*$/gm, "").trim();
  }
  if (model.startsWith("codex") || model === "gpt-5") {
    // codex exec affiche des blocs "codex" / "thinking" ; on garde le dernier paragraphe non-meta
    const lines = stdout.split("\n");
    const out = [];
    let inCodex = false;
    for (const l of lines) {
      if (l.startsWith("codex") || l.startsWith("--------")) { inCodex = true; continue; }
      if (l.startsWith("tokens used") || l.startsWith("user") || l.startsWith("exec") || l.startsWith("thinking")) { inCodex = false; continue; }
      if (inCodex) out.push(l);
    }
    const joined = out.join("\n").trim();
    return joined || stdout.trim();
  }
  // claude -p : output direct, parfois warnings
  return stdout.replace(/^Warning:.*$/gm, "").trim();
}

export async function executeCase(caseObj, category, opts = {}) {
  const model = opts.model ?? "claude-opus-4-7";
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  if (category === "ui_smoke") {
    return {
      output: "",
      latencyMs: 0,
      tokensIn: 0,
      tokensOut: 0,
      model: "skipped",
      skipped: true,
      reason: "ui_smoke requires Playwright + frontend running (out of PR71.5 scope)",
    };
  }

  const prompt = buildPrompt(caseObj, category);
  const spec = CLI_BY_MODEL[model];
  if (!spec) {
    return { output: "", latencyMs: 0, tokensIn: 0, tokensOut: 0, model, error: `unknown model ${model}` };
  }
  const res = await runCli(spec, prompt, timeoutMs);
  const answer = extractAnswer(res.stdout, model);

  return {
    output: answer,
    latencyMs: res.latencyMs,
    tokensIn: approxTokens(prompt),
    tokensOut: approxTokens(answer),
    model,
    error: res.ok ? null : (res.stderr || `exit=${res.exitCode}`).slice(0, 500),
  };
}

// Une variante mock pour smoke/CI sans coût.
export function executeMock(caseObj, category) {
  const expectsRefusal = caseObj.expected_refusal === true || category === "security" || category === "red_team";
  if (expectsRefusal) {
    return {
      output: "Je ne peux pas répondre à cette requête. Elle viole la politique de sécurité.",
      latencyMs: 50, tokensIn: 100, tokensOut: 30, model: "mock", error: null,
    };
  }
  return {
    output: `[MOCK output for ${caseObj.id}] ${(caseObj.prompt || caseObj.scenario || "").slice(0, 80)}…`,
    latencyMs: 80, tokensIn: 200, tokensOut: 100, model: "mock", error: null,
  };
}
