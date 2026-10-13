// Régression : `GET /api/audit` rendait `listAuditEvents(200)` TEL QUEL, donc
// 200 `payload_json` bruts. Mesuré sur la base de production le 2026-08-22 :
// 209 clés de payload distinctes, dont `sessionId` (identifiant de session de
// terminal), `ip`, `ua`, `username`, `chat_id`, `user_id`, `path`, `repo_root` ;
// et 692 événements dont la colonne `actor` porte un sid d'authentification en
// CLAIR, écrit avant le correctif de hachage et ineffaçable (table append-only).
// L'authentification seule ne fermait rien : la route était une fenêtre ouverte
// sur tout le journal.
//
// Ce fichier vérifie les trois verrous — interrupteur, pagination, projection —
// et surtout que la projection est une liste FERMÉE : un champ inconnu ne passe
// pas, et un champ sensible ne passe pas même s'il était autorisé.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRATCH = mkdtempSync(join(tmpdir(), "boby-audit-api-"));
process.env.BOBY_DB_PATH = join(SCRATCH, "test.sqlite");
process.env.BOBY_LOG_DIR = join(SCRATCH, "logs");

const { buildApp, SESSION_COOKIE, SESSION_TTL } = await import("./app.ts");
const { createAuthSession, insertAuditEvent, listAuditEventsPage } = await import("./db.ts");
const {
  projeterEvenementAudit,
  pseudonymiserActeur,
  CHAMPS_AUDIT_AUTORISES,
  MESURES_MALGRE_LE_NOM,
  ACTEURS_SERVICE,
  AUDIT_LIMITE_MAX,
} = await import("./audit_view.ts");
const { auditSid } = await import("./db.ts");

/** Monte l'app avec l'interrupteur dans l'état voulu, puis le restaure. */
async function avecRoute<T>(
  ouvert: boolean,
  corps: (app: Awaited<ReturnType<typeof buildApp>>["app"], cookie: string) => Promise<T>,
): Promise<T> {
  const avant = process.env.BOBY_AUDIT_API_ENABLED;
  if (ouvert) process.env.BOBY_AUDIT_API_ENABLED = "1";
  else delete process.env.BOBY_AUDIT_API_ENABLED;
  try {
    const { app } = await buildApp({ port: 0 });
    await app.ready();
    const cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
    try {
      return await corps(app, cookie);
    } finally {
      await app.close();
    }
  } finally {
    if (avant === undefined) delete process.env.BOBY_AUDIT_API_ENABLED;
    else process.env.BOBY_AUDIT_API_ENABLED = avant;
  }
}

// --- La projection, testée seule ------------------------------------------

test("projection : un champ sensible est écarté même s'il figure dans la liste autorisée", () => {
  // `session` n'est PAS dans la liste autorisée ; on prend un cas plus dur : on
  // vérifie que le motif l'emporte, en soumettant des clés dont la racine est
  // autorisée mais qui portent un nom sensible.
  const projete = projeterEvenementAudit({
    id: "e1",
    ts: "2026-08-22T00:00:00.000Z",
    kind: "terminal.open",
    actor: "system",
    payload: {
      sessionId: "914f12b6-8b6c-440c-af4e-09199a488f4d",
      session_token: "abc",
      cookie: "hermes_session=x",
      api_key: "sk-truc",
      ok: true,
    },
    prev_event_id: null,
  });
  assert.deepEqual(projete.payload, { ok: true });
  assert.equal(projete.champs_masques, 4);
  const rendu = JSON.stringify(projete);
  assert.doesNotMatch(rendu, /914f12b6/, "l'identifiant de session ne doit jamais sortir");
  assert.doesNotMatch(rendu, /sk-truc/);
});

test("projection : liste FERMÉE — un champ inconnu ne passe pas, et le compteur le dit", () => {
  const projete = projeterEvenementAudit({
    id: "e2",
    ts: "2026-08-22T00:00:00.000Z",
    kind: "memory_v2.index.run",
    actor: "memory_v2_indexer",
    payload: {
      // Champs réellement présents en production et volontairement écartés.
      path: "/home/ubuntu/council-chat/data/secret.txt",
      repo_root: "/home/ubuntu/council-chat",
      ip: "203.0.113.9",
      ua: "Mozilla/5.0",
      username: "bibi",
      chat_id: 860684596,
      user_id: "u-1",
      champ_invente_demain: "valeur",
      // …et ceux qui passent.
      scanned: 12,
      indexed: 3,
      ok: true,
      verdict: "clean",
    },
    prev_event_id: "e1",
  });
  assert.deepEqual(projete.payload, { scanned: 12, indexed: 3, ok: true, verdict: "clean" });
  assert.equal(projete.champs_masques, 8);
  const rendu = JSON.stringify(projete);
  for (const interdit of ["/home/ubuntu", "203.0.113.9", "Mozilla", "bibi", "860684596"]) {
    assert.doesNotMatch(rendu, new RegExp(interdit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
});

test("projection : objets et tableaux sont écartés — leur forme n'est pas inventoriable", () => {
  const projete = projeterEvenementAudit({
    id: "e3",
    ts: "2026-08-22T00:00:00.000Z",
    kind: "mcp.tool.call",
    actor: "mcp.gateway",
    payload: {
      by_source: { manual: 2, message: 5 },
      args_keys: ["path", "content"],
      ok: false,
      // Un scalaire nul reste rendu : c'est une information, pas une fuite.
      signal: null,
    },
    prev_event_id: null,
  });
  assert.deepEqual(projete.payload, { ok: false, signal: null });
  assert.equal(projete.champs_masques, 2);
});

test("projection : error et reason sont rédigés puis tronqués", () => {
  const projete = projeterEvenementAudit({
    id: "e4",
    ts: "2026-08-22T00:00:00.000Z",
    kind: "mcp.tool.call.error",
    actor: "mcp.gateway",
    payload: {
      error: `échec avec token=hunter2seCretValue et ${"x".repeat(400)}`,
      // Un `reason` non textuel existe aussi : il doit passer sans traitement.
      reason: 42,
    },
    prev_event_id: null,
  });
  const err = projete.payload.error as string;
  assert.equal(err.length, 200, "un message d'erreur doit être tronqué");
  assert.doesNotMatch(err, /hunter2seCretValue/, "le redactor doit avoir masqué la valeur");
  assert.equal(projete.payload.reason, 42);
  assert.equal(projete.champs_masques, 0);
});

test("projection : un payload absent ne fait pas tomber la route", () => {
  const projete = projeterEvenementAudit({
    id: "e5",
    ts: "2026-08-22T00:00:00.000Z",
    kind: "system.shutdown",
    actor: "system",
    payload: undefined as unknown as Record<string, unknown>,
    prev_event_id: null,
  });
  assert.deepEqual(projete.payload, {});
  assert.equal(projete.champs_masques, 0);
});

test("acteur : un sid brut historique devient l'empreinte qu'aurait produite auditSid", () => {
  const sid = "a36b6b9f-d25b-4a6e-93ea-21878387217e";
  assert.equal(pseudonymiserActeur(sid), auditSid(sid));
  assert.notEqual(pseudonymiserActeur(sid), sid);
  // Les acteurs de la liste FERMÉE de services passent inchangés : les masquer
  // rendrait le journal illisible sans rien protéger.
  for (const nom of ["system", "memory_v2_indexer", "mcp.gateway", "user", "engine"]) {
    assert.ok(ACTEURS_SERVICE.has(nom));
    assert.equal(pseudonymiserActeur(nom), nom);
  }
});

test("acteur : liste FERMÉE — un acteur inconnu est pseudonymisé, pas publié", () => {
  // Constat de la revue croisée du 2026-08-22 : écarter seulement ce qu'on a
  // prévu laisse passer ce qu'on n'a pas vu. Un acteur inconnu peut porter une
  // adresse, un nom de compte, un identifiant externe.
  for (const inconnu of ["bibi@example.org", "compte-externe-42", "service-de-demain"]) {
    const rendu = pseudonymiserActeur(inconnu);
    assert.equal(rendu, auditSid(inconnu), `acteur inconnu publié tel quel : ${inconnu}`);
    assert.doesNotMatch(rendu, /@|compte-externe|demain/);
  }
});

test("acteur : un identifiant externe est pseudonymisé, son préfixe reste lisible", () => {
  // `telegram:860684596` porte un identifiant de compte de messagerie, pas un
  // nom de service. Savoir que l'action vient de Telegram est l'intérêt du
  // journal ; savoir DE QUEL COMPTE ne l'est pas.
  const rendu = pseudonymiserActeur("telegram:860684596");
  assert.equal(rendu, `telegram:${auditSid("860684596")}`);
  assert.doesNotMatch(rendu, /860684596/);
  assert.match(rendu, /^telegram:/);
  assert.equal(pseudonymiserActeur("smoke:1"), `smoke:${auditSid("1")}`);
  // Un préfixe NON déclaré ne bénéficie pas de la lisibilité : tout est masqué.
  assert.equal(pseudonymiserActeur("inconnu:42"), auditSid("inconnu:42"));
});

test("projection : toute chaîne publiée passe le redactor, pas seulement error", () => {
  // Constat de la revue croisée : la liste fermée protège du champ inattendu,
  // pas de la valeur inattendue dans un champ attendu.
  const projete = projeterEvenementAudit({
    id: "e8",
    ts: "2026-08-22T00:00:00.000Z",
    kind: "llm.call",
    actor: "system",
    payload: {
      provider: "openrouter token=hunter2seCretValue",
      decision: "x".repeat(300),
      ok: true,
    },
    prev_event_id: null,
  });
  assert.doesNotMatch(String(projete.payload.provider), /hunter2seCretValue/);
  // Et les énumérations sont tronquées plus court que le texte libre.
  assert.equal(String(projete.payload.decision).length, 64);
});

test("la liste autorisée ne contient aucun nom sensible non justifié", () => {
  // Garde-fou permanent, volontairement PLUS LARGE que MOTIF_CHAMP_SENSIBLE
  // (il attrape aussi « key » nu) : si quelqu'un ajoute `session_id` à la liste,
  // ce test tombe avant que la route ne le rende. Les seules exceptions tolérées
  // sont les mesures numériques déclarées, et elles doivent être déclarées.
  for (const champ of CHAMPS_AUDIT_AUTORISES) {
    if (MESURES_MALGRE_LE_NOM.has(champ)) continue;
    assert.doesNotMatch(
      champ,
      /sid|session|cookie|token|secret|password|key/i,
      `champ sensible dans la liste autorisée : ${champ}`,
    );
  }
});

test("l'exception de mesure est conditionnée à la valeur, pas au nom", () => {
  const nombres = projeterEvenementAudit({
    id: "e6",
    ts: "2026-08-22T00:00:00.000Z",
    kind: "llm.call",
    actor: "system",
    payload: { tokens_in: 1200, tokens_out: 340, skipped_secret: 7 },
    prev_event_id: null,
  });
  assert.deepEqual(nombres.payload, { tokens_in: 1200, tokens_out: 340, skipped_secret: 7 });
  assert.equal(nombres.champs_masques, 0);
  // Même nom, valeur textuelle : masqué. C'est ce qui rend l'exception sûre —
  // un émetteur qui changerait la nature du champ ne rouvrirait rien.
  const texte = projeterEvenementAudit({
    id: "e7",
    ts: "2026-08-22T00:00:00.000Z",
    kind: "llm.call",
    actor: "system",
    payload: { tokens_in: "sk-ant-valeur-collee-par-erreur", ok: true },
    prev_event_id: null,
  });
  assert.deepEqual(texte.payload, { ok: true });
  assert.equal(texte.champs_masques, 1);
});

// --- La route --------------------------------------------------------------

test("route : fermée par défaut, avec un message qui dit quoi faire", async () => {
  await avecRoute(false, async (app, cookie) => {
    const res = await app.inject({ method: "GET", url: "/api/audit", headers: { cookie } });
    assert.equal(res.statusCode, 403);
    assert.match(JSON.parse(res.payload).error, /BOBY_AUDIT_API_ENABLED/);
  });
});

test("route : sans session, l'interrupteur ne suffit pas", async () => {
  await avecRoute(true, async (app) => {
    const res = await app.inject({ method: "GET", url: "/api/audit" });
    assert.equal(res.statusCode, 401);
  });
});

test("route : rend la projection, jamais le payload brut", async () => {
  await avecRoute(true, async (app, cookie) => {
    insertAuditEvent("terminal.open", "a36b6b9f-d25b-4a6e-93ea-21878387217e", {
      sessionId: "914f12b6-8b6c-440c-af4e-09199a488f4d",
      cwd: "/home/ubuntu",
      ok: true,
    });
    const res = await app.inject({ method: "GET", url: "/api/audit", headers: { cookie } });
    assert.equal(res.statusCode, 200);
    const corps = JSON.parse(res.payload) as {
      events: { actor: string; payload: Record<string, unknown>; champs_masques: number }[];
      next_before: string | null;
    };
    const evt = corps.events.find((e) => e.payload.ok === true);
    assert.ok(evt, "l'événement inséré doit être rendu");
    assert.deepEqual(evt.payload, { ok: true });
    assert.equal(evt.champs_masques, 2);
    assert.equal(evt.actor, auditSid("a36b6b9f-d25b-4a6e-93ea-21878387217e"));
    // La preuve qui compte : rien de sensible dans la RÉPONSE COMPLÈTE.
    assert.doesNotMatch(res.payload, /914f12b6/);
    assert.doesNotMatch(res.payload, /a36b6b9f/);
    assert.doesNotMatch(res.payload, /home\/ubuntu/);
    // Et aucun moyen de redemander le brut.
    const brut = await app.inject({
      method: "GET",
      url: "/api/audit?raw=1&payload=full",
      headers: { cookie },
    });
    assert.equal(brut.statusCode, 200);
    assert.doesNotMatch(brut.payload, /914f12b6/);
  });
});

test("route : pagination bornée, curseur qui avance vraiment", async () => {
  await avecRoute(true, async (app, cookie) => {
    for (let i = 0; i < 6; i += 1) insertAuditEvent("test.page", "system", { total: i });
    const p1 = await app.inject({ method: "GET", url: "/api/audit?limit=3", headers: { cookie } });
    assert.equal(p1.statusCode, 200);
    const c1 = JSON.parse(p1.payload) as { events: { id: string }[]; next_before: string | null };
    assert.equal(c1.events.length, 3);
    assert.ok(c1.next_before, "une page suivante doit être annoncée");
    const p2 = await app.inject({
      method: "GET",
      url: `/api/audit?limit=3&before=${c1.next_before}`,
      headers: { cookie },
    });
    const c2 = JSON.parse(p2.payload) as { events: { id: string }[]; next_before: string | null };
    assert.equal(c2.events.length, 3);
    const ids1 = new Set(c1.events.map((e) => e.id));
    assert.ok(
      c2.events.every((e) => !ids1.has(e.id)),
      "la seconde page ne doit pas répéter la première",
    );
  });
});

test("route : limites refusées franchement", async () => {
  await avecRoute(true, async (app, cookie) => {
    for (const url of [
      "/api/audit?limit=0",
      "/api/audit?limit=abc",
      "/api/audit?limit=1.5",
      `/api/audit?limit=${AUDIT_LIMITE_MAX + 1}`,
    ]) {
      const res = await app.inject({ method: "GET", url, headers: { cookie } });
      assert.equal(res.statusCode, 400, `limite acceptée à tort : ${url}`);
    }
    // Une limite valide passe : sans ce cas, le test ne prouverait qu'un refus global.
    const ok = await app.inject({
      method: "GET",
      url: `/api/audit?limit=${AUDIT_LIMITE_MAX}`,
      headers: { cookie },
    });
    assert.equal(ok.statusCode, 200);
  });
});

test("route : curseur invalide, dupliqué ou inconnu — refus, jamais un silence", async () => {
  await avecRoute(true, async (app, cookie) => {
    // Fastify remonte `?before=a&before=b` en TABLEAU : sans le contrôle de type
    // il partirait tel quel dans la requête SQL.
    const duplique = await app.inject({
      method: "GET",
      url: "/api/audit?before=a&before=b",
      headers: { cookie },
    });
    assert.equal(duplique.statusCode, 400);
    const trop_long = await app.inject({
      method: "GET",
      url: `/api/audit?before=${"x".repeat(65)}`,
      headers: { cookie },
    });
    assert.equal(trop_long.statusCode, 400);
    // Un curseur bien formé mais absent du journal : refus franc, et surtout pas
    // un retour silencieux au début qui ferait boucler un client paginant.
    const inconnu = await app.inject({
      method: "GET",
      url: "/api/audit?before=00000000-0000-4000-8000-000000000000",
      headers: { cookie },
    });
    assert.equal(inconnu.statusCode, 400);
    assert.match(JSON.parse(inconnu.payload).error, /curseur/);
  });
});

test("db : la dernière page n'annonce pas de suite", () => {
  const page = listAuditEventsPage(10_000);
  assert.equal(page.next_before, null, "sans page suivante, next_before doit être null");
  assert.ok(page.events.length > 0);
});
