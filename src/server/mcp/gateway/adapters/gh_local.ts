// P1.1 - Dedicated local gh.create_pr adapter.

import type { McpServerId, ToolAdapter, ToolCallResult, ToolSpec } from "../types.ts";
import {
  minimalEnv,
  rejectControlChars,
  rejectUnknownArgs,
  requireString,
  resolveAllowedCwd,
  runLocalCommand,
} from "./git_local.ts";

const GH_CREATE_PR_ARGS = new Set(["cwd", "title", "body", "base"]);
const ALLOWED_BASES = new Set(["main", "develop"]);
const BODY_STDIN_THRESHOLD_BYTES = 8 * 1024;

export class GhLocalAdapter implements ToolAdapter {
  readonly id = "gh" as McpServerId;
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
        name: "gh.create_pr",
        description: "Open a GitHub pull request from an allowed local worktree via gh CLI",
        requiredScopes: ["gh:read", "gh:write"],
      },
    ];
  }

  async call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    if (tool !== "gh.create_pr") {
      return { ok: false, error: `unknown tool "${tool}" for gh adapter` };
    }

    const unknown = rejectUnknownArgs(args, GH_CREATE_PR_ARGS);
    if (unknown) return { ok: false, error: unknown };

    const cwd = resolveAllowedCwd(args.cwd);
    if (typeof cwd !== "string") return { ok: false, error: cwd.error };

    const title = requireString(args, "title");
    if (typeof title !== "string") return { ok: false, error: title.error };
    const titleError = rejectControlChars("title", title);
    if (titleError) return { ok: false, error: titleError };

    const body = requireString(args, "body");
    if (typeof body !== "string") return { ok: false, error: body.error };
    if (body.includes("\0")) return { ok: false, error: "body contains NUL" };

    const base = args.base === undefined ? "main" : args.base;
    if (typeof base !== "string" || !ALLOWED_BASES.has(base)) {
      return { ok: false, error: "base must be one of: main, develop" };
    }

    const argv = ["pr", "create", "--title", title];
    const input = Buffer.byteLength(body, "utf8") > BODY_STDIN_THRESHOLD_BYTES ? body : undefined;
    if (input !== undefined) argv.push("--body-file", "-");
    else argv.push("--body", body);
    argv.push("--base", base);

    const result = await runLocalCommand("gh", argv, {
      cwd,
      env: minimalEnv(true),
      input,
    });
    if (!result.ok) {
      return { ok: false, error: `gh pr create failed: ${result.error}`, data: { result } };
    }
    return { ok: true, data: { result } };
  }
}
