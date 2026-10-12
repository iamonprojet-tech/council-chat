#!/usr/bin/env node
/** Offline Bash coverage for the release gate: static denominator elsewhere,
 * xtrace here supplies hits only. No provider, pull, or network is permitted. */
import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  constants,
  accessSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  canonicalShellLines,
  shellContinuationHasControl,
  shellHeredocModel,
} from "./diff-coverage-core.mjs";

const TRACE_PREFIX = "BOBY_SHELL_TRACE:";
const DEFAULT_IMAGE = "boby/sandbox-saas-test@sha256:358e41a5ef57831989470232d946a33041f0972168bab140a17fb4c453ce0341";
const NONRUNTIME_DOCKER_TOOL_PATHS = [
  "deploy/egress/derisk_real_cage_test.sh",
  "deploy/egress/proto_egress_test.sh",
  "deploy/sandbox/build-workspace-executor.sh",
  "deploy/sandbox/e2e-gateway-sandbox-codex.sh",
  "deploy/sandbox/e2e-gateway-sandbox.sh",
];
const ENSURE_SCRIPT = "deploy/sandbox/ensure-boby-docker.sh";
const RESET_SCRIPT = "deploy/sandbox/reset-boby-docker.sh";
const SCRIPT_PATHS = [
  "deploy/sandbox/build-agent-claude.sh",
  "deploy/sandbox/build-agent-codex.sh",
  "deploy/sandbox/workspace-supervisor.sh",
  "deploy/docker-nonruntime-boundary.sh",
  ...NONRUNTIME_DOCKER_TOOL_PATHS,
  ENSURE_SCRIPT,
  RESET_SCRIPT,
  "scripts/cross-review.sh",
];
const OLD_INVOCATION = "1f2e3d4c5b6a798801234567890abcde";
const NEW_INVOCATION = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";

export function parseShellCoverageArgs(argv) {
  if (argv.length !== 2 || argv[0] !== "--out" || !argv[1]) {
    throw new Error("usage: shell-coverage-runner --out <json>");
  }
  return { out: argv[1] };
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function writeExecutable(path, source) {
  writeFileSync(path, source, { mode: 0o700 });
  chmodSync(path, 0o700);
}

function continuationGroups(source) {
  const lines = source.toString("utf8").split(/\r?\n/);
  const groups = [];
  for (let index = 0; index < lines.length; index += 1) {
    const start = index + 1;
    let end = start;
    let current = index;
    for (;;) {
      const slashes = lines[current].match(/(\\+)\s*$/)?.[1]?.length ?? 0;
      if (slashes % 2 === 0 || current + 1 >= lines.length) break;
      current += 1;
      end = current + 1;
    }
    if (end > start) {
      groups.push({ start, end });
      index = current;
    }
  }
  return groups;
}

function controlBlockGroups(source) {
  const lines = source.toString("utf8").split(/\r?\n/);
  const stack = [];
  const groups = [];
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index].trim();
    if (/^(?:for|select|while|until)\b/.test(trimmed)) {
      stack.push(index + 1);
      continue;
    }
    if (/^done\b/.test(trimmed)) {
      const start = stack.pop();
      if (start && !/^done\s*;?\s*$/.test(trimmed)) groups.push({ start, end: index + 1 });
    }
  }
  return groups;
}

export function parseShellTrace(trace, aliases, token, allowedPaths) {
  if (aliases === undefined) aliases = new Map();
  if (allowedPaths === undefined) allowedPaths = null;
  if (!/^[a-f0-9]{32}$/.test(token ?? "")) throw new Error("token xtrace invalide");
  const hits = new Map();
  const marker = `${TRACE_PREFIX}${token}:`;
  for (const line of String(trace).split(/\r?\n/)) {
    let prefixEnd = 0;
    while (line[prefixEnd] === "+") prefixEnd += 1;
    if (prefixEnd === 0 || !line.startsWith(marker, prefixEnd)) continue;
    const payload = line.slice(prefixEnd + marker.length);
    let sourcePath = "";
    let lineText = "";
    let separator = payload.lastIndexOf(":");
    while (separator >= 0) {
      const previous = payload.lastIndexOf(":", separator - 1);
      const candidate = payload.slice(previous + 1, separator);
      if (/^[1-9][0-9]*$/.test(candidate) && previous >= 0) {
        sourcePath = payload.slice(0, previous);
        lineText = candidate;
        break;
      }
      separator = previous;
    }
    if (!sourcePath || !lineText) continue;
    const filename = aliases.get(sourcePath) ?? resolve(sourcePath);
    if (allowedPaths && !allowedPaths.has(filename)) {
      throw new Error(`trace shell hors périmètre: ${filename}`);
    }
    const lineNumber = Number(lineText);
    const perFile = hits.get(filename) ?? new Map();
    perFile.set(lineNumber, (perFile.get(lineNumber) ?? 0) + 1);
    hits.set(filename, perFile);
  }
  return hits;
}

function mergeHits(destination, incoming) {
  for (const [filename, hits] of incoming) {
    const target = destination.get(filename) ?? new Map();
    for (const [line, count] of hits) target.set(line, (target.get(line) ?? 0) + count);
    destination.set(filename, target);
  }
}

export function expandContinuationHits(source, rawHits, filename) {
  if (filename === undefined) filename = "shell-trace";
  const hits = new Map(rawHits);
  const traceableSource = shellHeredocModel(source.toString("utf8"), filename).sanitized.join("\n");
  for (const group of continuationGroups(traceableSource)) {
    const groupText = traceableSource.split(/\r?\n/).slice(group.start - 1, group.end).join("\n");
    const completeForHeader = /^\s*(?:for|select)\b[\s\S]*;\s*do\s*$/.test(groupText);
    if (shellContinuationHasControl(groupText) && !completeForHeader) {
      // Sécurité : conserver seulement les hits xtrace exacts. Un hit du premier
      // segment ne crédite jamais une ligne ultérieure en court-circuit/pipeline.
      continue;
    }
    let count = 0;
    for (let line = group.start; line <= group.end; line += 1) {
      count = Math.max(count, rawHits.get(line) ?? 0);
    }
    if (count === 0) continue;
    for (let line = group.start; line <= group.end; line += 1) {
      hits.set(line, Math.max(hits.get(line) ?? 0, count));
    }
  }
  // Une redirection portée par `done` appartient à la région de la boucle.
  // Bash ne trace jamais le délimiteur lui-même ; le header exécuté est la
  // preuve runtime correspondante, sans inventer de hit pour le corps.
  for (const group of controlBlockGroups(source)) {
    const count = rawHits.get(group.start) ?? 0;
    if (count > 0) hits.set(group.end, Math.max(hits.get(group.end) ?? 0, count));
  }
  return hits;
}

function run(command, args, options, accepted) {
  if (accepted === undefined) accepted = [0];
  const result = spawnSync(command, args, {
    ...options,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
  });
  if (!accepted.includes(result.status)) {
    throw new Error(
      `${command} ${args.join(" ")} a échoué (exit=${result.status ?? result.signal}): ` +
      String(result.stderr ?? result.stdout ?? "").slice(-4000),
    );
  }
  return result;
}

let traceSequence = 0;

/** Concatène les deux flux d'un run ; un flux absent vaut vide. */
function joinRunOutput(result) {
  let err = result.stderr;
  if (err === undefined || err === null) err = "";
  let out = result.stdout;
  if (out === undefined || out === null) out = "";
  return String(err) + String(out);
}

function traceHostScript(options, allHits) {
  const { script, env, cwd, traceEnv, traceToken, allowedPaths, accepted } = options;
  let { args, wrapper } = options;
  if (args === undefined) args = [];
  if (wrapper === undefined) wrapper = [];
  const tracePath = join(dirname(traceEnv), `host-trace-${traceSequence += 1}.log`);
  writeFileSync(tracePath, "", { mode: 0o600 });
  const traceFd = openSync(tracePath, "a");
  const argv = [...wrapper, "/bin/bash", "--noprofile", "--norc", "-x", script, ...args];
  let result;
  try {
    result = run(argv[0], argv.slice(1), {
      cwd,
      env: { ...env, BASH_ENV: traceEnv },
      stdio: ["ignore", "pipe", "pipe", traceFd],
    }, accepted);
  } finally {
    closeSync(traceFd);
  }
  mergeHits(allHits, parseShellTrace(readFileSync(tracePath, "utf8"), new Map(), traceToken, allowedPaths));
  return result;
}

function buildScriptScenarios(root, scratch, traceEnv, traceToken, allowedPaths, allHits, sourceEnv) {
  const mockBin = join(scratch, "build-bin");
  const dockerLog = join(scratch, "docker.log");
  mkdirSync(mockBin, { recursive: true, mode: 0o700 });
  writeExecutable(join(mockBin, "docker"), String.raw`#!/bin/bash
set -euo pipefail
printf '%s\n' "$*" >>"$BOBY_DOCKER_LOG"
if [ "\${1:-}" = build ]; then
  ctx="\${!#}"
  [ -f "$ctx/Dockerfile" ]
  [ -f "$ctx/workspace-supervisor.sh" ]
fi
exit 0
`);
  writeExecutable(join(mockBin, "ldd"), "#!/bin/sh\necho 'statically linked'\n");

  const baseEnv = {
    PATH: `${mockBin}:/usr/local/bin:/usr/bin:/bin`,
    HOME: scratch,
    NODE_ENV: "test",
    NO_COLOR: "1",
    BOBY_DOCKER_LOG: dockerLog,
    ...(sourceEnv.DOCKER_HOST ? { DOCKER_HOST: sourceEnv.DOCKER_HOST } : {}),
  };

  const claudeRoot = join(scratch, "claude-fixture");
  const claudeBinDir = join(claudeRoot, "bin");
  const claude = join(claudeBinDir, "claude");
  mkdirSync(claudeBinDir, { recursive: true });
  writeExecutable(claude, "#!/bin/sh\necho 'claude fixture 1.0'\n");
  const claudeSha = sha256(readFileSync(claude));
  const claudeScript = resolve(root, SCRIPT_PATHS[0]);
  traceHostScript({
    script: claudeScript,
    args: ["boby/coverage-claude:test"],
    cwd: root,
    traceEnv,
    traceToken,
    allowedPaths,
    env: { ...baseEnv, PATH: `${claudeBinDir}:${baseEnv.PATH}`, BOBY_CLAUDE_SHA256: claudeSha },
    accepted: [0],
  }, allHits);
  traceHostScript({
    script: claudeScript,
    cwd: root,
    traceEnv,
    traceToken,
    allowedPaths,
    env: {
      ...baseEnv,
      BOBY_BUILD_DOCKER_HOST: "unix:///run/user/1000/boby-docker/docker.sock",
    },
    accepted: [1],
  }, allHits);
  traceHostScript({
    script: claudeScript,
    cwd: root,
    traceEnv,
    traceToken,
    allowedPaths,
    env: { ...baseEnv, PATH: `${claudeBinDir}:${baseEnv.PATH}`, BOBY_CLAUDE_SHA256: "0".repeat(64) },
    accepted: [1],
  }, allHits);
  traceHostScript({
    script: claudeScript,
    cwd: root,
    traceEnv,
    traceToken,
    allowedPaths,
    env: { ...baseEnv, PATH: `${mockBin}:/usr/bin:/bin` },
    accepted: [1],
  }, allHits);

  const codexPkg = join(scratch, "codex-fixture", "@openai", "codex");
  const codexShimDir = join(codexPkg, "bin");
  const codexShim = join(codexShimDir, "codex");
  const codex = join(
    codexPkg,
    "node_modules", "@openai", "codex-linux-x64", "vendor",
    "x86_64-unknown-linux-musl", "bin", "codex",
  );
  mkdirSync(dirname(codex), { recursive: true });
  mkdirSync(codexShimDir, { recursive: true });
  writeExecutable(codexShim, "#!/bin/sh\nexit 0\n");
  writeExecutable(codex, "#!/bin/sh\necho 'codex fixture 1.0'\n");
  const codexSha = sha256(readFileSync(codex));
  const codexScript = resolve(root, SCRIPT_PATHS[1]);
  traceHostScript({
    script: codexScript,
    args: ["boby/coverage-codex:test"],
    cwd: root,
    traceEnv,
    traceToken,
    allowedPaths,
    env: { ...baseEnv, PATH: `${mockBin}:${codexShimDir}:/usr/bin:/bin`, BOBY_CODEX_SHA256: codexSha },
    accepted: [0],
  }, allHits);
  traceHostScript({
    script: codexScript,
    cwd: root,
    traceEnv,
    traceToken,
    allowedPaths,
    env: {
      ...baseEnv,
      BOBY_BUILD_DOCKER_HOST: "unix:///run/user/1000/boby-docker/docker.sock",
    },
    accepted: [1],
  }, allHits);
  traceHostScript({
    script: codexScript,
    cwd: root,
    traceEnv,
    traceToken,
    allowedPaths,
    env: { ...baseEnv, PATH: `${mockBin}:${codexShimDir}:/usr/bin:/bin`, BOBY_CODEX_SHA256: "0".repeat(64) },
    accepted: [1],
  }, allHits);
  writeExecutable(join(mockBin, "ldd"), "#!/bin/sh\necho 'linux-vdso.so.1'\n");
  traceHostScript({
    script: codexScript,
    cwd: root,
    traceEnv,
    traceToken,
    allowedPaths,
    env: { ...baseEnv, PATH: `${mockBin}:${codexShimDir}:/usr/bin:/bin`, BOBY_CODEX_SHA256: codexSha },
    accepted: [1],
  }, allHits);
  writeExecutable(join(mockBin, "ldd"), "#!/bin/sh\necho 'statically linked'\n");
  // Sans shim dans PATH, le script doit exercer son fallback natif explicite
  // et pinné. La fixture reste sous la racine temporaire : aucune installation
  // globale de Codex n'est requise pour mesurer cette branche hors ligne.
  const fallbackBin = join(scratch, "fallback-bin");
  mkdirSync(fallbackBin, { recursive: true });
  for (const command of [
    "awk", "cp", "cut", "dirname", "docker", "du", "find", "grep", "head",
    "ldd", "mktemp", "readlink", "rm", "rmdir", "sha256sum",
  ]) {
    const target = command === "docker" || command === "ldd"
      ? join(mockBin, command)
      : `/usr/bin/${command}`;
    symlinkSync(target, join(fallbackBin, command));
  }
  if (readFileSync(codexScript, "utf8").includes("BOBY_CODEX_NATIVE_BIN")) {
    traceHostScript({
      script: codexScript,
      cwd: root,
      traceEnv,
      traceToken,
      allowedPaths,
      env: { ...baseEnv, PATH: fallbackBin, BOBY_CODEX_NATIVE_BIN: "relative/codex" },
      accepted: [1],
    }, allHits);
  }
  const fallbackCodex = join(scratch, "codex-native-fallback");
  writeExecutable(fallbackCodex, "#!/bin/sh\necho 'codex native fallback fixture 1.0'\n");
  traceHostScript({
    script: codexScript,
    args: ["boby/coverage-codex-fallback:test"],
    cwd: root,
    traceEnv,
    traceToken,
    allowedPaths,
    env: {
      ...baseEnv,
      PATH: fallbackBin,
      BOBY_CODEX_NATIVE_BIN: fallbackCodex,
      BOBY_CODEX_SHA256: sha256(readFileSync(fallbackCodex)),
    },
    accepted: [0],
  }, allHits);

  const dockerCalls = readFileSync(dockerLog, "utf8");
  if (!dockerCalls.includes("build -t boby/coverage-claude:test") ||
      !dockerCalls.includes("run --rm --network=none boby/coverage-claude:test") ||
      !dockerCalls.includes("build -t boby/coverage-codex:test") ||
      !dockerCalls.includes("run --rm --network=none boby/coverage-codex:test")) {
    throw new Error("les smokes/builds shell attendus n'ont pas tous été observés");
  }
}

function nonRuntimeDockerBoundaryScenarios(
  root, scratch, traceEnv, traceToken, allowedPaths, allHits,
) {
  const allowedBuildHost = "unix:///run/user/1000/boby-build-test/coverage/docker.sock";
  for (const rel of NONRUNTIME_DOCKER_TOOL_PATHS) {
    traceHostScript({
      script: resolve(root, rel),
      cwd: root,
      traceEnv,
      traceToken,
      allowedPaths,
      env: {
        PATH: "/usr/local/bin:/usr/bin:/bin",
        HOME: scratch,
        BOBY_BUILD_DOCKER_HOST: "unix:///run/user/1000/boby-docker/docker.sock",
      },
      accepted: [1],
    }, allHits);
    // Frontière FRANCHIE : l'outil exporte le daemon autorisé puis s'arrête sur
    // sa propre pré-condition (clé absente ou client Docker hors PATH). Sans ce
    // second scénario, la ligne `export DOCKER_HOST` reste inatteignable — le
    // premier scénario quitte toujours avant elle.
    traceHostScript({
      script: resolve(root, rel),
      cwd: root,
      traceEnv,
      traceToken,
      allowedPaths,
      env: {
        PATH: "/usr/local/bin:/usr/bin:/bin",
        HOME: scratch,
        DOCKER_HOST: allowedBuildHost,
      },
      accepted: [2],
    }, allHits);
  }
  // La frontière elle-même : refus du daemon runtime, écho du daemon autorisé.
  const boundary = resolve(root, "deploy/docker-nonruntime-boundary.sh");
  const boundaryEnv = { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: scratch };
  const buildHost = allowedBuildHost;
  const refused = traceHostScript({
    script: boundary,
    cwd: root,
    traceEnv,
    traceToken,
    allowedPaths,
    env: { ...boundaryEnv, BOBY_BUILD_DOCKER_HOST: "unix:///run/user/1000/boby-docker/docker.sock" },
    accepted: [1],
  }, allHits);
  const allowed = traceHostScript({
    script: boundary,
    cwd: root,
    traceEnv,
    traceToken,
    allowedPaths,
    env: { ...boundaryEnv, DOCKER_HOST: buildHost },
    accepted: [0],
  }, allHits);
  if (!refused.stderr.includes("daemon runtime Boby dédié est interdit") ||
      allowed.stdout.trim() !== buildHost) {
    throw new Error("frontière Docker non-runtime non prouvée");
  }
}

function makeSupervisorFixture(scratch) {
  const source = join(scratch, "source");
  const archive = join(scratch, "source.tar");
  const patch = join(scratch, "workspace.patch");
  const manifest = join(scratch, "workspace-manifest.json");
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, "file.txt"), "baseline\n");
  writeFileSync(patch, "", { mode: 0o600 });
  writeFileSync(manifest, "", { mode: 0o600 });
  run("tar", ["-C", source, "-cf", archive, "."], { cwd: scratch, env: process.env });
  return { source, archive, patch, manifest, archiveSha: sha256(readFileSync(archive)) };
}

/** PATH/HOME du client Docker : replis explicites, jamais court-circuités. */
function dockerClientEnvFor(sourceEnv) {
  let path = sourceEnv.PATH;
  if (path === undefined || path === null) path = "/usr/local/bin:/usr/bin:/bin";
  let home = sourceEnv.HOME;
  if (home === undefined || home === null) home = "/tmp";
  const env = { PATH: path, HOME: home };
  if (sourceEnv.DOCKER_HOST) env.DOCKER_HOST = sourceEnv.DOCKER_HOST;
  return env;
}

function supervisorDockerArgs(options) {
  const { root, traceFile, traceEnv, traceToken, fixture, image, sourceEnv } = options;
  let { baseSha, sourceSha, command, mountSource, pgrepMock } = options;
  if (baseSha === undefined) baseSha = "b".repeat(40);
  if (sourceSha === undefined) sourceSha = fixture.archiveSha;
  if (command === undefined) command = ["/bin/sh", "-c", "printf 'agent-change\\n' > /workspace/file.txt"];
  if (mountSource === undefined) mountSource = true;
  if (pgrepMock === undefined) pgrepMock = null;
  const script = resolve(root, SCRIPT_PATHS[2]);
  const args = [
    "run", "--rm", "--pull=never", "--network=none", "--user", "0:0",
    "--cap-drop=ALL", "--cap-add=CHOWN", "--cap-add=SETUID", "--cap-add=SETGID",
    "--cap-add=SETPCAP", "--cap-add=KILL", "--security-opt=no-new-privileges",
    "--pids-limit=256", "--memory=1g", "--ulimit=fsize=34603008:34603008",
    "--tmpfs", "/workspace:rw,nosuid,nodev,exec,size=256m,nr_inodes=50000,mode=0755",
    "--tmpfs", "/control:rw,nosuid,nodev,noexec,size=256m,nr_inodes=50000,mode=0755",
    "--mount", `type=bind,src=${script},dst=/coverage/workspace-supervisor.sh,readonly`,
    "--mount", `type=bind,src=${traceFile},dst=/coverage/xtrace`,
    "--mount", `type=bind,src=${traceEnv},dst=/coverage/trace-env,readonly`,
    "--mount", `type=bind,src=${fixture.patch},dst=/run/boby-workspace.patch`,
    "--mount", `type=bind,src=${fixture.manifest},dst=/run/boby-workspace-manifest.json`,
    "-e", `BOBY_BASE_SHA=${baseSha}`,
    "-e", `BOBY_SOURCE_SHA256=${sourceSha}`,
  ];
  if (mountSource) {
    args.push("--mount", `type=bind,src=${fixture.archive},dst=/run/boby-source.tar,readonly`);
  }
  if (pgrepMock) {
    args.push("--mount", `type=bind,src=${pgrepMock},dst=/usr/bin/pgrep,readonly`);
  }
  args.push(
    "--entrypoint", "/bin/bash", image,
    "-c",
    "exec 3>>/coverage/xtrace; export BASH_ENV=/coverage/trace-env; exec /bin/bash --noprofile --norc -x \"$@\"",
    "boby-xtrace",
    "/coverage/workspace-supervisor.sh",
    ...command,
  );
  return args;
}

function runSupervisorScenario(options, allHits, accepted) {
  const traceFile = join(dirname(options.fixture.archive), "xtrace.log");
  writeFileSync(traceFile, "", { mode: 0o600 });
  const result = run(options.dockerBin, supervisorDockerArgs({ ...options, traceFile }), {
    cwd: options.root,
    env: { ...dockerClientEnvFor(options.sourceEnv), NODE_ENV: "test", NO_COLOR: "1" },
  }, accepted);
  const aliases = new Map([
    ["/coverage/workspace-supervisor.sh", resolve(options.root, SCRIPT_PATHS[2])],
  ]);
  mergeHits(allHits, parseShellTrace(
    readFileSync(traceFile, "utf8"), aliases, options.traceToken, options.allowedPaths,
  ));
  return result;
}

function supervisorScenarios(root, scratch, traceEnv, traceToken, allowedPaths, allHits, sourceEnv, image, dockerBin) {
  const docker = run(dockerBin, ["image", "inspect", "--format", "{{.Id}}", image], {
    cwd: root,
    env: dockerClientEnvFor(sourceEnv),
  });
  const imageId = docker.stdout.trim();
  if (!/^sha256:[a-f0-9]{64}$/.test(imageId)) throw new Error(`identité image shell coverage invalide: ${image}`);
  const bash = run(dockerBin, [
    "run", "--rm", "--pull=never", "--network=none", "--entrypoint", "/bin/bash", image, "--version",
  ], {
    cwd: root,
    env: dockerClientEnvFor(sourceEnv),
  });
  const bashVersion = bash.stdout.split(/\r?\n/, 1)[0].trim();
  if (!/^GNU bash, version /.test(bashVersion)) throw new Error("version Bash image illisible");

  const fresh = (name) => {
    const scenario = join(scratch, name);
    mkdirSync(scenario, { recursive: true });
    return makeSupervisorFixture(scenario);
  };
  const common = { root, traceEnv, traceToken, allowedPaths, image, sourceEnv, dockerBin };
  const success = fresh("success");
  runSupervisorScenario({ ...common, fixture: success }, allHits, [0]);
  const manifest = JSON.parse(readFileSync(success.manifest, "utf8"));
  if (manifest.version !== 2 || manifest.agent_exit !== 0 || manifest.patch_bytes < 1) {
    throw new Error("manifeste superviseur de succès invalide");
  }

  runSupervisorScenario({
    ...common,
    fixture: fresh("sha256"),
    baseSha: "c".repeat(64),
    command: ["/bin/true"],
  }, allHits, [0]);
  runSupervisorScenario({
    ...common,
    fixture: fresh("no-args"),
    mountSource: false,
    command: [],
  }, allHits, [125]);
  runSupervisorScenario({
    ...common,
    fixture: fresh("nested-gitlink"),
    command: [
      "/bin/sh", "-c",
      "mkdir /workspace/nested && git -C /workspace/nested init -q && " +
      "printf nested > /workspace/nested/file && git -C /workspace/nested add file && " +
      "git -C /workspace/nested -c user.name=boby -c user.email=boby@invalid commit -qm nested",
    ],
  }, allHits, [125]);
  runSupervisorScenario({
    ...common,
    fixture: fresh("bad-hash"),
    sourceSha: "0".repeat(64),
  }, allHits, [125]);
  runSupervisorScenario({
    ...common,
    fixture: fresh("agent-exit"),
    command: ["/bin/sh", "-c", "exit 7"],
  }, allHits, [7]);
  runSupervisorScenario({
    ...common,
    fixture: fresh("special"),
    command: ["/bin/sh", "-c", "mkfifo /workspace/pipe"],
  }, allHits, [125]);
  runSupervisorScenario({
    ...common,
    fixture: fresh("large-file"),
    command: ["/bin/sh", "-c", "/usr/bin/truncate -s 33554433 /workspace/large.bin"],
  }, allHits, [125]);
  runSupervisorScenario({
    ...common,
    fixture: fresh("large-tree"),
    command: ["/bin/sh", "-c", "for n in 1 2 3 4; do /usr/bin/truncate -s 26214400 /workspace/f$n; done"],
  }, allHits, [125]);
  runSupervisorScenario({
    ...common,
    fixture: fresh("attribute"),
    command: ["/bin/sh", "-c", "printf 'bomb ident -diff\\n' > /workspace/.gitattributes; printf '\\$Id\\$\\n' > /workspace/bomb"],
  }, allHits, [125]);
  runSupervisorScenario({
    ...common,
    fixture: fresh("symlink"),
    command: ["/bin/sh", "-c", "ln -s file.txt /workspace/link"],
  }, allHits, [125]);

  const pgrepMock = join(scratch, "pgrep-always-live");
  writeExecutable(pgrepMock, "#!/bin/sh\nexit 0\n");
  runSupervisorScenario({
    ...common,
    fixture: fresh("live-process"),
    command: ["/bin/true"],
    pgrepMock,
  }, allHits, [125]);
  return { image, image_id: imageId, bash_version: bashVersion, docker_sha256: sha256(readFileSync(dockerBin)) };
}

function dedicatedDaemonFixture(scratch) {
  const home = join(scratch, "dedicated");
  const dirs = {
    mock: join(home, "bin"),
    state: join(home, "state"),
    epoch: join(home, "epoch"),
    lock: join(home, "lock"),
    cgroupRoot: join(home, "cgroup"),
    slice: join(home, "cgroup", "boby-docker.slice"),
  };
  for (const path of [dirs.mock, dirs.state, dirs.epoch, dirs.lock, dirs.slice]) {
    mkdirSync(path, { recursive: true, mode: 0o700 });
  }
  // systemd et runuser sont remplacés par des doublures pilotées par fichiers :
  // le script réel s'exécute intégralement, seule la frontière système est fixée.
  writeExecutable(join(dirs.mock, "systemctl"), String.raw`#!/bin/bash
set -euo pipefail
state="$BOBY_MOCK_STATE"
printf '%s\n' "$*" >>"$state/calls.log"
if [ "$1" = --user ]; then shift; fi
if [ "$1" = is-system-running ]; then printf 'running\n'; exit 0; fi
unit="$2"
case "$1" in
  show)
    case "$4" in
      InvocationID) /bin/cat "$state/$unit.invocation" ;;
      ControlGroup) /bin/cat "$state/$unit.cgroup" ;;
      ActiveState) /bin/cat "$state/$unit.active" ;;
    esac
    ;;
  start)
    if [ -f "$state/$unit.next-invocation" ]; then
      /bin/cp "$state/$unit.next-invocation" "$state/$unit.invocation"
    fi
    printf 'active\n' >"$state/$unit.active"
    if [ -f "$state/next-epoch" ]; then
      /bin/cp "$state/next-epoch" /run/user/1000/boby-docker/epoch.ready
    fi
    ;;
  stop)
    if [ ! -f "$state/stop-noop" ]; then
      printf 'inactive\n' >"$state/$unit.active"
    fi
    ;;
esac
exit 0
`);
  writeExecutable(join(dirs.mock, "runuser"), String.raw`#!/bin/bash
set -euo pipefail
while [ "$1" != -- ]; do shift; done
shift
exec "$@"
`);
  writeFileSync(join(dirs.lock, "boby-docker-reset.lock"), "", { mode: 0o600 });
  return dirs;
}

function setDedicatedState(dirs, overrides) {
  const state = {
    invocation: OLD_INVOCATION,
    next: NEW_INVOCATION,
    cgroup: "/boby-docker.slice",
    active: "active",
    epoch: `{"version":1,"invocation_id":"${NEW_INVOCATION}"}`,
    procs: "999999",
    events: "populated 0",
    stopNoop: false,
    ...overrides,
  };
  writeFileSync(join(dirs.state, "boby-docker.service.invocation"), `${state.invocation}\n`, { mode: 0o600 });
  writeFileSync(join(dirs.state, "boby-docker.service.next-invocation"), `${state.next}\n`, { mode: 0o600 });
  writeFileSync(join(dirs.state, "boby-docker.service.active"), `${state.active}\n`, { mode: 0o600 });
  writeFileSync(join(dirs.state, "boby-docker.slice.cgroup"), `${state.cgroup}\n`, { mode: 0o600 });
  writeFileSync(join(dirs.state, "boby.service.active"), "active\n", { mode: 0o600 });
  writeFileSync(join(dirs.slice, "cgroup.procs"), `${state.procs}\n`, { mode: 0o600 });
  writeFileSync(join(dirs.slice, "cgroup.events"), `${state.events}\n`, { mode: 0o600 });
  rmSync(join(dirs.epoch, "epoch.ready"), { force: true });
  const stopNoop = join(dirs.state, "stop-noop");
  rmSync(stopNoop, { force: true });
  if (state.stopNoop) writeFileSync(stopNoop, "", { mode: 0o600 });
  const nextEpoch = join(dirs.state, "next-epoch");
  rmSync(nextEpoch, { force: true });
  if (state.epoch !== null) writeFileSync(nextEpoch, state.epoch, { mode: 0o600 });
  if (state.published) writeFileSync(join(dirs.epoch, "epoch.ready"), state.published, { mode: 0o600 });
  return state;
}

function dedicatedSandboxWrapper(dirs, bwrapBin, asRoot) {
  const args = [
    bwrapBin,
    "--ro-bind", "/", "/",
    "--dev", "/dev",
    "--proc", "/proc",
    "--tmpfs", "/run",
    "--bind", dirs.state, dirs.state,
    "--bind", dirs.epoch, "/run/user/1000/boby-docker",
    "--bind", dirs.lock, "/run/lock",
    "--bind", dirs.cgroupRoot, "/sys/fs/cgroup",
    "--ro-bind", join(dirs.mock, "systemctl"), "/usr/bin/systemctl",
    "--ro-bind", join(dirs.mock, "runuser"), "/usr/sbin/runuser",
    "--unshare-net",
    "--die-with-parent",
  ];
  // The fixture models the production UID inside a private user namespace;
  // the host account remains the isolated test user.
  const uid = asRoot ? "0" : "1000";
  args.push("--unshare-user", "--uid", uid, "--gid", uid);
  args.push("--");
  return args;
}

function dedicatedDaemonScenarios(root, scratch, traceEnv, traceToken, allowedPaths, allHits, sourceEnv) {
  const bwrapBin = executableFromPath("bwrap", sourceEnv);
  const flockBin = executableFromPath("flock", sourceEnv);
  const dirs = dedicatedDaemonFixture(scratch);
  const ensureScript = resolve(root, ENSURE_SCRIPT);
  const resetScript = resolve(root, RESET_SCRIPT);
  const baseEnv = {
    PATH: "/usr/bin:/bin",
    HOME: "/home/ubuntu",
    XDG_RUNTIME_DIR: "/run/user/1000",
    NO_COLOR: "1",
    BOBY_MOCK_STATE: dirs.state,
  };
  const observed = [];
  const scenario = (script, overrides, options) => {
    setDedicatedState(dirs, overrides);
    const result = traceHostScript({
      script,
      cwd: root,
      traceEnv,
      traceToken,
      allowedPaths,
      env: { ...baseEnv, ...options.env },
      wrapper: [
        ...(options.holdLock ? [flockBin, join(dirs.lock, "boby-docker-reset.lock")] : []),
        ...dedicatedSandboxWrapper(dirs, bwrapBin, options.asRoot),
      ],
      accepted: [options.exit],
    }, allHits);
    observed.push(joinRunOutput(result));
    return result;
  };

  // ensure-boby-docker.sh : garde de contexte, epoch systemd, epoch publié.
  scenario(ensureScript, {}, { exit: 1, asRoot: false, env: { XDG_RUNTIME_DIR: "/run/user/999" } });
  scenario(ensureScript, { next: "pas-un-epoch" }, { exit: 1, asRoot: false });
  scenario(ensureScript, { epoch: `{"version":1,"invocation_id":"${OLD_INVOCATION}"}` }, { exit: 1, asRoot: false });
  scenario(ensureScript, {}, { exit: 0, asRoot: false });

  // reset-boby-docker.sh : root, verrou, preuve causale d'un nouvel epoch.
  scenario(resetScript, {}, { exit: 1, asRoot: false });
  scenario(resetScript, {}, { exit: 1, asRoot: true, holdLock: true });
  scenario(resetScript, { invocation: "pas-un-epoch" }, { exit: 1, asRoot: true });
  scenario(resetScript, { stopNoop: true }, { exit: 1, asRoot: true });
  scenario(resetScript, { events: "populated 1" }, { exit: 1, asRoot: true });
  scenario(resetScript, { procs: "1" }, { exit: 1, asRoot: true });
  scenario(resetScript, { next: OLD_INVOCATION }, { exit: 1, asRoot: true });
  scenario(resetScript, { epoch: null }, { exit: 1, asRoot: true });
  scenario(resetScript, { epoch: `{"version":1,"invocation_id":"${OLD_INVOCATION}"}` }, { exit: 1, asRoot: true });
  const success = scenario(resetScript, {}, { exit: 0, asRoot: true });

  const expected = [
    "ensure-boby-docker: contexte ubuntu/rootless invalide",
    "ensure-boby-docker: daemon/epoch dédié indisponible",
    "ensure-boby-docker: epoch publié différent de systemd",
    "reset-boby-docker: root requis",
    "reset-boby-docker: reset déjà actif",
    "reset-boby-docker: identité ancien daemon absente",
    "reset-boby-docker: daemon encore actif après stop",
    "reset-boby-docker: ancien cgroup encore peuplé",
    "reset-boby-docker: ancien pid encore vivant (1)",
    "reset-boby-docker: nouvel epoch non prouvé",
    "reset-boby-docker: epoch.ready absent ou lien",
    "reset-boby-docker: epoch publié différent de systemd",
    `reset-boby-docker: reset causal ${OLD_INVOCATION} -> ${NEW_INVOCATION}`,
  ];
  const joined = observed.join("\n");
  const missing = expected.filter((message) => !joined.includes(message));
  const calls = readFileSync(join(dirs.state, "calls.log"), "utf8");
  const published = JSON.parse(readFileSync(join(dirs.epoch, "epoch.ready"), "utf8"));
  if (missing.length > 0 || published.invocation_id !== NEW_INVOCATION ||
      !calls.includes("--user kill --kill-whom=all --signal=SIGKILL boby-docker.slice") ||
      !calls.includes("start boby.service") || !success.stdout.includes("reset causal")) {
    throw new Error(`scénarios daemon dédié incomplets: ${missing.join(" | ")}`);
  }
}

function crossReviewScenarios(root, scratch, traceEnv, traceToken, allowedPaths, allHits, sourceEnv) {
  const traceFile = join(scratch, "cross-review-xtrace.log");
  writeFileSync(traceFile, "", { mode: 0o600 });
  run(process.execPath, ["--test", "tests/server/cross_review_script.test.ts"], {
    cwd: root,
    env: {
      PATH: sourceEnv.PATH,
      HOME: scratch,
      NODE_ENV: "test",
      BASH_ENV: traceEnv,
      BOBY_CROSS_REVIEW_TRACE_FILE: traceFile,
    },
  });
  mergeHits(allHits, parseShellTrace(readFileSync(traceFile, "utf8"), new Map(), traceToken, allowedPaths));
}

export function buildShellReport(root, hits, engine) {
  if (engine === undefined) engine = null;
  const files = {};
  for (const rel of SCRIPT_PATHS) {
    const path = resolve(root, rel);
    const source = readFileSync(path);
    const raw = hits.get(path) ?? new Map();
    const expanded = expandContinuationHits(source, raw, rel);
    const canonical = new Set(canonicalShellLines(source.toString("utf8"), rel));
    for (const line of expanded.keys()) {
      if (!canonical.has(line)) expanded.delete(line);
    }
    files[rel] = {
      source_sha256: sha256(source),
      hits: Object.fromEntries([...expanded].sort((a, b) => a[0] - b[0]).map(
        ([line, count]) => [String(line), count],
      )),
    };
  }
  return { version: 1, adapter: "boby-bash-xtrace-v2", engine, files };
}

function executableFromPath(name, sourceEnv) {
  for (const dir of String(sourceEnv.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    try {
      const canonical = realpathSync.native(candidate);
      const info = lstatSync(canonical);
      if (!info.isFile() || info.isSymbolicLink()) continue;
      accessSync(canonical, constants.R_OK | constants.X_OK);
      return canonical;
    } catch {
      // prochain PATH
    }
  }
  throw new Error(`${name} absent du PATH de couverture`);
}

export function runShellCoverage({ out }, dependencies) {
  if (dependencies === undefined) dependencies = {};
  const root = resolve(dependencies.root ?? process.cwd());
  const sourceEnv = dependencies.sourceEnv ?? process.env;
  const nonRuntimeDockerHost = sourceEnv.BOBY_BUILD_DOCKER_HOST ??
    sourceEnv.DOCKER_HOST ?? "unix:///run/user/1000/docker.sock";
  if (/^unix:\/\/.*\/boby-docker\//.test(nonRuntimeDockerHost)) {
    throw new Error("shell coverage: daemon runtime Boby interdit");
  }
  const nonRuntimeSourceEnv = { ...sourceEnv, DOCKER_HOST: nonRuntimeDockerHost };
  const image = dependencies.image ?? sourceEnv.BOBY_SHELL_COVERAGE_IMAGE ?? DEFAULT_IMAGE;
  if (!/^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,255}$/.test(image)) {
    throw new Error("image shell coverage invalide");
  }
  const scratch = mkdtempSync(join(tmpdir(), "boby-shell-coverage-"));
  const traceEnv = join(scratch, "trace-env");
  const traceToken = randomBytes(16).toString("hex");
  const allowedPaths = new Set(SCRIPT_PATHS.map((path) => resolve(root, path)));
  const dockerBin = dependencies.dockerBin ?? executableFromPath("docker", nonRuntimeSourceEnv);
  const allHits = new Map();
  try {
    writeFileSync(
      traceEnv,
      `export BASH_XTRACEFD=3\nPS4='+${TRACE_PREFIX}${traceToken}:\${BASH_SOURCE}:\${LINENO}:'\n`,
      { mode: 0o600 },
    );
    buildScriptScenarios(root, scratch, traceEnv, traceToken, allowedPaths, allHits, nonRuntimeSourceEnv);
    nonRuntimeDockerBoundaryScenarios(root, scratch, traceEnv, traceToken, allowedPaths, allHits);
    dedicatedDaemonScenarios(root, scratch, traceEnv, traceToken, allowedPaths, allHits, nonRuntimeSourceEnv);
    const engine = supervisorScenarios(
      root, scratch, traceEnv, traceToken, allowedPaths, allHits, nonRuntimeSourceEnv, image, dockerBin,
    );
    crossReviewScenarios(root, scratch, traceEnv, traceToken, allowedPaths, allHits, nonRuntimeSourceEnv);
    const report = buildShellReport(root, allHits, engine);
    mkdirSync(dirname(resolve(out)), { recursive: true });
    writeFileSync(resolve(out), `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
    return report;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    runShellCoverage(parseShellCoverageArgs(process.argv.slice(2)));
  } catch (error) {
    let message = error?.message;
    if (message === undefined || message === null) message = error;
    console.error(`SHELL_COVERAGE_FAIL ${message}`);
    process.exitCode = 1;
  }
}
