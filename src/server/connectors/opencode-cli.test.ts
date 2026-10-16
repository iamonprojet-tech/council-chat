// Connecteur OpenCode : commande, profil sans effet de bord, lecture de la sortie JSON,
// erreur claire, et arrêt fiable d'une commande qui ne rend jamais la main (observé sur deux modèles gratuits).
import { strict as assert } from "node:assert";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildOpencodeArgs, buildOpencodeEnv, OpencodeCliConnector, parseOpencodeOutput } from "./opencode-cli.ts";
import { hasModel, resolveModel } from "./model_catalog.ts";
import { explainConnectorError } from "./user_messages.ts";
import { readsAttachmentSafely } from "../conversation_files.ts";

const line = (o: unknown): string => JSON.stringify(o);

test("OpenCode : la commande lance le modèle choisi en JSON, le message passe par stdin", () => {
  assert.deepEqual(buildOpencodeArgs("opencode/big-pickle"), ["run", "-m", "opencode/big-pickle", "--format", "json"]);
  assert.equal(resolveModel("opencode", "--dangerous", "opencode/big-pickle"), "opencode/big-pickle");
  assert.ok(hasModel("opencode", "opencode/glm-5.3-flash-free"));
  assert.ok(!hasModel("opencode", "opencode/nemotron-3-ultra-free"));
});

test("OpenCode : profil sans écriture, commande, web ni sortie du dossier de travail", () => {
  const cfg = JSON.parse(buildOpencodeEnv().OPENCODE_CONFIG_CONTENT as string);
  for (const k of ["edit", "bash", "webfetch", "websearch", "external_directory", "task"]) assert.equal(cfg.permission[k], "deny", k);
  assert.equal(cfg.permission["*"], undefined, "« * » est refusé par le palier gratuit (403)");
  assert.equal(cfg.autoupdate, false);
});

test("OpenCode reste hors des tours avec pièce jointe (il garde ses outils de lecture)", () => {
  assert.equal(readsAttachmentSafely(new OpencodeCliConnector()), false);
});

test("sortie JSON : texte assemblé, balise de raisonnement retirée, erreur reprise", () => {
  const out = [line({ type: "step_start" }), "journal parasite", line({ type: "text", part: { type: "text", text: "</think>ok" } }), line({ type: "step_finish" })].join("\n");
  assert.deepEqual(parseOpencodeOutput(out), { answer: "ok", error: null });
  const err = line({ type: "error", error: { name: "APIError", data: { message: "free tier only inside OpenCode", statusCode: 403 } } });
  assert.deepEqual(parseOpencodeOutput(err), { answer: "", error: "free tier only inside OpenCode" });
});

function fakeCli(script: string): { dir: string; bin: string } {
  const dir = mkdtempSync(join(tmpdir(), "boby-opencode-test-"));
  const bin = join(dir, "opencode");
  writeFileSync(bin, `#!/bin/sh\n${script}\n`);
  chmodSync(bin, 0o700);
  return { dir, bin };
}

async function ask(bin: string, extraEnv: Record<string, string> = {}): Promise<string> {
  const saved = { ...process.env };
  Object.assign(process.env, extraEnv);
  try {
    // Le chemin du CLI est lu à l'import : module neuf à chaque appel.
    process.env.OPENCODE_CLI = bin;
    const { OpencodeCliConnector: C } = await import(`./opencode-cli.ts?${Math.random()}`);
    const c = new C();
    const h = await c.sendMessage({ prompt: "Bonjour", history: [] });
    let text = "";
    for await (const chunk of c.fetchReply(h)) text += chunk.delta;
    return text;
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}

test("OpenCode : une réponse arrive, une erreur du fournisseur est dite en clair", async () => {
  const ok = fakeCli(`cat >/dev/null; echo '{"type":"text","part":{"type":"text","text":"Salut"}}'`);
  const ko = fakeCli(`cat >/dev/null; echo '{"type":"error","error":{"data":{"message":"quota atteint"}}}'`);
  try {
    assert.equal(await ask(ok.bin), "Salut");
    await assert.rejects(ask(ko.bin), /opencode : quota atteint/);
  } finally {
    rmSync(ok.dir, { recursive: true, force: true });
    rmSync(ko.dir, { recursive: true, force: true });
  }
});

test("OpenCode : un texte suivi d'une sortie en erreur n'est pas une réponse", async () => {
  const bad = fakeCli(`cat >/dev/null; echo '{"type":"text","part":{"type":"text","text":"BOBY_HEALTH_OK"}}'; echo boom >&2; exit 1`);
  try { await assert.rejects(ask(bad.bin), /opencode a échoué \(code 1\)/); } finally { rmSync(bad.dir, { recursive: true, force: true }); }
});

test("OpenCode : une commande qui ne rend jamais la main est arrêtée au délai, processus compris", async () => {
  const hang = fakeCli(`echo $$ > "$(dirname "$0")/pid"; exec sleep 60`);
  try {
    const t0 = Date.now();
    await assert.rejects(ask(hang.bin, { OPENCODE_TIMEOUT_MS: "400" }), (e: Error) => /400|délai|timeout/i.test(e.message) || e.name === "CliTimeoutError");
    assert.ok(Date.now() - t0 < 5_000);
    const { readFileSync } = await import("node:fs");
    const pid = Number(readFileSync(join(hang.dir, "pid"), "utf8").trim());
    assert.throws(() => process.kill(pid, 0), /ESRCH/, "le processus a été tué");
  } finally {
    rmSync(hang.dir, { recursive: true, force: true });
  }
});

test("OpenCode : la consigne de connexion dit qu'aucun compte n'est requis", () => {
  const msg = explainConnectorError({ id: "opencode", displayName: "OpenCode", kind: "cli" }, new Error("401 unauthorized"));
  assert.match(msg, /aucun compte n'est requis/);
});
