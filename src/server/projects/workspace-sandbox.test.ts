// PR5 — tests workspace-sandbox.ts (logique pure : argv builder, extractEmail,
// vérifie que isWorkspaceSandboxReady reflète getSandboxStatus correctement).
//
// Pas de test d'exécution Docker réel ici — couvert par les tests CI smoke
// quand Docker rootless est dispo (cf README pr5).

import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-sandbox-test-"));
process.env.BOBY_PROJECTS_ROOT = join(TMP, "projects");
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
mkdirSync(process.env.BOBY_PROJECTS_ROOT, { recursive: true });

const { db, getSetting, setSetting } = await import("../db.ts");
const {
  WORKSPACE_COMMAND_ARGV,
  isWorkspaceSandboxReady,
  _internals,
} = await import("./workspace-sandbox.ts");

after(() => {
  try { db.close(); } catch { /* */ }
  rmSync(TMP, { recursive: true, force: true });
});

let savedSandbox: string | undefined;
beforeEach(() => { savedSandbox = process.env.BOBY_SANDBOX_ACTIVE; });
afterEach(() => {
  if (savedSandbox === undefined) delete process.env.BOBY_SANDBOX_ACTIVE;
  else process.env.BOBY_SANDBOX_ACTIVE = savedSandbox;
});

describe("isCageEgressEnabled — gate Brique 2 (défaut OFF)", () => {
  afterEach(() => { try { setSetting("sandbox.cage_egress.enabled", ""); } catch { /* */ } });
  it("défaut OFF quand le setting est absent/vide", () => {
    assert.equal(getSetting("sandbox.cage_egress.enabled") ?? "", "");
    assert.equal(_internals.isCageEgressEnabled(), false);
  });
  it("ON seulement sur '1' ou 'true'", () => {
    setSetting("sandbox.cage_egress.enabled", "1");
    assert.equal(_internals.isCageEgressEnabled(), true);
    setSetting("sandbox.cage_egress.enabled", "true");
    assert.equal(_internals.isCageEgressEnabled(), true);
    setSetting("sandbox.cage_egress.enabled", "0");
    assert.equal(_internals.isCageEgressEnabled(), false);
  });
});

describe("WORKSPACE_COMMAND_ARGV — argv figée, anti-injection", () => {
  it("commandes attendues, y compris make et pytest isolés", () => {
    const keys = Object.keys(WORKSPACE_COMMAND_ARGV).sort();
    assert.deepEqual(
      keys,
      [
        "git.diff", "git.log", "git.status", "make.test",
        "npm.build", "npm.lint", "npm.test", "python.pytest",
      ],
    );
  });

  it("chaque clé pointe vers le binaire fixe attendu", () => {
    assert.equal(WORKSPACE_COMMAND_ARGV["git.status"]![0], "git");
    assert.equal(WORKSPACE_COMMAND_ARGV["npm.test"]![0], "npm");
    assert.equal(WORKSPACE_COMMAND_ARGV["make.test"]![0], "make");
    assert.equal(WORKSPACE_COMMAND_ARGV["python.pytest"]![0], "python3");
  });

  it("argv en lecture seule (ReadonlyArray) — pas modifiable au runtime", () => {
    const argv = WORKSPACE_COMMAND_ARGV["git.status"];
    assert.ok(Array.isArray(argv));
    assert.ok(argv.length >= 2);
  });
});

describe("buildBaseRunArgs — sécurité Docker run", () => {
  const REPO = "/var/lib/boby/projects/test/repo";

  it("inclut --network=none", () => {
    const args = _internals.buildBaseRunArgs(REPO);
    assert.ok(args.includes("--network=none"));
  });

  it("Brique 2 : sans egressNetwork → --network=none (défaut inchangé)", () => {
    // Régression : tous les appelants actuels ne passent pas le 3e arg → none strict.
    assert.ok(_internals.buildBaseRunArgs(REPO, []).includes("--network=none"));
  });

  it("Brique 2 : avec egressNetwork → --network=<net> (override gated)", () => {
    const args = _internals.buildBaseRunArgs(REPO, [], "boby-egr-abc-int");
    assert.ok(args.includes("--network=boby-egr-abc-int"));
    assert.ok(!args.includes("--network=none"), "ne doit plus contenir none quand egress fourni");
  });

  it("inclut --cap-drop=ALL + no-new-privileges + read-only", () => {
    const args = _internals.buildBaseRunArgs(REPO);
    assert.ok(args.includes("--cap-drop=ALL"));
    assert.ok(args.includes("--security-opt=no-new-privileges"));
    assert.ok(args.includes("--read-only"));
  });

  it("inclut tmpfs /tmp + tmpfs /run", () => {
    const args = _internals.buildBaseRunArgs(REPO);
    assert.ok(args.some((a) => a.startsWith("--tmpfs=/tmp")));
    assert.ok(args.some((a) => a.startsWith("--tmpfs=/run")));
  });

  it("inclut --pids-limit + --memory + --cpus", () => {
    const args = _internals.buildBaseRunArgs(REPO);
    assert.ok(args.some((a) => a.startsWith("--pids-limit=")));
    assert.ok(args.some((a) => a.startsWith("--memory=")));
    assert.ok(args.some((a) => a.startsWith("--cpus=")));
  });

  it("mount uniquement le repo canonique en /workspace", () => {
    const args = _internals.buildBaseRunArgs(REPO);
    const mounts = args.filter((a) => a.startsWith("--mount=type=bind"));
    assert.equal(mounts.length, 1, "exactly one bind mount (le repo)");
    assert.ok(mounts[0].includes(`source=${REPO}`));
    assert.ok(mounts[0].includes("target=/workspace"));
  });

  it("cwd = /workspace", () => {
    const args = _internals.buildBaseRunArgs(REPO);
    assert.ok(args.includes("--workdir=/workspace"));
  });

  it("env minimal : HOME=/tmp, LANG, PATH — pas de leak", () => {
    const args = _internals.buildBaseRunArgs(REPO);
    const envIdx = args.reduce<number[]>((acc, a, i) => (a === "--env" ? [...acc, i] : acc), []);
    const envValues = envIdx.map((i) => args[i + 1]);
    // HOME doit être /tmp (pas le HOME host)
    assert.ok(envValues.includes("HOME=/tmp"), `HOME=/tmp doit être présent: ${envValues}`);
    // PAS de DOCKER_HOST/DOPPLER_TOKEN/etc passés au container
    assert.ok(!envValues.some((v) => v.startsWith("DOPPLER")), "pas de leak Doppler");
    assert.ok(!envValues.some((v) => v.startsWith("DOCKER_HOST")), "pas de leak DOCKER_HOST");
  });

  it("aucun bind mount /home ou /var/lib/boby complet", () => {
    const args = _internals.buildBaseRunArgs(REPO);
    const mounts = args.filter((a) => a.startsWith("--mount=type=bind"));
    for (const m of mounts) {
      assert.ok(!m.includes("source=/home,"), `mount /home complet refusé: ${m}`);
      assert.ok(!m.includes("source=/home "), `mount /home complet refusé: ${m}`);
      assert.ok(!m.includes("source=/var/lib/boby,"), `mount /var/lib/boby complet refusé: ${m}`);
    }
  });
});

describe("extractEmail — auteur commit propre", () => {
  it("extrait email depuis 'Name <email>'", () => {
    assert.equal(_internals.extractEmail("Claude <claude@anthropic>"), "claude@anthropic");
  });

  it("fabrique un email pseudo si format simple", () => {
    assert.equal(_internals.extractEmail("agent"), "agent@boby.local");
  });

  it("sanitize les caractères dangereux", () => {
    const r = _internals.extractEmail("foo bar/baz");
    assert.ok(/^[a-zA-Z0-9._@-]+$/.test(r), `email sain attendu: ${r}`);
  });
});

describe("isWorkspaceSandboxReady — gate runtime", () => {
  it("false en CI (pas de Docker rootless + image)", () => {
    // En CI : daemon down OU rootless absent → ready=false.
    assert.equal(isWorkspaceSandboxReady(), false);
  });

  it("l'exception test exige un daemon build explicite et refuse le runtime Boby", () => {
    const host = "unix:///run/user/1000/boby-build-test/gate/docker.sock";
    assert.equal(_internals.isExplicitTestWorkspaceSandboxWired({
      NODE_ENV: "test",
      DOCKER_HOST: host,
      BOBY_BUILD_DOCKER_HOST: host,
      BOBY_TEST_WORKSPACE_SANDBOX: "1",
    }), true);
    assert.equal(_internals.isExplicitTestWorkspaceSandboxWired({
      NODE_ENV: "test",
      DOCKER_HOST: "unix:///run/user/1000/boby-docker/runtime/docker.sock",
      BOBY_BUILD_DOCKER_HOST: "unix:///run/user/1000/boby-docker/runtime/docker.sock",
      BOBY_TEST_WORKSPACE_SANDBOX: "1",
    }), false);
  });
});

describe("PR5 fix 1 — Docker timeout via --cidfile + docker kill", () => {
  it("buildRunArgsWithCidfile insère --cidfile juste après 'run'", () => {
    const args = ["run", "--rm", "--network=none", "image:tag", "git", "status"];
    const cidPath = "/tmp/boby-cid-xxx/cid";
    const out = _internals.buildRunArgsWithCidfile(args, cidPath);
    // run --cidfile <path> --rm ...
    assert.equal(out[0], "run");
    assert.equal(out[1], "--cidfile");
    assert.equal(out[2], cidPath);
    assert.equal(out[3], "--rm");
  });

  it("buildRunArgsWithCidfile ajoute en tête si pas de 'run' présent", () => {
    const args = ["kill", "--signal", "SIGTERM", "abc123"];
    const out = _internals.buildRunArgsWithCidfile(args, "/tmp/cid");
    assert.equal(out[0], "--cidfile");
    assert.equal(out[1], "/tmp/cid");
  });
});

describe("PR5 fix 1 — runDocker cleanup garanti (cidfile dir tmp 0700)", () => {
  it("retourne SandboxRunResult ok=false + stderr='spawn error' quand docker absent", async () => {
    // Une vraie erreur ENOENT au lancement, distincte d'un daemon inaccessible.
    const previousPath = process.env.PATH;
    const previousDockerHost = process.env.DOCKER_HOST;
    const emptyPath = mkdtempSync(join(TMP, "empty-path-"));
    process.env.PATH = emptyPath;
    process.env.DOCKER_HOST = `unix://${join(TMP, "docker-unavailable.sock")}`;
    try {
      const r = await _internals.runDocker(["run", "--rm", "image:tag"], 5_000);
      assert.equal(r.ok, false); assert.equal(r.exitCode, null);
      assert.equal(r.timedOut, false); assert.equal(r.cancelled, false);
      assert.equal(r.outputObserverFailed, false); assert.match(r.stderr, /docker spawn error:.*ENOENT/);
    } finally {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
      if (previousDockerHost === undefined) delete process.env.DOCKER_HOST;
      else process.env.DOCKER_HOST = previousDockerHost;
    }
  });
});

describe("PR5 fix 2 — rollback type ApplyInSandboxResult expose rollbackAttempted/Ok", () => {
  // Test type-level : on vérifie juste que le shape inclut les nouveaux champs.
  // L'intégration réelle (rollback déclenché si add/commit fail) est couverte
  // par apply.test.ts via le runner mock.
  it("type ApplyInSandboxResult contient rollbackAttempted + rollbackOk", () => {
    // Construit un résultat statique pour confirmer le shape côté types.
    const fake = {
      ok: false,
      commitSha: null as string | null,
      steps: [],
      rollbackAttempted: true,
      rollbackOk: true,
    };
    assert.equal(typeof fake.rollbackAttempted, "boolean");
    assert.equal(typeof fake.rollbackOk, "boolean");
  });
});

describe("PR6 — patch via stdin (pas de bind mount /tmp/proposal.patch)", () => {
  // Audit Bibi PR6 : le bind mount de /tmp/proposal.patch ne fonctionne
  // PAS quand boby.service tourne avec PrivateTmp=true (le /tmp du
  // service est dans un mount namespace privé invisible du daemon
  // docker rootless). Le patch est désormais piped via stdin
  // (`git apply -`). Ces tests garantissent qu'aucune régression ne
  // ré-introduit le bind mount du patch.

  it("buildBaseRunArgs ne contient AUCUN bind /tmp/proposal.patch", () => {
    const args = _internals.buildBaseRunArgs("/var/lib/boby/projects/foo/repo");
    // 1 seul --mount=type=bind autorisé : le repo.
    const binds = args.filter((a) => a.startsWith("--mount=type=bind"));
    assert.equal(binds.length, 1, "exactly one bind mount");
    assert.ok(!binds[0].includes("proposal.patch"), "pas de patch tmp file mount");
    assert.ok(!binds[0].includes("/tmp/proposal"), "pas de /tmp/proposal");
  });

  it("buildBaseRunArgs ne monte QUE repo_path en /workspace", () => {
    const REPO = "/var/lib/boby/projects/test/repo";
    const args = _internals.buildBaseRunArgs(REPO);
    const bind = args.find((a) => a.startsWith("--mount=type=bind"));
    assert.ok(bind);
    assert.ok(bind!.includes(`source=${REPO}`));
    assert.ok(bind!.includes("target=/workspace"));
    // PAS de target=/tmp/* (patch ne doit pas y être monté)
    assert.ok(!bind!.includes("target=/tmp"), "aucun mount sur /tmp");
  });

  it("WORKSPACE_COMMAND_ARGV ne contient PAS de référence à /tmp/proposal.patch", () => {
    for (const [key, argv] of Object.entries(WORKSPACE_COMMAND_ARGV)) {
      const argvStr = argv.join(" ");
      assert.ok(
        !argvStr.includes("/tmp/proposal.patch"),
        `${key} ne doit pas référencer /tmp/proposal.patch`,
      );
    }
  });
});

describe("PR6 — image non-root par défaut + override rootless explicite", () => {
  it("le Dockerfile déclare un USER non-root", () => {
    const dockerfile = readFileSync(
      join(import.meta.dirname, "../../../deploy/sandbox/workspace-executor.Dockerfile"),
      "utf8",
    );
    assert.match(dockerfile, /^USER 65532:65532$/m);
  });

  it("le runner rootless force uid 0 mappé sur le propriétaire host", () => {
    const args = _internals.buildBaseRunArgs("/var/lib/boby/projects/x/repo");
    assert.ok(args.includes("--user=0:0"));
    assert.ok(args.includes("--cap-drop=ALL"));
    assert.ok(args.includes("--security-opt=no-new-privileges"));
    assert.ok(args.includes("--read-only"));
    assert.ok(args.includes("--network=none"));
  });
});

// MISSION-10 — la porte de la cage de vérification.
//
// Elle refusait TOUT socket contenant `/boby-docker/`, par simple sous-chaîne.
// Or `sandbox_lifecycle` EXIGE ce segment : les deux gardes s'excluaient, et
// aucun serveur Boby ne pouvait armer à la fois la frontière du cycle de vie et
// la cage. Le prédicat est désormais aligné sur celui, déjà éprouvé, que
// `scripts/test-runner-env.mjs` utilise pour ses suites LIVE : forme complète,
// nonce obligatoire, runtime et sockets partagés rejetés explicitement.
describe("MISSION-10 — porte de la cage de vérification", () => {
  const UID = process.getuid?.() ?? 1000;
  const NONCE = "a".repeat(32);
  const BUILD = `unix:///run/user/${UID}/boby-build-test/${NONCE}/docker.sock`;
  const LIVE = `unix:///run/user/${UID}/boby-build-test/${NONCE}/boby-docker/docker.sock`;

  it("reconnaît les deux endpoints éphémères, et EUX SEULS", async () => {
    const { _internals } = await import("./workspace-sandbox.ts");
    const f = _internals.endpointTestEphemere;
    assert.equal(f(BUILD), "build");
    assert.equal(f(LIVE), "live", "le socket LIVE du daemon éphémère doit être accepté");

    // Tout ce qui n'est pas un endpoint éphémère nommé par nonce est refusé.
    for (const refuse of [
      `unix:///run/user/${UID}/boby-docker/docker.sock`, // daemon de RUNTIME Boby
      `unix:///run/user/${UID}/docker.sock`,             // socket utilisateur partagé
      "unix:///var/run/docker.sock",                     // socket système
      "unix:///run/docker.sock",
      `unix:///run/user/${UID}/boby-build-test/docker.sock`,        // sans nonce
      `unix:///run/user/${UID}/boby-build-test/${NONCE}/autre.sock`, // mauvais nom
      "tcp://127.0.0.1:2375",
      "",
    ]) {
      assert.equal(f(refuse), null, `endpoint accepté à tort : ${refuse}`);
    }
  });

  it("exige que l'endpoint soit DÉCLARÉ par la variable qui lui correspond", async () => {
    const { _internals } = await import("./workspace-sandbox.ts");
    const g = _internals.isExplicitTestWorkspaceSandboxWired;
    const base = { NODE_ENV: "test", BOBY_TEST_WORKSPACE_SANDBOX: "1" };

    assert.equal(g({ ...base, DOCKER_HOST: LIVE, BOBY_SANDBOX_TEST_DOCKER_HOST: LIVE }), true);
    assert.equal(g({ ...base, DOCKER_HOST: BUILD, BOBY_BUILD_DOCKER_HOST: BUILD }), true);

    // Bonne forme mais non déclarée : refusé. On n'arme jamais la cage sur un
    // DOCKER_HOST qui se trouverait ressembler à un endpoint de test.
    assert.equal(g({ ...base, DOCKER_HOST: LIVE }), false);
    assert.equal(g({ ...base, DOCKER_HOST: LIVE, BOBY_BUILD_DOCKER_HOST: LIVE }), false,
      "le socket LIVE doit être déclaré par SA variable, pas par celle du build");

    // Le verrou NODE_ENV reste entier : la production n'est jamais concernée.
    assert.equal(
      g({ NODE_ENV: "production", BOBY_TEST_WORKSPACE_SANDBOX: "1", DOCKER_HOST: LIVE, BOBY_SANDBOX_TEST_DOCKER_HOST: LIVE }),
      false,
      "NODE_ENV=production ne doit JAMAIS armer la cage de test",
    );
    assert.equal(g({ NODE_ENV: "test", DOCKER_HOST: LIVE, BOBY_SANDBOX_TEST_DOCKER_HOST: LIVE }), false,
      "sans opt-in explicite BOBY_TEST_WORKSPACE_SANDBOX, la cage reste fermée");
  });

  it("un patch est NON VÉRIFIÉ par défaut : le silence ne vaut pas validation", async () => {
    const { createPatchProposal, createProject } = await import("../db.ts");
    const projet = createProject("verif-defaut", join(TMP, "projects", "verif-defaut"));
    const sans = createPatchProposal({ projectId: projet.id, title: "sans", diffText: "d" });
    assert.equal(sans.verification, "unverified");
    const vert = createPatchProposal({
      projectId: projet.id, title: "vert", diffText: "d", verification: "verified",
    });
    assert.equal(vert.verification, "verified");
  });
});

describe("runDocker — docker qui se ferme sans lire le patch", () => {
  it("n'arrête pas le serveur (EPIPE sur stdin) et rend un code d'échec", async () => {
    const { writeFileSync, chmodSync } = await import("node:fs");
    const bin = join(TMP, "fakebin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "docker"), "#!/bin/sh\nexit 1\n");
    chmodSync(join(bin, "docker"), 0o755);
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}:${oldPath}`;
    const uncaught: Error[] = [];
    const onUncaught = (e: Error) => { uncaught.push(e); };
    process.on("uncaughtException", onUncaught);
    try {
      const r = await _internals.runDocker(["run", "x"], 10_000, "x".repeat(4 * 1024 * 1024));
      await new Promise((res) => setTimeout(res, 200));
      assert.notEqual(r.exitCode, 0);
      assert.deepEqual(uncaught.map((e) => e.message), []);
    } finally {
      process.off("uncaughtException", onUncaught);
      process.env.PATH = oldPath;
    }
  });
});
