// PR-PROJECTS v0.97 — E2B sandbox adapter.
//
// E2B = disposable microVMs for running untrusted code.
// Exposes a single tool: sandbox.run_code.
//
// E2B_API_KEY required. If missing → install_status="pending".
// Timeout 60s by default, hard cap 300s.
// Anti-abuse: rate limit of 10 concurrent sandboxes.

import { Sandbox } from "e2b";
import type { ToolAdapter, ToolSpec, ToolCallResult } from "../types.ts";
import { db } from "../../../db.ts";

export class E2BSandboxAdapter implements ToolAdapter {
  readonly id = "e2b_sandbox" as const;
  private apiKey: string | null = null;
  private connected = false;
  private activeSandboxes = 0;

  async connect(_config: Record<string, unknown> = {}): Promise<{ ok: boolean; error?: string }> {
    const key = process.env.E2B_API_KEY || _config.E2B_API_KEY;
    if (!key || typeof key !== "string" || key.trim().length === 0) {
      this.connected = false;
      try {
        db.prepare("UPDATE tools_registry SET install_status = 'pending' WHERE server_id = 'e2b_sandbox'").run();
      } catch (err) {
        // ignore if database/table is not initialized yet
      }
      return { ok: false, error: "E2B_API_KEY missing in environment" };
    }
    this.apiKey = key;
    this.connected = true;
    try {
      db.prepare("UPDATE tools_registry SET install_status = 'ready' WHERE server_id = 'e2b_sandbox'").run();
    } catch (err) {
      // ignore
    }
    return { ok: true };
  }

  isConnected(): boolean {
    return this.connected;
  }

  listTools(): ToolSpec[] {
    return [
      {
        name: "sandbox.run_code",
        description: "Run code (Python, Node, or Bash) in a secure isolated E2B microVM.",
        requiredScopes: [],
      },
    ];
  }

  async call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    if (tool !== "sandbox.run_code") {
      return { ok: false, error: `unknown tool "${tool}" for e2b_sandbox adapter` };
    }
    if (!this.connected || !this.apiKey) {
      return { ok: false, error: "e2b_sandbox adapter not connected (missing E2B_API_KEY)" };
    }

    const { language, code, timeout_ms, files } = args;

    if (typeof code !== "string" || code.trim().length === 0) {
      return { ok: false, error: "code (string) is required" };
    }

    if (language !== "python" && language !== "node" && language !== "bash") {
      return { ok: false, error: "language must be one of 'python', 'node', or 'bash'" };
    }

    if (files !== undefined && (typeof files !== "object" || files === null || Array.isArray(files))) {
      return { ok: false, error: "files must be a path-to-content object" };
    }

    // Rate Limit: max 10 concurrent sandboxes
    if (this.activeSandboxes >= 10) {
      return { ok: false, error: "E2B Sandbox rate limit exceeded: maximum of 10 concurrent sandboxes allowed" };
    }

    // Timeout duration logic
    const defaultTimeout = 60_000;
    const maxTimeout = 300_000;
    let timeoutMs = defaultTimeout;
    if (typeof timeout_ms === "number" && Number.isFinite(timeout_ms)) {
      timeoutMs = Math.min(maxTimeout, Math.max(1000, timeout_ms));
    }

    this.activeSandboxes++;
    let sandbox: Sandbox | null = null;
    const t0 = Date.now();

    try {
      sandbox = await Sandbox.create({
        apiKey: this.apiKey,
        timeoutMs: timeoutMs + 10_000, // 10s grace period for safety
      });

      // Fix cross-audit Codex : allowlist files (/tmp/ ou /home/user/, pas de
      // chemins absolus arbitraires) + limites taille/nombre.
      if (files) {
        const fileEntries = Object.entries(files);
        if (fileEntries.length > 20) {
          return { ok: false, error: "max 20 files per call" };
        }
        let totalBytes = 0;
        for (const [path, content] of fileEntries) {
          if (typeof content !== "string") continue;
          if (!/^(\/tmp\/|\/home\/user\/)/.test(path) || path.includes("..") || path.includes("\0")) {
            return { ok: false, error: `file path "${path}" hors allowlist (/tmp/ ou /home/user/, pas de ..)` };
          }
          if (content.length > 1024 * 1024) {
            return { ok: false, error: `file "${path}" trop gros (>1 MiB)` };
          }
          totalBytes += content.length;
          if (totalBytes > 4 * 1024 * 1024) {
            return { ok: false, error: "total files >4 MiB" };
          }
          await sandbox.files.write(path, content);
        }
      }

      let cmd = "";
      if (language === "python") {
        const scriptPath = "/tmp/main.py";
        await sandbox.files.write(scriptPath, code);
        cmd = `python3 ${scriptPath}`;
      } else if (language === "node") {
        const scriptPath = "/tmp/main.js";
        await sandbox.files.write(scriptPath, code);
        cmd = `node ${scriptPath}`;
      } else if (language === "bash") {
        const scriptPath = "/tmp/run.sh";
        await sandbox.files.write(scriptPath, code);
        cmd = `bash ${scriptPath}`;
      }

      const runResult = await sandbox.commands.run(cmd, {
        timeoutMs,
      });

      const duration_ms = Date.now() - t0;

      // Fix cross-audit Codex : plafond stdout/stderr 256 KB chacun pour
      // éviter qu'un run qui imprime "while true" mange toute la mémoire/log.
      const OUTPUT_CAP_BYTES = 256 * 1024;
      const capString = (s: string): string => {
        if (typeof s !== "string") return "";
        if (s.length <= OUTPUT_CAP_BYTES) return s;
        return s.slice(0, OUTPUT_CAP_BYTES) + `\n…[tronqué à ${OUTPUT_CAP_BYTES} bytes]`;
      };

      const data = {
        stdout: capString(runResult.stdout ?? ""),
        stderr: capString(runResult.stderr ?? ""),
        exit_code: runResult.exitCode,
        duration_ms,
        truncated:
          (runResult.stdout?.length ?? 0) > OUTPUT_CAP_BYTES ||
          (runResult.stderr?.length ?? 0) > OUTPUT_CAP_BYTES,
      };
      // exit_code != 0 = échec du script. Avant, ok:true → le workflow croyait
      // au succès. On renvoie ok:false avec les diagnostics (l'agent voit
      // l'erreur et se corrige). exitCode null/undefined => traité comme 0.
      if (typeof runResult.exitCode === "number" && runResult.exitCode !== 0) {
        return {
          ok: false,
          error: `script exited with code ${runResult.exitCode}${runResult.stderr ? `: ${capString(runResult.stderr)}` : ""}`,
          data,
        };
      }
      return { ok: true, data };
    } catch (err) {
      const duration_ms = Date.now() - t0;
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        error: `Sandbox execution failed: ${msg}`,
        data: {
          stdout: "",
          stderr: msg,
          exit_code: -1,
          duration_ms,
        },
      };
    } finally {
      this.activeSandboxes--;
      if (sandbox) {
        try {
          await sandbox.kill();
        } catch (closeErr) {
          // Fix cross-audit Codex : si kill échoue, on logue au lieu de
          // swallow silencieux. La microVM survivra jusqu'au timeout E2B
          // mais on a la trace pour diagnostic / facturation.
          const msg = closeErr instanceof Error ? closeErr.message : String(closeErr);
          console.warn("[e2b_sandbox] sandbox.kill() failed:", msg.slice(0, 200));
        }
      }
    }
  }
}
