// Régression : quand le token maître expirait, il n'existait AUCUNE issue.
//
// Incident du 25-juillet-2026. AH2 refuse le login dès que le token dépasse
// TOKEN_MAX_AGE_DAYS (`app.ts`), y compris avec le bon token. Le message
// d'erreur renvoyait vers deux voies :
//   - `npm run rotate-token` → le script n'existait pas dans package.json ;
//   - `POST /api/auth/rotate` → absent de PUBLIC_PATHS, donc il faut une
//     session… qu'on ne peut plus obtenir puisque le login est refusé.
// Impasse complète : Bibi enfermée hors de son propre cockpit.
//
// Ces tests verrouillent l'issue locale ET la cohérence du message.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..", "..");

test("l'issue locale annoncée par le message d'expiration existe vraiment", () => {
  const pkg = JSON.parse(readFileSync(resolve(REPO, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
  };

  assert.ok(
    pkg.scripts["rotate-token"],
    "package.json doit exposer `rotate-token` : c'est la seule sortie quand le token a expiré",
  );

  const cible = pkg.scripts["rotate-token"].split(/\s+/).at(-1) ?? "";
  assert.ok(
    existsSync(resolve(REPO, cible)),
    `le script pointé par rotate-token doit exister sur disque (${cible})`,
  );
});

test("le message d'expiration ne renvoie pas vers une voie inatteignable", () => {
  const app = readFileSync(resolve(REPO, "src/server/app.ts"), "utf8");

  // On isole la CHAÎNE rendue au client, pas le bloc autour : les commentaires
  // voisins citent légitimement /api/auth/rotate pour expliquer qu'on l'évite.
  const depuis = app.indexOf("token_expired");
  assert.ok(depuis > 0, "le bloc token_expired doit être trouvable");
  // Le message contient des backticks ÉCHAPPÉS (\`npm run rotate-token\`) :
  // un [^`]* s'arrêterait dessus et tronquerait la chaîne analysée.
  const message = app
    .slice(depuis, depuis + 800)
    .match(/message:\s*`((?:[^`\\]|\\.)*)`/)?.[1];
  assert.ok(message, "le message d'expiration doit être un template literal");

  assert.ok(
    message.includes("rotate-token"),
    `le message doit pointer vers l'issue locale — reçu : « ${message} »`,
  );
  assert.ok(
    !message.includes("/api/auth/rotate"),
    "le message ne doit PAS proposer /api/auth/rotate : cette route exige une session, "
      + `impossible à obtenir puisque le login vient d'être refusé — reçu : « ${message} »`,
  );
});

test("scripts/rotate-token.ts tourne et produit un token, sans toucher la prod", () => {
  // HOME et coffre jetables : le backend fichier est forcé (BOBY_KEYCHAIN_FILE,
  // NODE_ENV=test), donc ni le coffre réel ni le Keychain macOS (/usr/bin/security,
  // qui ouvrait une boîte d'autorisation puis échouait) ne sont jamais touchés.
  const home = execFileSync("mktemp", ["-d"], { encoding: "utf8" }).trim();
  const out = execFileSync("node", [resolve(REPO, "scripts/rotate-token.ts")], {
    encoding: "utf8",
    env: { ...process.env, HOME: home, NODE_ENV: "test", BOBY_KEYCHAIN_FILE: join(home, "keychain.json"), BOBY_DB_PATH: join(home, "test.sqlite"), BOBY_DATA_ROOT: join(home, "data") },
  });

  assert.match(out, /Nouveau token/, "le script doit annoncer le nouveau token");
  // Le token fait 43 caractères (32 octets en base64url).
  assert.match(out, /^ {4}[A-Za-z0-9_-]{43}$/m, "un token base64url doit être imprimé");
  assert.match(out, /révoqué, 0 session\(s\) fermée\(s\)/, "le script doit dire que l'ancien token est révoqué et combien de sessions il a fermées");
});
