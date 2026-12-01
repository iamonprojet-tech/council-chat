import "./test_helpers/force_test_db.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import Fastify from "fastify";
import { DATA_LIMITS, addRecord, listRecords, registerConversationDataRoutes, removeRecord, toCsv, updateRecord } from "./conversation_data.ts";
import { PREVIEW_STORAGE } from "./conversation_files.ts";
import { createConversation, db } from "./db.ts";

const conv = () => createConversation("Données", "direct").id;
const refused = (code: string) => (e: unknown) => (e as { code?: string }).code === code;

test("enregistrements : ajout, lecture, modification, suppression, id donné par boby", () => {
  const c = conv();
  const a = addRecord(c, "factures", { client: "Durand", total: 120, id: "pirate" });
  assert.match(a.id, /^[0-9a-f]{12}$/);
  assert.equal(a.client, "Durand");
  addRecord(c, "factures", { client: "Martin", total: 80 });
  assert.deepEqual(listRecords(c, "factures").map((r) => r.client), ["Durand", "Martin"], "ordre d'ajout");
  assert.deepEqual(updateRecord(c, "factures", a.id, { total: 150 }), { client: "Durand", total: 150, id: a.id }, "fusion des champs");
  removeRecord(c, "factures", a.id);
  assert.deepEqual(listRecords(c, "factures").map((r) => r.client), ["Martin"]);
  assert.throws(() => updateRecord(c, "factures", a.id, {}), refused("DATA_NOT_FOUND"));
});

test("isolement : une discussion ne voit ni ne modifie les données d'une autre", () => {
  const [x, y] = [conv(), conv()];
  const r = addRecord(x, "notes", { t: "secret de x" });
  assert.deepEqual(listRecords(y, "notes"), []);
  assert.throws(() => updateRecord(y, "notes", r.id, { t: "piraté" }), refused("DATA_NOT_FOUND"));
  removeRecord(y, "notes", r.id);
  assert.equal(listRecords(x, "notes")[0].t, "secret de x");
});

test("entrées invalides refusées", () => {
  const c = conv();
  for (const bad of ["", "A", "a b", "../x", "x".repeat(41), 5, null, ["a"]]) assert.throws(() => listRecords(c, bad), refused("DATA_COLLECTION_INVALID"));
  for (const bad of [null, "texte", 3, [1], undefined]) assert.throws(() => addRecord(c, "l", bad), refused("DATA_RECORD_INVALID"));
  const cycle: Record<string, unknown> = {}; cycle.me = cycle;
  assert.throws(() => addRecord(c, "l", cycle), refused("DATA_RECORD_INVALID"));
  assert.throws(() => addRecord(c, "l", { n: 1n }), refused("DATA_RECORD_INVALID"));
  assert.throws(() => updateRecord(c, "l", "pas-un-id", {}), refused("DATA_ID_INVALID"));
  assert.throws(() => removeRecord(c, "l", "' OR 1=1 --"), refused("DATA_ID_INVALID"));
});

test("limites : taille d'un enregistrement, nombre de listes, nombre d'enregistrements, espace total", () => {
  const c = conv();
  assert.throws(() => addRecord(c, "l", { t: "x".repeat(DATA_LIMITS.recordBytes) }), refused("DATA_RECORD_TOO_LARGE"));
  const big = addRecord(c, "l", { t: "x".repeat(1000) });
  assert.throws(() => updateRecord(c, "l", big.id, { t: "x".repeat(DATA_LIMITS.recordBytes) }), refused("DATA_RECORD_TOO_LARGE"));
  for (let i = 0; i < DATA_LIMITS.collections - 1; i++) addRecord(c, `liste-${i}`, { i });
  assert.throws(() => addRecord(c, "une-de-trop", {}), refused("DATA_FULL"));
  addRecord(c, "l", { encore: true }); // une liste existante reste utilisable
  const d = conv();
  const ins = db.prepare("INSERT INTO conversation_data VALUES (?, 'pleine', ?, '{}', 'x')");
  db.exec("BEGIN"); for (let i = 0; i < DATA_LIMITS.records; i++) ins.run(d, `id${i}`); db.exec("COMMIT");
  assert.throws(() => addRecord(d, "pleine", {}), refused("DATA_FULL"));
  const e = conv();
  db.prepare("INSERT INTO conversation_data VALUES (?, 'gros', 'a', ?, 'x')").run(e, "x".repeat(DATA_LIMITS.totalBytes));
  assert.throws(() => addRecord(e, "autre", {}), refused("DATA_FULL"));
});

test("modifier : refuse ce qui n'est pas un objet et respecte l'espace total", () => {
  const c = conv();
  const r = addRecord(c, "l", { a: 1 });
  for (const bad of ["abc", [5, 6], 7, null, undefined]) assert.throws(() => updateRecord(c, "l", r.id, bad), refused("DATA_RECORD_INVALID"));
  assert.deepEqual(listRecords(c, "l")[0], { a: 1, id: r.id }, "enregistrement intact");
  // L'espace est presque plein : une modification qui grossit est refusée, une qui réduit passe.
  db.prepare("INSERT INTO conversation_data VALUES (?, 'gros', 'a', ?, 'x')").run(c, "x".repeat(DATA_LIMITS.totalBytes - 100));
  assert.throws(() => updateRecord(c, "l", r.id, { a: "y".repeat(500) }), refused("DATA_FULL"));
  assert.equal(updateRecord(c, "l", r.id, { a: 2 }).a, 2);
});

test("export CSV : séparateur français, pas de formule, guillemets", () => {
  const csv = toCsv([{ id: "a1", nom: "=HYPERLINK(\"x\")", note: "a;b\n\"c\"", total: -5 }, { id: "a2", nom: "+33", total: 2 }]);
  assert.ok(csv.startsWith("﻿id;nom;note;total\r\n"));
  assert.ok(csv.includes("a1;'=HYPERLINK(\"\"x\"\")") === false, "la formule est entre guillemets");
  assert.ok(csv.includes("\"'=HYPERLINK(\"\"x\"\")\""), "formule neutralisée");
  assert.ok(csv.includes("\"a;b\n\"\"c\"\"\";-5"), "nombre négatif gardé tel quel");
  assert.ok(csv.includes("a2;'+33;;2"));
});

test("routes : une seule entrée, pas de fuite d'identifiant, export et suppression en cascade", async () => {
  const app = Fastify(); registerConversationDataRoutes(app); await app.ready();
  const c = conv();
  const post = (body: object, id = c) => app.inject({ method: "POST", url: `/api/conversations/${id}/donnees`, payload: body });
  const add = await post({ op: "ajouter", collection: "factures", data: { client: "Durand" } });
  assert.equal(add.statusCode, 200);
  assert.ok(!add.body.includes(c), "l'identifiant de discussion n'est jamais renvoyé");
  assert.equal((await post({ op: "lister", collection: "factures" })).json().value.length, 1);
  assert.equal((await post({ op: "lister", collection: "../x" })).statusCode, 400);
  assert.equal((await post({ op: "detruire" })).statusCode, 400);
  assert.equal((await post({ op: "lister", collection: "a" }, "inconnue-0001")).statusCode, 404);
  assert.equal((await app.inject({ method: "GET", url: `/api/conversations/${c}/donnees` })).json().collections[0].count, 1);
  const csv = await app.inject({ method: "GET", url: `/api/conversations/${c}/donnees/factures/export` });
  assert.match(String(csv.headers["content-disposition"]), /factures\.csv/);
  assert.ok(csv.body.includes("Durand"));
  assert.equal((await app.inject({ method: "GET", url: `/api/conversations/${c}/donnees/factures/export?format=json` })).json()[0].client, "Durand");
  db.prepare("DELETE FROM conversations WHERE id = ?").run(c);
  assert.deepEqual(db.prepare("SELECT * FROM conversation_data WHERE conversation_id = ?").all(c), [], "supprimé avec la discussion");
});

test("pont côté page : boby.donnees envoie une demande au parent et reçoit la réponse", async () => {
  const sent: any[] = []; const listeners: ((e: any) => void)[] = [];
  const parent = { postMessage: (m: unknown) => sent.push(m) };
  const win: any = { name: "", parent, addEventListener: (_: string, f: (e: any) => void) => listeners.push(f) };
  win.window = win; win.localStorage = { getItem() { throw new Error("pas d'origine"); } }; win.sessionStorage = win.localStorage;
  vm.runInNewContext(PREVIEW_STORAGE.replace(/^<script>|<\/script>$/g, ""), { ...win, parent, window: win, Promise, setTimeout, Error, Map, Object, Array, JSON });
  const boby = win.boby; assert.ok(boby?.donnees, "boby.donnees défini");
  const p = boby.donnees.ajouter("factures", { client: "Durand" });
  assert.deepEqual(JSON.parse(JSON.stringify(sent[0])), { bobyData: 1, rid: 1, op: "ajouter", collection: "factures", id: null, data: { client: "Durand" } });
  listeners[0]({ source: {}, data: { bobyDataRep: 1, rid: 1, ok: true, value: { id: "pirate" } } }); // pas du parent : ignoré
  listeners[0]({ source: parent, data: { bobyDataRep: 1, rid: 1, ok: true, value: { id: "abc" } } });
  assert.equal(((await p) as { id: string }).id, "abc");
  const q = boby.donnees.lister("x"); listeners[0]({ source: parent, data: { bobyDataRep: 1, rid: 2, ok: false, error: "Liste pleine" } });
  await assert.rejects(q, /Liste pleine/);
});
