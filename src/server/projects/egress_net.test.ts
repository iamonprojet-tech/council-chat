// Tests unitaires egress_net.ts (Brique 2) — logique PURE + setup/teardown avec runner
// injecté (PAS de docker réel : convention du repo, la preuve live = deploy/egress/*.sh 8/8).

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
  buildProxyConfig,
  EGRESS_PROXY_IMAGE,
  egressResourceNames,
  EgressSetupError,
  gcEgressByLabel,
  proxyEnvFor,
  setupEgressNet,
  targetToAllowlistRegex,
  validateEgressTarget,
  type CmdResult,
} from "./egress_net.ts";

describe("validateEgressTarget — accepte hostname/IPv4, rejette le reste (anti-injection)", () => {
  it("accepte un hostname FQDN + port défaut 443", () => {
    assert.deepEqual(validateEgressTarget({ host: "api.example.com" }), { host: "api.example.com", port: 443 });
  });
  it("accepte une IPv4 littérale + port custom", () => {
    assert.deepEqual(validateEgressTarget({ host: "203.0.113.7", port: 8080 }), { host: "203.0.113.7", port: 8080 });
  });
  it("rejette host vide / espace / méta-shell / IPv6 / port:host", () => {
    for (const bad of ["", "  ", "evil.com; rm -rf /", "a b", "$(whoami)", "2001:db8::1", "host:443", "x|y"]) {
      assert.throws(() => validateEgressTarget({ host: bad }), EgressSetupError, `devrait rejeter "${bad}"`);
    }
  });
  it("rejette les ports hors 1..65535 (entier)", () => {
    assert.throws(() => validateEgressTarget({ host: "a.com", port: 0 }), EgressSetupError);
    assert.throws(() => validateEgressTarget({ host: "a.com", port: 70000 }), EgressSetupError);
    assert.throws(() => validateEgressTarget({ host: "a.com", port: 1.5 }), EgressSetupError);
  });
  it("rejette les IPv4-like NON canoniques (hex, entier décimal, dotted hors-borne) — anti loopback/IMDS", () => {
    for (const bad of ["256.0.0.1", "127.1", "0177.0.0.1", "2130706433", "0x7f000001"]) {
      assert.throws(() => validateEgressTarget({ host: bad }), EgressSetupError, `devrait rejeter "${bad}"`);
    }
  });
});

describe("targetToAllowlistRegex — ancrage + échappement", () => {
  it("ancre ^…$ et échappe les points", () => {
    assert.equal(targetToAllowlistRegex("api.example.com"), "^api\\.example\\.com$");
    assert.equal(targetToAllowlistRegex("203.0.113.7"), "^203\\.0\\.113\\.7$");
  });
});

describe("buildProxyConfig — whitelist stricte + port via ConnectPort", () => {
  it("ConnectPort = port cible, FilterDefaultDeny Yes, allowlist ancrée", () => {
    const { conf, allowlist } = buildProxyConfig({ host: "api.example.com", port: 8080 });
    assert.match(conf, /^ConnectPort 8080$/m);
    assert.match(conf, /^FilterDefaultDeny Yes$/m);
    assert.match(conf, /^Filter "\/etc\/tinyproxy\/allowlist"$/m);
    assert.equal(allowlist, "^api\\.example\\.com$\n");
  });
});

describe("egressResourceNames / proxyEnvFor", () => {
  it("noms DNS-safe (préfixe sanitizé + suffixe hash) et label cohérent", () => {
    const n = egressResourceNames("Run/42 #X");
    assert.match(n.netInternal, /^boby-egr-run42x-[0-9a-f]{8}-int$/);
    assert.match(n.netExternal, /^boby-egr-run42x-[0-9a-f]{8}-ext$/);
    assert.match(n.proxy, /^boby-egr-run42x-[0-9a-f]{8}-proxy$/);
    assert.match(n.label, /^boby-egress-run=run42x-[0-9a-f]{8}$/);
  });
  it("déterministe : même runId → mêmes noms", () => {
    assert.equal(egressResourceNames("abc").label, egressResourceNames("abc").label);
  });
  it("anti-collision : 2 runId distincts mais sanitize-identiques → labels DIFFÉRENTS", () => {
    // "a/b" et "ab" se sanitizent en "ab" : sans le hash, même label → GC croisé destructeur.
    assert.notEqual(egressResourceNames("a/b").label, egressResourceNames("ab").label);
  });
  it("proxyEnvFor → https_proxy + http_proxy", () => {
    assert.deepEqual(proxyEnvFor("p"), ["https_proxy=http://p:8888", "http_proxy=http://p:8888"]);
  });
});

// ── setup/teardown avec runner injecté ──────────────────────────────────────

function ok(stdout = ""): CmdResult { return { status: 0, stdout, stderr: "" }; }
function ko(stderr = "boom"): CmdResult { return { status: 1, stdout: "", stderr }; }

/** Fabrique un runner scriptable : `resolve(args)` décide la réponse ; enregistre les appels. */
function mkRunner(resolve: (args: string[]) => CmdResult) {
  const calls: string[][] = [];
  const run = (_bin: string, args: string[]): CmdResult => { calls.push(args); return resolve(args); };
  return { run, calls };
}

const fakeWrite = () => ({ confPath: "/x/conf", allowPath: "/x/allow", cleanup() {} });
const noSleep = () => {};

function happyResolve(args: string[]): CmdResult {
  if (args[0] === "image" && args[1] === "inspect") return ok();
  if (args[0] === "inspect") return ok("true\n");       // readiness
  if (args[0] === "network" || args[0] === "run" || args[0] === "rm") return ok();
  if (args[0] === "ps") return ok("");
  return ok();
}

describe("setupEgressNet — séquence docker correcte + handle", () => {
  it("fail-closed sans runner lifecycle injecté", () => {
    assert.throws(
      () => setupEgressNet({ host: "api.example.com" }, "no-run", {}),
      /runner Docker lifecycle obligatoire/,
    );
  });

  it("happy path : retourne le réseau interne + l'env proxy, et émet les bons docker run", () => {
    const { run, calls } = mkRunner(happyResolve);
    const n = egressResourceNames("run1");
    const h = setupEgressNet({ host: "api.example.com", port: 443 }, "run1", { run, writeConfig: fakeWrite, sleep: noSleep });
    assert.equal(h.internalNetwork, n.netInternal);
    assert.equal(h.label, n.label, "handle expose le label pour taguer la cage (GC P3)");
    assert.deepEqual(h.proxyEnv, [`https_proxy=http://${n.proxy}:8888`, `http_proxy=http://${n.proxy}:8888`]);
    const flat = calls.map((a) => a.join(" "));
    assert.ok(flat.some((c) => c.includes(`network create ${n.netInternal} --internal --label ${n.label}`)), "réseau interne --internal labellisé");
    assert.ok(flat.some((c) => c.startsWith(`run -d --name ${n.proxy}`) && c.includes("--cap-drop=ALL") && c.includes(EGRESS_PROXY_IMAGE)), "sidecar durci avec image maison");
    assert.ok(flat.some((c) => c.includes(`network connect ${n.netInternal} ${n.proxy}`)), "proxy attaché au réseau interne");
  });

  it("fail-closed : si une étape docker échoue → throw + teardown (rm/network rm par label)", () => {
    const { run, calls } = mkRunner((a) => {
      if (a[0] === "network" && a[1] === "create") return ko("network create denied");
      if (a[0] === "image") return ok();
      if (a[0] === "ps") return ok("");                 // gc: pas de conteneur
      if (a[0] === "network" && a[1] === "ls") return ok(""); // gc: pas de réseau
      return ok();
    });
    assert.throws(() => setupEgressNet({ host: "a.com" }, "run2", { run, writeConfig: fakeWrite, sleep: noSleep }), /network create/);
    const flat = calls.map((a) => a.join(" "));
    assert.ok(flat.some((c) => c.startsWith("ps -aq --filter label=boby-egress-run=run2")), "teardown a GC par label");
  });

  it("fail-closed : proxy qui ne démarre pas (config illisible) → throw avec les logs", () => {
    const { run } = mkRunner((a) => {
      if (a[0] === "inspect") return ok("false\n");      // jamais running
      if (a[0] === "logs") return { status: 0, stdout: "Could not open config file", stderr: "" };
      if (a[0] === "ps" || (a[0] === "network" && a[1] === "ls")) return ok("");
      return ok();
    });
    assert.throws(
      () => setupEgressNet({ host: "a.com" }, "run3", { run, writeConfig: fakeWrite, sleep: noSleep }),
      /proxy non démarré/,
    );
  });

  it("fail-closed : image proxy absente → throw clair", () => {
    const { run } = mkRunner((a) => (a[0] === "image" ? ko("No such image") : ok("")));
    assert.throws(() => setupEgressNet({ host: "a.com" }, "run4", { run, writeConfig: fakeWrite, sleep: noSleep }), /absente/);
  });
});

describe("gcEgressByLabel — construit les bons rm/network rm", () => {
  it("rm -f des conteneurs + network rm des réseaux trouvés", () => {
    const { run, calls } = mkRunner((a) => {
      if (a[0] === "ps") return ok("c1\nc2\n");
      if (a[0] === "network" && a[1] === "ls") return ok("n1\n");
      return ok();
    });
    gcEgressByLabel("boby-egress-run=zz", run);
    const flat = calls.map((a) => a.join(" "));
    assert.ok(flat.includes("rm -f c1 c2"), "rm -f des 2 conteneurs");
    assert.ok(flat.includes("network rm n1"), "network rm du réseau");
  });
});
