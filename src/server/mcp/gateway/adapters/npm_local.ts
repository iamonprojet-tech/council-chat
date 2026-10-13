// P1.1 - Dedicated local npm.test adapter.

import type { McpServerId, ToolAdapter, ToolCallResult, ToolSpec } from "../types.ts";
import {
  minimalEnv,
  rejectUnknownArgs,
  resolveAllowedCwd,
  runLocalCommand,
} from "./git_local.ts";

const NPM_TEST_ARGS = new Set(["cwd", "script"]);
const ALLOWED_SCRIPTS = new Set(["check", "test", "test:workflows", "test:connectors", "test:web", "test:all"]);

export class NpmLocalAdapter implements ToolAdapter {
  readonly id = "npm" as McpServerId;
  private connected = true;

  async connect(_config: Record<string, unknown> = {}): Promise<{ ok: boolean; error?: string }> {
    this.connected = true;
    return { ok: true };
  }

  isConnected(): boolean {
    return this.connected;
  }

  listTools(): ToolSpec[] {
    return [
      {
        name: "npm.test",
        description: "Lance un script npm de validation autorisé dans un worktree local permis",
        requiredScopes: ["dev:test"],
      },
    ];
  }

  async call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    if (tool !== "npm.test") {
      return { ok: false, error: `unknown tool "${tool}" for npm adapter` };
    }

    const unknown = rejectUnknownArgs(args, NPM_TEST_ARGS);
    if (unknown) return { ok: false, error: unknown };

    const cwd = resolveAllowedCwd(args.cwd);
    if (typeof cwd !== "string") return { ok: false, error: cwd.error };

    const script = args.script === undefined ? "check" : args.script;
    if (typeof script !== "string" || !ALLOWED_SCRIPTS.has(script)) {
      return { ok: false, error: "script must be one of: check, test:workflows, test:connectors, test:web, test:all" };
    }

    const result = await runLocalCommand("npm", ["run", script], {
      cwd,
      env: minimalEnv(),
    });
    if (!result.ok) {
      return { ok: false, error: `npm run ${script} failed: ${result.error}`, data: { result } };
    }
    return { ok: true, data: { result } };
  }
}
