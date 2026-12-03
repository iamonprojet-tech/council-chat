import { strict as assert } from "node:assert";
import { test } from "node:test";
import { autoLogin, rotateIfDue, type LoginDeps } from "./local-login.ts";

function deps(over: Partial<LoginDeps> & { statuses?: number[]; tokens?: (string | null)[] }): LoginDeps & { posted: string[] } {
  const posted: string[] = [];
  const statuses = [...(over.statuses ?? [200])];
  const tokens = [...(over.tokens ?? ["jeton"])];
  return {
    posted,
    readToken: over.readToken ?? (async () => (tokens.length > 1 ? tokens.shift()! : tokens[0] ?? null)),
    whoami: over.whoami ?? (async () => ({ authenticated: false, ageDays: null })),
    login: over.login ?? (async (t) => (posted.push(t), statuses.length > 1 ? statuses.shift()! : statuses[0]!)),
    sleep: async () => {},
  };
}

test("jeton lu puis session ouverte", async () => {
  const d = deps({});
  assert.deepEqual(await autoLogin(d), { ok: true, already: false });
  assert.deepEqual(d.posted, ["jeton"]);
});

test("session déjà ouverte : le jeton n'est même pas lu", async () => {
  let read = 0;
  const d = deps({ whoami: async () => ({ authenticated: true, ageDays: 1 }), readToken: async () => (read++, "x") });
  assert.deepEqual(await autoLogin(d), { ok: true, already: true });
  assert.equal(read, 0);
});

test("jeton pas encore créé : réessaie puis réussit", async () => {
  const d = deps({ tokens: [null, null, "jeton"] });
  assert.deepEqual(await autoLogin(d), { ok: true, already: false });
});

test("jeton toujours absent : échec avec motif", async () => {
  const r = await autoLogin(deps({ tokens: [null] }));
  assert.deepEqual(r, { ok: false, reason: "jeton absent", refused: false });
});

test("jeton refusé : une seule tentative (pas de verrouillage), motif clair, jeton absent du motif", async () => {
  const d = deps({ statuses: [401] });
  const r = await autoLogin(d);
  assert.deepEqual(r, { ok: false, reason: "jeton refusé ou expiré", refused: true });
  assert.equal(d.posted.length, 1);
  assert.ok(!JSON.stringify(r).includes("jeton\""));
});

test("serveur injoignable : réessaie", async () => {
  const d = deps({ statuses: [0, 0, 200] });
  assert.deepEqual(await autoLogin(d), { ok: true, already: false });
  assert.equal(d.posted.length, 3);
});

const who = (ageDays: number | null, authenticated = true) => async () => ({ authenticated, ageDays });

test("rotation : pas avant 20 jours, ni sans session, ni sans âge connu", async () => {
  for (const w of [who(5), who(25, false), who(null)]) {
    let rotated = 0;
    assert.deepEqual(await rotateIfDue({ whoami: w, rotate: async () => (rotated++, "n"), save: async () => true }), { kind: "non" });
    assert.equal(rotated, 0);
  }
});

test("rotation due : le nouveau jeton est gardé", async () => {
  const saved: string[] = [];
  const r = await rotateIfDue({ whoami: who(21), rotate: async () => "nouveau", save: async (t) => (saved.push(t), true) });
  assert.deepEqual(r, { kind: "fait" });
  assert.deepEqual(saved, ["nouveau"]);
});

test("rotation refusée ou jeton non enregistré : échec avec motif, sans le jeton", async () => {
  assert.deepEqual(await rotateIfDue({ whoami: who(29), rotate: async () => null, save: async () => true }), { kind: "echec", reason: "rotation refusée par le serveur" });
  const r = await rotateIfDue({ whoami: who(29), rotate: async () => "secret", save: async () => false });
  assert.equal(r.kind, "echec");
  assert.ok(!JSON.stringify(r).includes("secret"));
});

import { logoutOrigin, singleFlight, submitToken } from "./local-login.ts";

test("saisie du jeton : l'origine est figée avant l'attente, un changement de cible abandonne sans rien enregistrer", async () => {
  let current: string | null = "https://myboby.org";
  const saved: string[] = [];
  const posted: string[] = [];
  const deps = {
    origin: () => current,
    login: async (o: string, t: string) => (posted.push(`${o}|${t}`), current = "http://127.0.0.1:8787", 200),
    save: (o: string, t: string) => (saved.push(`${o}|${t}`), true),
  };
  const r = await submitToken(deps, "jeton-assez-long");
  assert.notEqual(r.kind, "ok");
  assert.deepEqual(posted, ["https://myboby.org|jeton-assez-long"]);
  assert.deepEqual(saved, []);
});

test("saisie du jeton : cible stable, enregistré pour l'origine d'envoi", async () => {
  const saved: string[] = [];
  const r = await submitToken({ origin: () => "https://myboby.org", login: async () => 200, save: (o, t) => (saved.push(`${o}|${t}`), true) }, "jeton-assez-long");
  assert.deepEqual(r, { kind: "ok", stored: true });
  assert.deepEqual(saved, ["https://myboby.org|jeton-assez-long"]);
});

test("déconnexion volontaire : seule une déconnexion réussie (POST 200) est reconnue", () => {
  assert.equal(logoutOrigin("POST", "https://myboby.org/api/auth/logout", 200), "https://myboby.org");
  assert.equal(logoutOrigin("POST", "https://myboby.org/api/auth/logout", 500), null);
  assert.equal(logoutOrigin("GET", "https://myboby.org/api/auth/logout", 200), null);
  assert.equal(logoutOrigin("POST", "https://myboby.org/api/auth/login", 200), null);
  assert.equal(logoutOrigin("POST", "pas une url", 200), null);
});

test("une seule rotation en cours par origine", async () => {
  const flight = singleFlight<string>();
  let runs = 0;
  let release = (): void => {};
  const gate = new Promise<void>((r) => (release = r));
  const work = async (): Promise<void> => {
    runs++;
    await gate;
  };
  const a = flight("o1", work);
  const b = flight("o1", work);
  const c = flight("o2", work);
  release();
  await Promise.all([a, b, c]);
  assert.equal(runs, 2);
  await flight("o1", work);
  assert.equal(runs, 3, "libérée après la fin");
});

import { isTransient, reasonOf } from "./local-login.ts";
test("reprises : injoignable et 5xx réessayés, refus et verrouillage non", () => {
  for (const st of [0, 500, 502, 503]) assert.equal(isTransient(reasonOf(st)), true, String(st));
  for (const st of [401, 429, 403]) assert.equal(isTransient(reasonOf(st)), false, String(st));
});

import { auPlus, DELAI_SESSION } from "./local-login.ts";

test("ouverture de session sans réponse (fenêtre du Trousseau en attente) : la fenêtre ne reste pas sur « Démarrage »", async () => {
  // Rapide : la vraie réponse passe.
  assert.equal(await auPlus(Promise.resolve(null), 1000, DELAI_SESSION), null);
  // Jamais de réponse : au bout du délai, la suite s'enchaîne quand même.
  const t0 = Date.now();
  const r = await auPlus(new Promise<string | null>(() => {}), 50, DELAI_SESSION);
  assert.equal(r, DELAI_SESSION);
  assert.ok(Date.now() - t0 < 1000);
  // Passager : la reconnexion de chaque minute réessaie au lieu de s'arrêter.
  assert.equal(isTransient(DELAI_SESSION), true);
});

test("une ouverture de session lente n'est pas doublée : l'appel suivant rejoint celle en cours et reçoit son résultat", async () => {
  const flight = singleFlight<string, string | null>();
  let lancees = 0;
  let finir: (v: string | null) => void = () => {};
  const lente = (): Promise<string | null> => { lancees++; return new Promise((r) => { finir = r; }); };
  const premiere = auPlus(flight("http://127.0.0.1:8787", lente), 20, DELAI_SESSION);
  assert.equal(await premiere, DELAI_SESSION); // la fenêtre n'attend pas
  const seconde = flight("http://127.0.0.1:8787", lente); // reconnexion suivante
  assert.equal(lancees, 1, "aucune seconde ouverture tant que la première tourne");
  finir(null);
  assert.equal(await seconde, null, "le résultat tardif arrive à la reconnexion");
  // Une fois terminée, la file se vide : la reconnexion suivante lance une nouvelle ouverture.
  const troisieme = flight("http://127.0.0.1:8787", lente);
  assert.equal(lancees, 2);
  finir("serveur injoignable");
  assert.equal(await troisieme, "serveur injoignable");
});
