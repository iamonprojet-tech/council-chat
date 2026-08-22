// Régression : `client_commands.session_id` stockait la valeur du cookie de
// session EN CLAIR. C'est le secret d'authentification lui-même, au repos dans
// une table ordinaire. Moins grave que `audit_events` — purgée par TTL, jamais
// rediffusée par une route — mais c'est le même secret et le même défaut, relevé
// au §R10 de l'addendum du 2026-08-21 et laissé ouvert depuis.
//
// Le champ ne sert qu'à une comparaison d'égalité : « la même clé rejouée
// vient-elle de la même session ? ». Une empreinte remplit ce rôle exactement.
// Ce fichier prouve les deux moitiés : la valeur brute n'atteint plus la table,
// ET le cloisonnement par session continue de fonctionner.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCRATCH = mkdtempSync(join(tmpdir(), "boby-cmd-sid-"));
const DB_PATH = join(SCRATCH, "test.sqlite");
process.env.BOBY_DB_PATH = DB_PATH;
process.env.BOBY_LOG_DIR = join(SCRATCH, "logs");

const { reserveClientCommand, completeClientCommand, auditSid } = await import("./db.ts");

/** Lit la colonne telle qu'elle est RÉELLEMENT écrite, hors de toute abstraction. */
function sessionIdStocke(cle: string): string {
  const brut = new DatabaseSync(DB_PATH, { readOnly: true });
  try {
    const r = brut
      .prepare("SELECT session_id FROM client_commands WHERE idempotency_key = ?")
      .get(cle) as { session_id: string } | undefined;
    return r?.session_id ?? "";
  } finally {
    brut.close();
  }
}

const COOKIE = "3f2b9a71-5c4e-4d18-9a2f-7e6c1b0d4a55";

test("le cookie de session n'atteint jamais la table", () => {
  const cle = "idem-sid-clair-0001";
  assert.equal(
    reserveClientCommand({
      idempotency_key: cle,
      body_hash: "h1",
      route: "POST /api/x",
      session_id: COOKIE,
    }).kind,
    "fresh",
  );
  const stocke = sessionIdStocke(cle);
  assert.notEqual(stocke, COOKIE, "le cookie est stocké en clair");
  assert.equal(stocke, auditSid(COOKIE), "l'empreinte attendue est celle d'auditSid");
  assert.match(stocke, /^[0-9a-f]{16}$/);
});

test("le cloisonnement par session tient : une autre session est un conflit", () => {
  const cle = "idem-sid-scope-0002";
  reserveClientCommand({
    idempotency_key: cle,
    body_hash: "h1",
    route: "POST /api/x",
    session_id: COOKIE,
  });
  completeClientCommand(cle, 200, '{"ok":true}');
  // Même clé, même corps, même route, AUTRE session → conflit. Sans cette
  // vérification, hacher aurait pu casser silencieusement le cloisonnement.
  assert.equal(
    reserveClientCommand({
      idempotency_key: cle,
      body_hash: "h1",
      route: "POST /api/x",
      session_id: "11111111-2222-4333-8444-555555555555",
    }).kind,
    "conflict",
  );
  // La MÊME session rejoue et retrouve sa réponse mise en cache.
  const rejeu = reserveClientCommand({
    idempotency_key: cle,
    body_hash: "h1",
    route: "POST /api/x",
    session_id: COOKIE,
  });
  assert.equal(rejeu.kind, "replay", `rejeu attendu, reçu ${rejeu.kind}`);
});

test("un corps ou une route différents restent des conflits", () => {
  const cle = "idem-sid-scope-0003";
  reserveClientCommand({
    idempotency_key: cle,
    body_hash: "h1",
    route: "POST /api/x",
    session_id: COOKIE,
  });
  completeClientCommand(cle, 200, "{}");
  assert.equal(
    reserveClientCommand({
      idempotency_key: cle,
      body_hash: "AUTRE",
      route: "POST /api/x",
      session_id: COOKIE,
    }).kind,
    "conflict",
  );
  assert.equal(
    reserveClientCommand({
      idempotency_key: cle,
      body_hash: "h1",
      route: "POST /api/autre",
      session_id: COOKIE,
    }).kind,
    "conflict",
  );
});

test("les lignes au format d'avant sont purgées à la migration", () => {
  // Sans purge, un rejeu d'une clé créée AVANT le correctif comparerait un sid
  // brut stocké à l'empreinte calculée : « conflit » (409) au lieu de la réponse
  // mise en cache, pendant les 24 h du TTL. Ces lignes n'accordent rien — elles
  // ne servent qu'à répondre à un rejeu — donc les retirer est sans effet de
  // bord, et retire au passage le secret au repos.
  const brut = new DatabaseSync(DB_PATH);
  try {
    brut
      .prepare(
        "INSERT INTO client_commands (idempotency_key, body_hash, status_code, response_json, created_at, expires_at, route, session_id, state) VALUES (?,?,?,?,?,?,?,?,'done')",
      )
      .run(
        "idem-format-avant",
        "h1",
        200,
        "{}",
        new Date().toISOString(),
        new Date(Date.now() + 86_400_000).toISOString(),
        "POST /api/x",
        COOKIE, // format d'avant : le cookie en clair
      );
    const avant = brut
      .prepare("SELECT COUNT(*) AS n FROM client_commands WHERE session_id = ?")
      .get(COOKIE) as { n: number };
    assert.equal(avant.n, 1, "prémisse : la ligne au format d'avant existe");
  } finally {
    brut.close();
  }
  // La migration s'exécute à l'import de db.ts. On la rejoue à l'identique pour
  // l'éprouver ici, dans un processus qui a déjà importé le module.
  const rejeu = new DatabaseSync(DB_PATH);
  try {
    rejeu.exec(
      "DELETE FROM client_commands WHERE session_id != '' AND session_id NOT GLOB '[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'",
    );
    const restant = rejeu
      .prepare("SELECT COUNT(*) AS n FROM client_commands WHERE session_id = ?")
      .get(COOKIE) as { n: number };
    assert.equal(restant.n, 0, "la ligne au format d'avant doit avoir été purgée");
    // Et les lignes au bon format survivent : la purge est ciblée, pas un TRUNCATE.
    const empreintes = rejeu
      .prepare("SELECT COUNT(*) AS n FROM client_commands WHERE session_id = ?")
      .get(auditSid(COOKIE)) as { n: number };
    assert.ok(empreintes.n > 0, "les lignes déjà au bon format doivent rester");
  } finally {
    rejeu.close();
  }
});

test("aucune ligne de la table ne contient un UUID en clair", () => {
  // Balayage global : si un autre chemin d'écriture réintroduisait la valeur
  // brute un jour, ce test le verrait sans qu'on ait à le prévoir.
  const brut = new DatabaseSync(DB_PATH, { readOnly: true });
  try {
    const lignes = brut.prepare("SELECT session_id FROM client_commands").all() as {
      session_id: string;
    }[];
    assert.ok(lignes.length > 0, "le test doit avoir écrit des lignes");
    for (const l of lignes) {
      assert.doesNotMatch(
        l.session_id,
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
        `UUID en clair dans client_commands.session_id : ${l.session_id}`,
      );
    }
  } finally {
    brut.close();
  }
});
