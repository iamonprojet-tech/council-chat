import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { log } from "../logger.ts";
import { runCli, safeEnv } from "./process.ts";

// `Agent` : sous-agents (outil `Task` des anciennes versions). Ils héritent du même bac à sable et des mêmes outils ;
// le Bureau les montre un par un (bureau_actions.ts).
const TOOLS = "Read,Write,Edit,Bash,Glob,Grep,WebSearch,WebFetch,Agent";
export const ATELIER_UNAVAILABLE = "Atelier indisponible sur ce serveur";
/** Sans bac à sable, la réponse continue sans outils : un serveur mal préparé ne coupe pas les discussions. */
export const ATELIER_FALLBACK_NOTE = `⚠️ ${ATELIER_UNAVAILABLE} : réponse sans création de fichiers.\n\n`;
/** bubblewrap refuse `-V` (seul `--version` existe) ; socat accepte `-V`. */
/** Le pont réseau de Claude sous Linux crée `<TMPDIR>/claude-socks-<16 hex>.sock` : 107 octets au plus (sun_path). */
export function linuxSocketPathFits(path: string): boolean {
  return Buffer.byteLength(join(path, "tmp", "claude-socks-0123456789abcdef.sock")) <= 107;
}
// Vrai lancement de bwrap avec /proc : sous systemd, ProtectKernelTunables=yes l'empêche (--version passe quand même).
export const LINUX_SANDBOX_PROBES = [
  ["bwrap", "--unshare-pid", "--die-with-parent", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--", "/usr/bin/true"],
  ["socat", "-V"],
] as const;

/** Aucun préfixe fournisseur, proxy, hook utilisateur ou secret du serveur. */
export function atelierEnv(path: string): NodeJS.ProcessEnv {
  const base = safeEnv();
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["PATH", "HOME", "USER", "LOGNAME", "LANG", "TERM"]) if (base[key]) env[key] = base[key];
  env.TMPDIR = join(path, "tmp");
  env.PWD = path;
  env.CLAUDE_CODE_TMPDIR = join(path, "tmp");
  return env;
}

/**
 * Sur Mac, `/tmp` est un lien vers `/private/tmp`. L'outil Bash de Claude y note son dossier courant après chaque
 * commande (`/tmp/claude-<uid>/cwd-…`) : sans le droit de lire ce lien, toute commande finissait par
 * « operation not permitted » et un code de sortie 1. Seul le lien est lisible, pas le contenu de `/private/tmp`
 * (vérifié : `ls /private/tmp` reste refusé). Ailleurs `/tmp` est un vrai dossier : rien n'est ajouté.
 */
const TMP_LINK = process.platform === "darwin" ? ["/tmp"] : [];

export function atelierClaudeArgs(path: string, hooksPath?: string): string[] {
  const hooks = hooksPath ? JSON.parse(readFileSync(hooksPath, "utf8")) : {};
  const settings = {
    ...hooks,
    permissions: { blockReadsOutsideWorkingDirectories: true },
    sandbox: {
      enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false, excludedCommands: [],
      credentials: { envVars: ["BOBY_HOOK_TOKEN", "BOBY_HOOK_SOCK", "BOBY_HOOK_RUN"].map((name) => ({ name, mode: "deny" })) },
      filesystem: { allowWrite: [path], denyRead: ["/"], allowRead: ["/bin", "/sbin", "/usr", "/lib", "/lib64", "/opt/homebrew", "/System", "/Library/Apple", "/Library/Developer", "/Library/Frameworks", "/dev", "/private/etc", "/etc", path, ...TMP_LINK] },
      network: { allowedDomains: [], deniedDomains: ["*"], strictAllowlist: true, allowAllUnixSockets: false, allowLocalBinding: false },
    },
  };
  return ["--restricted", "--strict-mcp-config", "--no-session-persistence", "--disable-slash-commands",
    "--tools", TOOLS, "--allowedTools", TOOLS, "--permission-mode", "dontAsk",
    "--settings", JSON.stringify(settings)];
}

/** Profil workspace-write resserré : même la lecture hors atelier est interdite. `lectureSeule` : sans recherche web. */
export function atelierCodexArgs(path: string, lectureSeule = false): string[] {
  return ["--ignore-user-config", "--ignore-rules", "--ephemeral", "--strict-config",
    "-c", 'approval_policy="never"',
    "-c", 'default_permissions="atelier"',
    "-c", 'permissions.atelier.filesystem={":root"="deny",":slash_tmp"="deny",":tmpdir"="write",":minimal"="read","/opt/homebrew"="read",":workspace_roots"="write"}',
    "-c", "permissions.atelier.network.enabled=false",
    "-c", `web_search="${lectureSeule ? "disabled" : "live"}"`, // lecture seule (contenu non fiable) : aucune requête vers l'extérieur
    "-c", "project_doc_max_bytes=0", "-c", "agents.enabled=false",
    "-c", "features.apps=false", "-c", "features.plugins=false",
    "-c", "features.skill_search=false", "-c", "features.skip_host_skill_discovery=true",
    "-c", "features.shell_snapshot=false", "-c", "allow_login_shell=false",
    "-c", 'shell_environment_policy.inherit="none"',
    "-c", `shell_environment_policy.set={PATH="/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin",HOME=${JSON.stringify(path)},TMPDIR=${JSON.stringify(join(path, "tmp"))}}`];
}

/** Vérifie le mécanisme OS avant toute inférence ; le CLI reste lui-même fail-closed. */
async function checkNativeSandbox(cli: string, agent: "claude" | "codex", path: string, signal?: AbortSignal): Promise<void> {
  mkdirSync(join(path, "tmp"), { recursive: true, mode: 0o700 });
  if (process.platform !== "darwin" && process.platform !== "linux") throw new Error(ATELIER_UNAVAILABLE);
  if (process.platform === "darwin") {
    const result = await runCli("/usr/bin/sandbox-exec", ["-p", "(version 1)(deny default)(allow process-exec)(allow process-fork)(allow file-read*)(allow sysctl-read)(allow mach-lookup)", "/usr/bin/true"], { env: atelierEnv(path), timeoutMs: 5000, signal });
    if (result.code !== 0) throw new Error(ATELIER_UNAVAILABLE);
  } else if (agent === "claude") {
    if (!linuxSocketPathFits(path)) throw new Error(`${ATELIER_UNAVAILABLE} : chemin de l'atelier trop long`);
    for (const [command, ...args] of LINUX_SANDBOX_PROBES) {
      const result = await runCli(command, args, { env: atelierEnv(path), timeoutMs: 5000, signal });
      if (result.code !== 0) throw new Error(ATELIER_UNAVAILABLE);
    }
  }
  const version = await runCli(cli, ["--version"], { env: atelierEnv(path), timeoutMs: 5000, signal });
  const minimum = agent === "claude" ? [2, 1, 302] : [0, 163, 0];
  const actual = version.stdout.match(/(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number);
  if (!actual || actual.reduce((n, v, i) => n || Math.sign(v - minimum[i]), 0) < 0) throw new Error(`${ATELIER_UNAVAILABLE} : CLI trop ancien`);
  if (agent === "codex") {
    const config = atelierCodexArgs(path);
    const options: string[] = [];
    for (let i = 0; i < config.length; i++) if (config[i] === "-c" && config[i + 1].startsWith("permissions.")) options.push(config[i], config[++i]);
    const result = await runCli(cli, ["sandbox", "-C", path, "-P", "atelier", ...options, "--", "/usr/bin/true"], { env: atelierEnv(path), timeoutMs: 8000, signal });
    if (result.code !== 0) throw new Error(`codex sandbox ${result.code} : ${result.stderr.slice(-500)}`);
  }
}

export async function checkAtelierSandbox(cli: string, agent: "claude" | "codex", path: string, signal?: AbortSignal): Promise<void> {
  try { await checkNativeSandbox(cli, agent, path, signal); }
  catch (err) {
    // Le repli est silencieux pour l'utilisateur : la cause exacte doit rester dans le journal.
    log("error", { scope: "atelier.sandbox", agent, error: err instanceof Error ? err.message : String(err) });
    throw new Error(ATELIER_UNAVAILABLE);
  }
}
