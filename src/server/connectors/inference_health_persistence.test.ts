// Anti-régression BOBY-AUDIT-0004 — la santé d'inférence survit au redémarrage.
//
// Défaut d'origine : `inferenceHealth` était une Map EN MÉMOIRE. Chaque
// redémarrage la vidait, `getOperationalConnectors()` renvoyait une liste vide,
// et la phase « plan council » était silencieusement sautée : l'utilisateur se
// voyait proposer d'approuver une exécution directe présentée comme planifiée.
// Constaté en production après le boot de 16:15 (audit externe §20).
//
// Le redémarrage est simulé par un VRAI second processus partageant la même
// base : vider une Map dans le même process ne prouverait rien.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..", "..", "..");
const REGISTRY = join(REPO, "src/server/connectors/registry.ts");

function processusIsole(
  script: string,
  dbPath: string,
  dataRoot: string,
  extra: Record<string, string> = {},
) {
  return spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: REPO,
    encoding: "utf8",
    env: {
      ...extra,
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: join(dataRoot, "home"),
      NODE_NO_WARNINGS: "1",
      BOBY_DB_PATH: dbPath,
      BOBY_DATA_ROOT: dataRoot,
      BOBY_AUDIT_JSONL_PATH: join(dataRoot, "audit.jsonl"),
      BOBY_KEYCHAIN_FILE: join(dataRoot, "keychain.json"),
    },
  });
}

test("une inférence validée reste opérationnelle après redémarrage", () => {
  const scratch = mkdtempSync(join(tmpdir(), "boby-health-persist-"));
  const db = join(scratch, "t.sqlite");

  // Processus 1 — « avant le redémarrage » : une sonde a réussi.
  const ecriture = processusIsole(
    [
      `const r = await import(${JSON.stringify(REGISTRY)});`,
      `const c = r.getConnector("claude");`,
      `r.markConnectorInferenceSuccess(c);`,
      `console.log(JSON.stringify({ operationnels: r.getOperationalConnectors().map((x) => x.id) }));`,
    ].join("\n"),
    db,
    scratch,
  );
  assert.equal(ecriture.status, 0, ecriture.stderr);
  const avant = JSON.parse(ecriture.stdout.trim().split("\n").at(-1) as string);
  assert.ok(avant.operationnels.includes("claude"), "le connecteur sondé doit être opérationnel");

  // Processus 2 — « après le redémarrage » : mémoire neuve, même base.
  const relecture = processusIsole(
    [
      `const r = await import(${JSON.stringify(REGISTRY)});`,
      `console.log(JSON.stringify({ operationnels: r.getOperationalConnectors().map((x) => x.id) }));`,
    ].join("\n"),
    db,
    scratch,
  );
  assert.equal(relecture.status, 0, relecture.stderr);
  const apres = JSON.parse(relecture.stdout.trim().split("\n").at(-1) as string);
  assert.ok(
    apres.operationnels.includes("claude"),
    `la santé validée est perdue au redémarrage : ${JSON.stringify(apres.operationnels)}`,
  );
});

test("une santé périmée n'est pas ressuscitée par la persistance", () => {
  const scratch = mkdtempSync(join(tmpdir(), "boby-health-stale-"));
  const db = join(scratch, "t.sqlite");

  // On écrit directement une santé DATÉE au-delà du TTL.
  const ecriture = processusIsole(
    [
      `const { setSetting } = await import(${JSON.stringify(join(REPO, "src/server/db.ts"))});`,
      `const vieux = new Date(Date.now() - 60 * 60 * 1000).toISOString();`,
      `setSetting("connector_inference_health", JSON.stringify({ claude: {`,
      `  ok: true, available: true, authenticated: true, inference_tested: true,`,
      `  failed: false, tested_at: vieux, detail: "ancienne validation" } }));`,
      `console.log("ok");`,
    ].join("\n"),
    db,
    scratch,
  );
  assert.equal(ecriture.status, 0, ecriture.stderr);

  const relecture = processusIsole(
    [
      `const r = await import(${JSON.stringify(REGISTRY)});`,
      `console.log(JSON.stringify({ operationnels: r.getOperationalConnectors().map((x) => x.id) }));`,
    ].join("\n"),
    db,
    scratch,
  );
  assert.equal(relecture.status, 0, relecture.stderr);
  const apres = JSON.parse(relecture.stdout.trim().split("\n").at(-1) as string);
  assert.equal(
    apres.operationnels.includes("claude"),
    false,
    "une validation de plus de 15 minutes doit rester périmée",
  );
});

test("un échec RETIRE le succès persisté : pas de résurrection au redémarrage", () => {
  // Revue indépendante, MEDIUM `stale-success-persistence` : ne pas persister
  // l'échec ne suffit pas. Si le succès précédent reste écrit, un redémarrage
  // dans les 15 minutes le recharge et déclare opérationnel un connecteur dont
  // la panne est connue.
  const scratch = mkdtempSync(join(tmpdir(), "boby-health-stale-success-"));
  const db = join(scratch, "t.sqlite");

  // Processus 1 : succès, PUIS panne constatée.
  const p1 = processusIsole(
    [
      `const r = await import(${JSON.stringify(REGISTRY)});`,
      `const c = r.getConnector("claude");`,
      `r.markConnectorInferenceSuccess(c);`,
      `r.markConnectorInferenceFailure(c, new Error("panne fournisseur"));`,
      `console.log("ok");`,
    ].join("\n"),
    db,
    scratch,
  );
  assert.equal(p1.status, 0, p1.stderr);

  // Processus 2 : « après redémarrage ». Le connecteur en panne ne doit PAS
  // ressusciter comme opérationnel.
  const p2 = processusIsole(
    [
      `const r = await import(${JSON.stringify(REGISTRY)});`,
      `console.log(JSON.stringify({ operationnels: r.getOperationalConnectors().map((x) => x.id) }));`,
    ].join("\n"),
    db,
    scratch,
  );
  assert.equal(p2.status, 0, p2.stderr);
  const apres = JSON.parse(p2.stdout.trim().split("\n").at(-1) as string);
  assert.equal(
    apres.operationnels.includes("claude"),
    false,
    `succès obsolète ressuscité après une panne connue : ${JSON.stringify(apres.operationnels)}`,
  );
});

test("aucun échec n'est persisté : un incident transitoire ne se fige pas", () => {
  const scratch = mkdtempSync(join(tmpdir(), "boby-health-fail-"));
  const db = join(scratch, "t.sqlite");
  const r = processusIsole(
    [
      `const r = await import(${JSON.stringify(REGISTRY)});`,
      `const { getSetting } = await import(${JSON.stringify(join(REPO, "src/server/db.ts"))});`,
      `const c = r.getConnector("claude");`,
      `r.markConnectorInferenceSuccess(c);`,
      `r.markConnectorInferenceFailure(c, new Error("panne fournisseur"));`,
      `console.log(JSON.stringify({ persiste: JSON.parse(getSetting("connector_inference_health") ?? "{}") }));`,
    ].join("\n"),
    db,
    scratch,
  );
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split("\n").at(-1) as string);
  const entree = out.persiste.claude;
  assert.ok(!entree || entree.ok === true, "un échec ne doit jamais être écrit comme état persistant");
});

test("un échec n'efface pas le succès persisté des AUTRES connecteurs", () => {
  // Revue indépendante, MEDIUM `persisted-health-partial-load`.
  // `loadPersistedInferenceHealth()` ne recharge que tant que la mémoire est
  // VIDE. Un connecteur sondé en échec juste après le boot rend donc la mémoire
  // non vide avec UNE seule entrée — et une réécriture complète depuis cette
  // mémoire partielle effaçait les succès persistés de tous les autres.
  // Conséquence en production : au redémarrage suivant, plus aucun participant
  // council, donc mission refusée en NO_COUNCIL_PARTICIPANTS (BOBY-AUDIT-0004).
  const scratch = mkdtempSync(join(tmpdir(), "boby-health-merge-"));
  const db = join(scratch, "t.sqlite");

  // Processus 1 : deux connecteurs sondés avec succès.
  const p1 = processusIsole(
    [
      `const r = await import(${JSON.stringify(REGISTRY)});`,
      `r.markConnectorInferenceSuccess(r.getConnector("claude"));`,
      `r.markConnectorInferenceSuccess(r.getConnector("codex"));`,
      `console.log(JSON.stringify({ ops: r.getOperationalConnectors().map((x) => x.id).sort() }));`,
    ].join("\n"),
    db,
    scratch,
  );
  assert.equal(p1.status, 0, p1.stderr);
  const avant = JSON.parse(p1.stdout.trim().split("\n").at(-1) as string);
  assert.deepEqual(avant.ops, ["claude", "codex"], "les deux doivent être opérationnels");

  // Processus 2 : mémoire NEUVE. Seul `claude` est sondé, et il échoue.
  // `codex` n'est jamais touché par ce processus : son succès persisté doit
  // survivre intact.
  const p2 = processusIsole(
    [
      `const r = await import(${JSON.stringify(REGISTRY)});`,
      `r.markConnectorInferenceFailure(r.getConnector("claude"), new Error("panne fournisseur"));`,
      `console.log("ok");`,
    ].join("\n"),
    db,
    scratch,
  );
  assert.equal(p2.status, 0, p2.stderr);

  // Processus 3 : « après redémarrage ». `codex` doit revenir opérationnel,
  // `claude` non.
  const p3 = processusIsole(
    [
      `const r = await import(${JSON.stringify(REGISTRY)});`,
      `console.log(JSON.stringify({ ops: r.getOperationalConnectors().map((x) => x.id).sort() }));`,
    ].join("\n"),
    db,
    scratch,
  );
  assert.equal(p3.status, 0, p3.stderr);
  const apres = JSON.parse(p3.stdout.trim().split("\n").at(-1) as string);
  assert.equal(
    apres.ops.includes("codex"),
    true,
    `le succès d'un connecteur JAMAIS sondé par ce processus a été effacé : ${JSON.stringify(apres.ops)}`,
  );
  assert.equal(
    apres.ops.includes("claude"),
    false,
    "le connecteur en panne ne doit pas ressusciter",
  );
});

test("verrou d'écriture : aucun lire-modifier-écrire non atomique", () => {
  // Revue indépendante, MEDIUM `lost-update-read-modify-write`.
  // Déterministe : une SECONDE connexion à la même base garde le verrou
  // d'écriture ouvert. Sans `BEGIN IMMEDIATE`, la persistance lirait un état
  // périmé et l'écraserait. Avec, elle ne peut pas prendre le verrou et
  // s'abstient — la persistance est un confort, jamais une écriture douteuse.
  const scratch = mkdtempSync(join(tmpdir(), "boby-health-verrou-"));
  const db = join(scratch, "t.sqlite");

  // Un état persisté existant, écrit normalement.
  const p1 = processusIsole(
    [
      `const r = await import(${JSON.stringify(REGISTRY)});`,
      `r.markConnectorInferenceSuccess(r.getConnector("codex"));`,
      `console.log("ok");`,
    ].join("\n"),
    db,
    scratch,
  );
  assert.equal(p1.status, 0, p1.stderr);

  const p2 = processusIsole(
    [
      // Les modules d'abord : leur chargement applique des migrations qui
      // écrivent, elles n'ont rien à voir avec ce qu'on mesure.
      `const r = await import(${JSON.stringify(REGISTRY)});`,
      `const d = await import(${JSON.stringify(join(REPO, "src/server/db.ts"))});`,
      `const { DatabaseSync } = await import("node:sqlite");`,
      // SEULEMENT MAINTENANT : un AUTRE écrivain prend le verrou et le garde.
      `const autre = new DatabaseSync(${JSON.stringify(db)});`,
      `autre.exec("BEGIN IMMEDIATE");`,
      `r.markConnectorInferenceSuccess(r.getConnector("claude"));`,
      // L'état EN MÉMOIRE doit rester correct malgré l'abstention d'écriture.
      `const enMemoire = r.getOperationalConnectors().map((x) => x.id);`,
      `autre.exec("COMMIT");`,
      `console.log(JSON.stringify({ enMemoire, persiste: d.getSetting("connector_inference_health") }));`,
    ].join("\n"),
    db,
    scratch,
  );
  assert.equal(p2.status, 0, p2.stderr);
  const out = JSON.parse(p2.stdout.trim().split("\n").at(-1) as string);
  assert.ok(out.enMemoire.includes("claude"), "la mesure en mémoire ne doit pas être perdue");
  assert.equal(
    JSON.parse(out.persiste).claude,
    undefined,
    "une écriture non atomique a eu lieu alors que le verrou était pris",
  );
  assert.ok(
    JSON.parse(out.persiste).codex,
    "l'état persisté par l'écrivain précédent ne doit pas avoir été écrasé",
  );
});

test("le kill switch prévaut TOUJOURS sur une disponibilité persistée fraîche", () => {
  // Sépare cache de DISPONIBILITÉ et AUTORISATION : `isEnabled()` teste le kill
  // switch AVANT toute lecture de santé, donc une mesure fraîche rechargée ne
  // peut pas rendre routable un connecteur coupé.
  const scratch = mkdtempSync(join(tmpdir(), "boby-health-kill-"));
  const db = join(scratch, "t.sqlite");
  const p1 = processusIsole(
    [
      `const r = await import(${JSON.stringify(REGISTRY)});`,
      `r.markConnectorInferenceSuccess(r.getConnector("claude"));`,
      `console.log("ok");`,
    ].join("\n"), db, scratch,
  );
  assert.equal(p1.status, 0, p1.stderr);

  const p2 = processusIsole(
    [
      `const r = await import(${JSON.stringify(REGISTRY)});`,
      `r.setKilled("claude", true);`,
      `console.log(JSON.stringify({ ops: r.getOperationalConnectors().map((x) => x.id) }));`,
    ].join("\n"), db, scratch,
  );
  assert.equal(p2.status, 0, p2.stderr);
  const apres = JSON.parse(p2.stdout.trim().split("\n").at(-1) as string);
  assert.equal(
    apres.ops.includes("claude"),
    false,
    "un connecteur sous kill switch ne doit jamais être routable, même avec une santé fraîche persistée",
  );
});

test("un changement de configuration fournisseur invalide le cache de disponibilité", () => {
  // La disponibilité mesurée n'a de sens que sous la configuration qui l'a
  // produite. Retirer une clé, déplacer un CLI ou basculer tier 2 doit obliger
  // à re-sonder plutôt que recharger une mesure devenue caduque.
  const scratch = mkdtempSync(join(tmpdir(), "boby-health-config-"));
  const db = join(scratch, "t.sqlite");
  const script = (suite: string) => [
    `const r = await import(${JSON.stringify(REGISTRY)});`,
    suite,
  ].join("\n");

  const p1 = processusIsole(
    script(`r.markConnectorInferenceSuccess(r.getConnector("claude")); console.log("ok");`),
    db, scratch, { DEMO_API_KEY: "présente" },
  );
  assert.equal(p1.status, 0, p1.stderr);

  // Même configuration → la mesure est rechargée.
  const memeConfig = processusIsole(
    script(`console.log(JSON.stringify({ ops: r.getOperationalConnectors().map((x) => x.id) }));`),
    db, scratch, { DEMO_API_KEY: "présente" },
  );
  assert.equal(memeConfig.status, 0, memeConfig.stderr);
  assert.ok(
    JSON.parse(memeConfig.stdout.trim().split("\n").at(-1) as string).ops.includes("claude"),
    "à configuration inchangée, le bénéfice au démarrage doit être conservé",
  );

  // Configuration changée (clé retirée) → la mesure n'est plus rechargée.
  const configChangee = processusIsole(
    script(`console.log(JSON.stringify({ ops: r.getOperationalConnectors().map((x) => x.id) }));`),
    db, scratch,
  );
  assert.equal(configChangee.status, 0, configChangee.stderr);
  assert.equal(
    JSON.parse(configChangee.stdout.trim().split("\n").at(-1) as string).ops.includes("claude"),
    false,
    "une disponibilité mesurée sous une AUTRE configuration ne doit pas être rechargée",
  );
});

test("un connecteur sondé en échec ne bloque pas le rechargement des autres", () => {
  // Revue indépendante, HIGH `persisted-health-partial-load`. La lecture était
  // tout-ou-rien : une seule entrée en mémoire suffisait à empêcher le
  // rechargement de TOUS les succès persistés. Au redémarrage, si un connecteur
  // était sondé en échec avant la première consultation, le council restait vide
  // et les missions étaient refusées en NO_COUNCIL_PARTICIPANTS — le défaut 0004
  // par une autre porte.
  const scratch = mkdtempSync(join(tmpdir(), "boby-health-partiel-"));
  const db = join(scratch, "t.sqlite");

  const p1 = processusIsole(
    [
      `const r = await import(${JSON.stringify(REGISTRY)});`,
      `r.markConnectorInferenceSuccess(r.getConnector("codex"));`,
      `r.markConnectorInferenceSuccess(r.getConnector("kimi"));`,
      `console.log("ok");`,
    ].join("\n"), db, scratch,
  );
  assert.equal(p1.status, 0, p1.stderr);

  // Redémarrage : `claude` est sondé EN PREMIER, et il échoue. Son entrée met la
  // mémoire à 1 — c'est exactement le cas qui bloquait tout le reste.
  const p2 = processusIsole(
    [
      `const r = await import(${JSON.stringify(REGISTRY)});`,
      `r.markConnectorInferenceFailure(r.getConnector("claude"), new Error("panne"));`,
      `console.log(JSON.stringify({ ops: r.getOperationalConnectors().map((x) => x.id).sort() }));`,
    ].join("\n"), db, scratch,
  );
  assert.equal(p2.status, 0, p2.stderr);
  const ops = JSON.parse(p2.stdout.trim().split("\n").at(-1) as string).ops;
  assert.deepEqual(
    ops.filter((x: string) => x === "codex" || x === "kimi").sort(),
    ["codex", "kimi"],
    `les succès persistés des autres connecteurs n'ont pas été rechargés : ${JSON.stringify(ops)}`,
  );
  assert.equal(ops.includes("claude"), false, "le connecteur en panne ne doit pas être routable");
});

test("changer la VALEUR d'un chemin fournisseur invalide aussi le cache", () => {
  // Revue indépendante, MEDIUM `incomplete-connector-config-fingerprint` :
  // ne retenir que la présence laissait passer un déplacement de binaire ou un
  // changement d'URL de base — la disponibilité mesurée devenait caduque sans
  // que rien ne l'invalide.
  const scratch = mkdtempSync(join(tmpdir(), "boby-health-valeur-"));
  const db = join(scratch, "t.sqlite");
  const lecture = `const r = await import(${JSON.stringify(REGISTRY)});
console.log(JSON.stringify({ ops: r.getOperationalConnectors().map((x) => x.id) }));`;

  const p1 = processusIsole(
    `const r = await import(${JSON.stringify(REGISTRY)});
r.markConnectorInferenceSuccess(r.getConnector("claude")); console.log("ok");`,
    db, scratch, { DEMO_CLI: "/usr/bin/outil-a" },
  );
  assert.equal(p1.status, 0, p1.stderr);

  const memeValeur = processusIsole(lecture, db, scratch, { DEMO_CLI: "/usr/bin/outil-a" });
  assert.equal(memeValeur.status, 0, memeValeur.stderr);
  assert.ok(
    JSON.parse(memeValeur.stdout.trim().split("\n").at(-1) as string).ops.includes("claude"),
    "à valeur inchangée, le cache doit rester utilisable",
  );

  // Même NOM, valeur différente : le binaire n'est plus le même.
  const autreValeur = processusIsole(lecture, db, scratch, { DEMO_CLI: "/usr/bin/outil-b" });
  assert.equal(autreValeur.status, 0, autreValeur.stderr);
  assert.equal(
    JSON.parse(autreValeur.stdout.trim().split("\n").at(-1) as string).ops.includes("claude"),
    false,
    "un chemin fournisseur modifié doit invalider la disponibilité mesurée",
  );
});

test("une IA constatée déconnectée le reste après redémarrage, jusqu'à une réponse réussie", () => {
  const scratch = mkdtempSync(join(tmpdir(), "boby-health-needs-login-"));
  const db = join(scratch, "t.sqlite");
  const etat = [
    `const info = await r.connectorInfo(r.getConnector("kimi"), false);`,
    `console.log(JSON.stringify({ needsLogin: info.health?.needsLogin === true, ready: info.request_ready }));`,
  ];
  const lire = (lignes: string[]) => {
    const p = processusIsole([`const r = await import(${JSON.stringify(REGISTRY)});`, ...lignes, ...etat].join("\n"), db, scratch);
    assert.equal(p.status, 0, p.stderr);
    return JSON.parse(p.stdout.trim().split("\n").at(-1) as string) as { needsLogin: boolean; ready: boolean };
  };

  // Processus 1 : le fournisseur refuse faute de connexion.
  assert.deepEqual(lire([`r.markConnectorInferenceFailure(r.getConnector("kimi"), new Error("kimi CLI : not logged in."));`]), { needsLogin: true, ready: false });
  // Processus 2, mémoire neuve : avant, l'IA redevenait « disponible » et recevait la première demande.
  assert.deepEqual(lire([]), { needsLogin: true, ready: false }, "la déconnexion constatée est oubliée au redémarrage");
  // Processus 3 : une réponse réussie (reconnexion, puis « Tester » ou vraie demande) lève l'état.
  assert.equal(lire([`r.markConnectorInferenceSuccess(r.getConnector("kimi"));`]).needsLogin, false);
  // Processus 4 : et il ne revient pas.
  assert.equal(lire([]).needsLogin, false);
});
