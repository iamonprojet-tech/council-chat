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

      // Write files before code execution
      if (files) {
        for (const [path, content] of Object.entries(files)) {
          if (typeof content === "string") {
            await sandbox.files.write(path, content);
          }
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

      return {
        ok: true,
        data: {
          stdout: runResult.stdout,
          stderr: runResult.stderr,
          exit_code: runResult.exitCode,
          duration_ms,
        },
      };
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
          // ignore
        }
      }
    }
  }
}
