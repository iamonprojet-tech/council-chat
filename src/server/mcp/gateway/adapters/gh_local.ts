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
const GH_ISSUE_ARGS = new Set(["cwd", "title", "body", "labels"]);
const GH_MERGE_PR_ARGS = new Set(["cwd", "pr_number", "merge_method"]);
const GH_RELEASE_ARGS = new Set(["cwd", "tag", "title", "notes", "prerelease"]);
const ALLOWED_BASES = new Set(["main", "develop"]);
const ALLOWED_MERGE_METHODS = new Set(["merge", "squash", "rebase"]);
const BODY_STDIN_THRESHOLD_BYTES = 8 * 1024;
// PR-PROJECTS v0.96 — labels whitelist : alphanumeric + dash uniquement.
const LABEL_RE = /^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,50}$/;
const TAG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/;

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
        description: "Ouvre une pull request GitHub depuis un worktree local autorisé (CLI gh)",
        requiredScopes: ["gh:read", "gh:write"],
      },
      {
        name: "gh.issue",
        description: "Crée une issue GitHub depuis un worktree local autorisé",
        requiredScopes: ["gh:write"],
      },
      {
        name: "gh.merge_pr",
        description: "Fusionne une pull request ouverte (CLI gh — merge|squash|rebase autorisés)",
        requiredScopes: ["gh:write"],
      },
      {
        name: "gh.release_create",
        description: "Crée une release GitHub (tag + notes)",
        requiredScopes: ["gh:write"],
      },
    ];
  }

  async call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    switch (tool) {
      case "gh.create_pr":
        return this.callCreatePr(args);
      case "gh.issue":
        return this.callIssue(args);
      case "gh.merge_pr":
        return this.callMergePr(args);
      case "gh.release_create":
        return this.callReleaseCreate(args);
      default:
        return { ok: false, error: `unknown tool "${tool}" for gh adapter` };
    }
  }

  private async callCreatePr(args: Record<string, unknown>): Promise<ToolCallResult> {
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

  private async callIssue(args: Record<string, unknown>): Promise<ToolCallResult> {
    const unknown = rejectUnknownArgs(args, GH_ISSUE_ARGS);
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

    let labels: string[] = [];
    if (args.labels !== undefined) {
      if (!Array.isArray(args.labels)) {
        return { ok: false, error: "labels must be an array of strings" };
      }
      for (const l of args.labels) {
        if (typeof l !== "string" || !LABEL_RE.test(l)) {
          return { ok: false, error: `invalid label: ${JSON.stringify(l)}` };
        }
        labels.push(l);
      }
    }

    const argv = ["issue", "create", "--title", title];
    const input = Buffer.byteLength(body, "utf8") > BODY_STDIN_THRESHOLD_BYTES ? body : undefined;
    if (input !== undefined) argv.push("--body-file", "-");
    else argv.push("--body", body);
    for (const l of labels) argv.push("--label", l);

    const result = await runLocalCommand("gh", argv, { cwd, env: minimalEnv(true), input });
    if (!result.ok) return { ok: false, error: `gh issue failed: ${result.error}`, data: { result } };
    return { ok: true, data: { result } };
  }

  private async callMergePr(args: Record<string, unknown>): Promise<ToolCallResult> {
    const unknown = rejectUnknownArgs(args, GH_MERGE_PR_ARGS);
    if (unknown) return { ok: false, error: unknown };

    const cwd = resolveAllowedCwd(args.cwd);
    if (typeof cwd !== "string") return { ok: false, error: cwd.error };

    const prNumberRaw = args.pr_number;
    const prNumber = typeof prNumberRaw === "number" ? prNumberRaw : Number(prNumberRaw);
    if (!Number.isInteger(prNumber) || prNumber <= 0 || prNumber > 1_000_000) {
      return { ok: false, error: "pr_number must be a positive integer <= 1_000_000" };
    }

    const mergeMethod = args.merge_method === undefined ? "squash" : args.merge_method;
    if (typeof mergeMethod !== "string" || !ALLOWED_MERGE_METHODS.has(mergeMethod)) {
      return { ok: false, error: "merge_method must be one of: merge, squash, rebase" };
    }

    const argv = ["pr", "merge", String(prNumber), `--${mergeMethod}`];
    const result = await runLocalCommand("gh", argv, { cwd, env: minimalEnv(true) });
    if (!result.ok) return { ok: false, error: `gh pr merge failed: ${result.error}`, data: { result } };
    return { ok: true, data: { result } };
  }

  private async callReleaseCreate(args: Record<string, unknown>): Promise<ToolCallResult> {
    const unknown = rejectUnknownArgs(args, GH_RELEASE_ARGS);
    if (unknown) return { ok: false, error: unknown };

    const cwd = resolveAllowedCwd(args.cwd);
    if (typeof cwd !== "string") return { ok: false, error: cwd.error };

    const tag = requireString(args, "tag");
    if (typeof tag !== "string") return { ok: false, error: tag.error };
    if (!TAG_RE.test(tag)) return { ok: false, error: "tag must match [a-zA-Z0-9][a-zA-Z0-9._-]{0,80}" };

    const title = requireString(args, "title");
    if (typeof title !== "string") return { ok: false, error: title.error };
    const titleError = rejectControlChars("title", title);
    if (titleError) return { ok: false, error: titleError };

    const notes = requireString(args, "notes");
    if (typeof notes !== "string") return { ok: false, error: notes.error };
    if (notes.includes("\0")) return { ok: false, error: "notes contains NUL" };

    const prerelease = args.prerelease === true;

    const argv = ["release", "create", tag, "--title", title];
    const input = Buffer.byteLength(notes, "utf8") > BODY_STDIN_THRESHOLD_BYTES ? notes : undefined;
    if (input !== undefined) argv.push("--notes-file", "-");
    else argv.push("--notes", notes);
    if (prerelease) argv.push("--prerelease");

    const result = await runLocalCommand("gh", argv, { cwd, env: minimalEnv(true), input });
    if (!result.ok) return { ok: false, error: `gh release create failed: ${result.error}`, data: { result } };
    return { ok: true, data: { result } };
  }
}
