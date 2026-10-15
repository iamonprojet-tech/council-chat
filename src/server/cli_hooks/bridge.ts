// Spec 008 — façade du pont hooks : instance unique + gate `cli_hooks.enabled`.
//
// Les sites de spawn appellent `registerCliRun(...)` : ils reçoivent `null`
// (= strictement aucun changement d'argv ni d'env) tant que le gate est OFF ou
// que le pont n'écoute pas. Aucune exception ne remonte jamais vers un site de
// spawn : un pont cassé dégrade l'observabilité, il ne casse pas un run.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { log } from "../logger.ts";
import type { Emit } from "../protocol.ts";
import { isCliHooksEnabled, isCliHooksEnforce, readCliHooksSettings } from "./config.ts";
import type { CliRunKind } from "./policy.ts";
import {
  HookBridgeServer,
  SOCKET_PATH_MAX_BYTES,
  defaultRunsRoot,
  defaultSocketPath,
  gcOrphanRunDirs,
  type CliRunBilling,
  type CliRunHandle,
} from "./server.ts";
import { purgeCliHookRuns } from "./store.ts";

export const RUN_RETENTION_DAYS = 30;

let instance: HookBridgeServer | null = null;
let socketPathFallback = false;

/** Chemin du socket : sous la racine de données, ou un dossier temporaire 0700 si le chemin dépasse la limite AF_UNIX. */
export function resolveBridgeSocketPath(preferred: string = defaultSocketPath()): { path: string; fallback: boolean } {
  if (Buffer.byteLength(preferred, "utf8") <= SOCKET_PATH_MAX_BYTES) return { path: preferred, fallback: false };
  return { path: join(mkdtempSync(join(tmpdir(), "boby-hk-")), "bridge.sock"), fallback: true };
}

export interface StartCliHooksBridgeOptions {
  socketPath?: string;
  runsRoot?: string;
  now?: () => Date;
}

/** Démarre le pont (toujours, gate ou pas : un socket dormant n'enregistre aucun run tant que OFF). */
export async function startCliHooksBridge(emit: Emit, opts: StartCliHooksBridgeOptions = {}): Promise<HookBridgeServer> {
  if (instance) return instance;
  const runsRoot = opts.runsRoot ?? defaultRunsRoot();
  const orphans = gcOrphanRunDirs(runsRoot);
  const purged = purgeCliHookRuns(new Date(Date.now() - RUN_RETENTION_DAYS * 86_400_000).toISOString());
  const resolved = resolveBridgeSocketPath(opts.socketPath);
  socketPathFallback = resolved.fallback;
  const server = new HookBridgeServer({ emit, runsRoot, now: opts.now });
  await server.start(resolved.path);
  instance = server;
  log("event", {
    msg: "cli_hooks.bridge.started",
    socket_fallback: resolved.fallback,
    orphan_dirs_removed: orphans,
    runs_purged: purged,
    enabled: isCliHooksEnabled(),
    enforce: isCliHooksEnforce(),
  });
  return server;
}

export async function stopCliHooksBridge(): Promise<void> {
  const server = instance;
  instance = null;
  if (server) await server.stop();
}

export function getCliHooksBridge(): HookBridgeServer | null {
  return instance;
}

export interface RegisterCliRunInput {
  runId: string;
  kind: CliRunKind;
  billing?: CliRunBilling;
  /** IA qui agit (identifiant de connecteur, ex. `claude`) ; absente si le site ne la connaît pas. */
  agent?: string;
  /** Kind `agentic` : run agentique piloté. */
  parentRunId?: string;
  /** Observabilité seule quel que soit `cli_hooks.enforce` (driver agentique : capture-and-stop inchangé). */
  observeOnly?: boolean;
}

/**
 * Enregistre un run si le gate est ON et le pont écoute. `null` sinon : le site
 * de spawn n'ajoute alors ni argument ni variable d'environnement.
 */
export function registerCliRun(input: RegisterCliRunInput): CliRunHandle | null {
  try {
    if (!isCliHooksEnabled()) return null;
    const server = instance;
    if (!server || !server.listening) return null;
    const enforce = input.observeOnly ? false : isCliHooksEnforce();
    return server.registerRun({
      runId: input.runId,
      kind: input.kind,
      enforce,
      billing: input.billing,
      agent: input.agent,
      parentRunId: input.parentRunId,
    });
  } catch (error) {
    log("error", { msg: "cli_hooks.register_failed", kind: input.kind, error: String(error).slice(0, 200) });
    return null;
  }
}

export interface CliHooksStatus {
  ok: true;
  enabled: boolean;
  enforce: boolean;
  loop_cap: number;
  listening: boolean;
  active_runs: number;
  rejected_frames: number;
  socket_path_fallback: boolean;
  /** Fail-open en observabilité, fail-closed (deny) en enforce — écrit noir sur blanc (spec §Risques). */
  fail_mode: { observe: "open"; enforce: "closed" };
  /** La cage n'a de hooks que si l'image embarque `node` : vérifié sur Dockerfile.agent-claude (node:22). Codex : phase 2. */
  cage: { claude: "shim-mounted"; codex: "not-wired" };
}

export function cliHooksStatus(): CliHooksStatus {
  const settings = readCliHooksSettings();
  return {
    ok: true,
    enabled: settings.enabled,
    enforce: settings.enforce,
    loop_cap: settings.loop_cap,
    listening: instance?.listening ?? false,
    active_runs: instance?.activeRunCount ?? 0,
    rejected_frames: instance?.rejectedFrames ?? 0,
    socket_path_fallback: socketPathFallback,
    fail_mode: { observe: "open", enforce: "closed" },
    cage: { claude: "shim-mounted", codex: "not-wired" },
  };
}

/** Réservé aux tests : remplace l'instance (ex. pont démarré à la main sur un socket court). */
export function _setCliHooksBridgeForTest(server: HookBridgeServer | null): void {
  if (process.env.NODE_ENV !== "test") throw new Error("_setCliHooksBridgeForTest réservé aux tests");
  instance = server;
}
