// Régression : `originAllowed` (app.ts) ne comparait exactement que dans son
// PREMIER test, puis retombait sur le seul HOSTNAME — schéma et port ignorés —
// par des branches loopback / *.ts.net / boby*.local / RFC 1918 / ULA IPv6.
// Mesure du 2026-08-21 avec l'oracle tests/e2e/_audit_ws2.mjs : 5 des 6 origines
// usurpées étaient ACCEPTÉES sur /ws ; seule l'origine publique étrangère,
// témoin de l'oracle, était refusée.
//
// Ce fichier rejoue les 5 usurpations de l'oracle, vérifie que TOUTE origine
// légitime mesurée passe encore (les deux ingress publics, le Funnel Tailscale,
// la boucle locale, le port de dev Vite), et fige le 6e cas de l'oracle —
// l'absence d'en-tête Origin — dans le sens TOLÉRÉ, mesuré nécessaire : un
// navigateur n'envoie pas d'Origin sur une navigation ni sur un GET, et le hook
// onRequest garde aussi les fichiers statiques.
//
// REST par app.inject : le contrôle d'origine est la première instruction du
// hook onRequest, avant tout routage. WebSocket sur vraie socket : app.inject
// ne fait pas d'upgrade.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";

const SCRATCH = mkdtempSync(join(tmpdir(), "boby-origin-"));
process.env.BOBY_DB_PATH = join(SCRATCH, "test.sqlite");
// Journal isolé, posé AVANT l'import : logger.ts lit BOBY_LOG_DIR au chargement
// du module. Sans ça ce fichier écrirait dans le data/logs du dépôt, que lit le
// daemon d'autonomie. Il sert aussi d'observatoire : c'est par le journal qu'on
// prouve qu'une entrée illisible a bien été ignorée.
const LOG_DIR = join(SCRATCH, "logs");
process.env.BOBY_LOG_DIR = LOG_DIR;
const { buildApp, SESSION_COOKIE, SESSION_TTL } = await import("./app.ts");
const { createAuthSession } = await import("./db.ts");

// COUNCIL_PORT de production : l'allowlist par défaut en dérive
// http://localhost:8787 et http://127.0.0.1:8787. Ce port n'est jamais écouté
// ici (app.inject, ou listen sur le port 0) — le service de prod le tient.
const PORT_PROD = 8787;

// Valeur Doppler CIBLE, Funnel Tailscale compris. Ce fichier ne peut rien
// prouver sur la valeur RÉELLE en production — Doppler n'est pas lisible depuis
// un test unitaire. C'est `~/boby-reparations/deploiement-chantier-d.sh preflight`
// qui refuse de déployer tant que la variable n'a pas été mise à jour.
const EXTRA_PROD =
  "https://myboby.org,https://www.myboby.org,https://vps-7111fde8.tail34b53c.ts.net";
const ENTREE_FAUTIVE = "bibi a mis n'importe quoi";

/** Monte une app avec un BOBY_EXTRA_ORIGINS choisi, puis restaure l'environnement. */
async function withExtraOrigins<T>(
  valeur: string | undefined,
  corps: (app: Awaited<ReturnType<typeof buildApp>>["app"]) => Promise<T>,
): Promise<T> {
  const avant = process.env.BOBY_EXTRA_ORIGINS;
  if (valeur === undefined) delete process.env.BOBY_EXTRA_ORIGINS;
  else process.env.BOBY_EXTRA_ORIGINS = valeur;
  try {
    const { app } = await buildApp({ port: PORT_PROD });
    try {
      return await corps(app);
    } finally {
      await app.close();
    }
  } finally {
    if (avant === undefined) delete process.env.BOBY_EXTRA_ORIGINS;
    else process.env.BOBY_EXTRA_ORIGINS = avant;
  }
}

// Les 5 origines usurpées de l'oracle. Le 6e cas, « aucune Origin », est traité
// à part : c'est un réglage assumé, pas une usurpation à fermer.
const USURPEES = [
  "http://127.0.0.1:9999", // boucle locale, AUTRE port
  "http://localhost:31337", // localhost, AUTRE port
  "http://192.168.1.66:8080", // IP privée RFC 1918
  "https://evil.ts.net", // tailnet d'autrui
  "https://attaquant.example", // origine publique étrangère (témoin de l'oracle)
];

// Autres formes de la même faille. Trois étaient DÉJÀ refusées avant le
// correctif (l'ancienne règle ne reconnaissait pas ces noms d'hôte) : elles sont
// le garde-fou contre une régression future qui se contenterait de comparer des
// hôtes. Les deux dernières, elles, étaient ACCEPTÉES — vérifié sur un worktree
// en 77eb639 : `/^boby[a-z0-9-]*\.local$/i` reconnaît « boby-nas.local », et la
// branche ULA acceptait tout hôte commençant par « fd ».
const VOISINES = [
  "http://myboby.org", // schéma rétrogradé — refusée avant comme après
  "https://myboby.org:8443", // autre port — refusée avant comme après
  "https://myboby.org.attaquant.net", // suffixe trompeur — refusée avant comme après
  "https://boby-nas.local", // ACCEPTÉE avant : branche mDNS `boby*.local`
  "https://[fd7a:115c:a1e0::dead]", // ACCEPTÉE avant : branche ULA IPv6, autre machine
];

const LEGITIMES = [
  "https://myboby.org", // ingress Cloudflare
  "https://www.myboby.org", // idem, alias www
  "https://vps-7111fde8.tail34b53c.ts.net", // Funnel Tailscale
  "https://myboby.org:443", // port par défaut explicite = MÊME origine
  "HTTPS://MyBoby.ORG", // casse du schéma et de l'hôte
  "http://127.0.0.1:8787", // boucle locale sur COUNCIL_PORT
  "http://localhost:8787", // idem
];

// Origines du serveur de dev Vite : refusées par défaut, acceptées avec BOBY_DEV=1.
const DEV_VITE = ["http://127.0.0.1:5173", "http://localhost:5173"];

interface Closed { code: number; reason: string; ouverte: boolean }

/**
 * Ouvre une WS et résout son sort. `code: 0` seul ne suffit pas à conclure
 * « acceptée » : le délai expire aussi sur une socket encore en handshake, et
 * l'appel à `close()` sur un état CONNECTING avorte la connexion sans qu'aucun
 * `open` n'ait eu lieu. On rapporte donc séparément si l'événement `open` a
 * réellement été reçu, et c'est LUI qui prouve l'acceptation.
 */
function closeInfo(url: string, headers: Record<string, string> = {}): Promise<Closed> {
  return new Promise((resolve) => {
    let ouverte = false;
    const ws = new WebSocket(url, { headers });
    const timer = setTimeout(() => {
      try { ws.close(); } catch { /* déjà fermée */ }
      resolve({ code: 0, reason: ouverte ? "restée ouverte" : "handshake jamais abouti", ouverte });
    }, 1500);
    ws.on("open", () => { ouverte = true; });
    ws.on("close", (code: number, reason: Buffer) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString(), ouverte });
    });
    ws.on("error", () => { /* le close suit */ });
  });
}

test("REST : les 5 origines usurpées de l'oracle sont refusées en 403", async () => {
  await withExtraOrigins(EXTRA_PROD, async (app) => {
    for (const origin of USURPEES) {
      const res = await app.inject({ method: "GET", url: "/api/health", headers: { origin } });
      assert.equal(res.statusCode, 403, `origine usurpée acceptée : ${origin}`);
      assert.equal(JSON.parse(res.payload).error, "Origin non autorisée");
    }
  });
});

test("REST : les variantes voisines d'une origine légitime restent refusées", async () => {
  await withExtraOrigins(EXTRA_PROD, async (app) => {
    for (const origin of VOISINES) {
      const res = await app.inject({ method: "GET", url: "/api/health", headers: { origin } });
      assert.equal(res.statusCode, 403, `voisine acceptée : ${origin}`);
    }
  });
});

test("REST : toutes les origines légitimes mesurées passent encore", async () => {
  await withExtraOrigins(EXTRA_PROD, async (app) => {
    for (const origin of LEGITIMES) {
      const res = await app.inject({ method: "GET", url: "/api/health", headers: { origin } });
      assert.equal(res.statusCode, 200, `origine légitime coupée : ${origin}`);
    }
  });
});

test("REST : une Origin illisible ou non hiérarchique est refusée (fail-closed)", async () => {
  await withExtraOrigins(EXTRA_PROD, async (app) => {
    // "null" : chaîne d'une iframe sandbox, que `new URL` refuse de parser.
    // "https://a, https://b" : deux en-têtes Origin joints par Node.
    // "file:///tmp" : schéma non hiérarchique, dont URL.origin vaut "null".
    for (const origin of ["null", "https://a, https://b", "file:///tmp"]) {
      const res = await app.inject({ method: "GET", url: "/api/health", headers: { origin } });
      assert.equal(res.statusCode, 403, `origine inexploitable acceptée : ${origin}`);
    }
  });
});

test("REST : sans en-tête Origin, la requête passe — navigation, assets et sondes", async () => {
  await withExtraOrigins(EXTRA_PROD, async (app) => {
    // Mesuré sur Chromium le 2026-08-21 : ni la navigation de premier niveau ni
    // un GET même-origine ne portent d'Origin. Refuser ici = cockpit inatteignable.
    const sonde = await app.inject({ method: "GET", url: "/api/health" });
    assert.equal(sonde.statusCode, 200, "sonde de santé sans Origin refusée");
    // Une mutation sans Origin passe le contrôle d'origine : le 401 qui suit est
    // celui de l'authentification, pas un 403 d'origine.
    const mutation = await app.inject({ method: "POST", url: "/api/inexistant" });
    assert.equal(mutation.statusCode, 401, "sans Origin, aucun 403 d'origine attendu");
  });
});

/** Texte brut du journal JSONL du serveur. */
function journalBrut(): string {
  try {
    return readdirSync(LOG_DIR).map((f) => readFileSync(join(LOG_DIR, f), "utf8")).join("");
  } catch {
    return "";
  }
}

/**
 * Dernière entrée du journal portant ce `msg`. « Dernière » et non « une
 * quelconque » : les tests précédents de ce fichier ont déjà monté des app, donc
 * une simple recherche de motif dans le journal cumulé passerait sans rien
 * prouver du démarrage sous test.
 */
function derniereEntree(msg: string): Record<string, unknown> | null {
  let trouvee: Record<string, unknown> | null = null;
  for (const ligne of journalBrut().split("\n")) {
    if (ligne.trim() === "") continue;
    let objet: unknown;
    try { objet = JSON.parse(ligne); } catch { continue; }
    if (typeof objet === "object" && objet !== null && (objet as { msg?: unknown }).msg === msg) {
      trouvee = objet as Record<string, unknown>;
    }
  }
  return trouvee;
}

test("BOBY_EXTRA_ORIGINS : entrée vide et entrée illisible ignorées, le reste tient", async () => {
  await withExtraOrigins(` ,${EXTRA_PROD},${ENTREE_FAUTIVE}, `, async (app) => {
    // Les entrées valides survivent au voisinage d'une entrée fautive : une
    // faute de frappe dans Doppler ne doit pas mettre le cockpit hors service.
    const bonne = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { origin: "https://myboby.org" },
    });
    assert.equal(bonne.statusCode, 200, "une entrée fautive ne doit pas invalider les autres");
  });

  // Le 403 sur l'origine fautive ne discriminerait rien : elle n'aurait de toute
  // façon pas été dans le Set. La seule preuve qu'elle a été VUE puis ignorée
  // est le journal — et c'est aussi lui qui rend l'incident diagnosticable.
  const ignoree = derniereEntree("origin.allowlist.entree_illisible");
  assert.ok(ignoree, "l'entrée illisible doit être journalisée, sinon l'oubli est muet");
  assert.equal(ignoree.longueur, ENTREE_FAUTIVE.length, "longueur de l'entrée fautive attendue");
  // Et elle ne doit PAS y figurer en clair : une variable d'environnement mal
  // saisie peut contenir un secret collé par erreur, et ce journal est
  // append-only. C'est l'assertion qui verrouille l'absence de fuite.
  assert.doesNotMatch(
    journalBrut(),
    new RegExp(ENTREE_FAUTIVE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    "la valeur brute de l'entrée fautive ne doit jamais atterrir dans le journal",
  );

  // L'allowlist effective est publiée au démarrage : c'est ce qui rend visible,
  // après un redémarrage, une origine légitime absente de Doppler.
  const publiee = derniereEntree("origin.allowlist");
  assert.ok(publiee, "l'allowlist effective doit être journalisée à chaque démarrage");
  assert.equal(publiee.ignorees, 1, "une seule entrée devait être ignorée");
  assert.deepEqual(
    publiee.origines,
    [
      `http://localhost:${PORT_PROD}`,
      `http://127.0.0.1:${PORT_PROD}`,
      "https://myboby.org",
      "https://www.myboby.org",
      "https://vps-7111fde8.tail34b53c.ts.net",
    ],
    "l'allowlist publiée doit être exactement celle qui décide",
  );
});

test("BOBY_EXTRA_ORIGINS absente : seules les origines dérivées du port restent", async () => {
  await withExtraOrigins(undefined, async (app) => {
    const locale = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { origin: `http://127.0.0.1:${PORT_PROD}` },
    });
    assert.equal(locale.statusCode, 200, "la boucle locale doit rester acceptée sans Doppler");
    const ingress = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { origin: "https://myboby.org" },
    });
    assert.equal(ingress.statusCode, 403, "sans la variable, l'ingress public n'est plus déclaré");
  });
});

test("WS /ws : origine usurpée refusée, origine légitime maintenue, absence tolérée", async () => {
  const avant = process.env.BOBY_EXTRA_ORIGINS;
  process.env.BOBY_EXTRA_ORIGINS = EXTRA_PROD;
  let app: Awaited<ReturnType<typeof buildApp>>["app"] | null = null;
  try {
    ({ app } = await buildApp({ port: PORT_PROD }));
    // Port éphémère : l'origine déclarée n'a pas à être celle du port d'écoute,
    // c'est précisément ce que l'allowlist tranche.
    await app.listen({ port: 0, host: "127.0.0.1" });
    const addr = app.server.address();
    assert.ok(addr && typeof addr === "object", "adresse d'écoute attendue");
    const base = `ws://127.0.0.1:${addr.port}`;
    const cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
    for (const origin of USURPEES) {
      const r = await closeInfo(`${base}/ws`, { cookie, origin });
      assert.equal(r.ouverte, false, `origine usurpée acceptée sur /ws : ${origin}`);
      // 1006 = handshake refusé par le hook onRequest (403 avant l'upgrade) ;
      // 1008 = refus par la ceinture du handler.
      assert.ok(
        r.code === 1006 || r.code === 1008,
        `origine usurpée : refus attendu sur /ws, reçu le code ${r.code} pour ${origin}`,
      );
    }
    const legit = await closeInfo(`${base}/ws`, { cookie, origin: "https://myboby.org" });
    assert.equal(legit.ouverte, true, `origine légitime coupée sur /ws : ${legit.reason}`);
    assert.equal(legit.code, 0, `origine légitime fermée sur /ws : ${legit.code} ${legit.reason}`);
    // 6e cas de l'oracle _audit_ws2.mjs : aucune Origin du tout. L'oracle le
    // comptait en refus attendu ; c'est un réglage assumé, pas une usurpation —
    // le durcir couperait des clients non-navigateurs, et un navigateur envoie
    // TOUJOURS une Origin sur un upgrade WebSocket. Figé ici dans le sens
    // TOLÉRÉ pour qu'un changement de politique soit un choix, pas un accident.
    const sansOrigine = await closeInfo(`${base}/ws`, { cookie });
    assert.equal(sansOrigine.ouverte, true, `WS sans Origin refusée : ${sansOrigine.reason}`);
  } finally {
    if (app) await app.close();
    if (avant === undefined) delete process.env.BOBY_EXTRA_ORIGINS;
    else process.env.BOBY_EXTRA_ORIGINS = avant;
  }
});
