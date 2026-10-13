// Régression : `isLocalOrPrivateHost` classait `*.ts.net` comme privé, donc
// `isPublicOAuthRedirectBase()` renvoyait faux pour le second ingress public de
// Boby — le Funnel Tailscale `https://vps-7111fde8.tail34b53c.ts.net`, qui est
// publiquement joignable et porte un vrai certificat. Conséquence : déclarer ce
// Funnel comme `BOBY_OAUTH_REDIRECT_BASE` faisait refuser TOUT démarrage de flux
// OAuth en 503, alors que la configuration était correcte.
//
// Ce contrôle n'est pas une barrière de sécurité — c'est une pré-vérification
// d'ergonomie. Les deux erreurs n'ont donc pas le même coût : « public » à tort
// coûte un rappel qui échoue, « privé » à tort coûte une intégration refusée
// sans explication. Le test fige ce choix, et surtout ce qui NE bouge pas.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-oauth-base-")), "test.sqlite");
const { isPublicOAuthRedirectBase } = await import("./routes.ts");

test("le Funnel Tailscale est accepté comme base de redirection publique", () => {
  assert.equal(isPublicOAuthRedirectBase("https://vps-7111fde8.tail34b53c.ts.net"), true);
  assert.equal(isPublicOAuthRedirectBase("https://autre-machine.tailnet.ts.net"), true);
});

test("les deux ingress Cloudflare restent acceptés", () => {
  assert.equal(isPublicOAuthRedirectBase("https://myboby.org"), true);
  assert.equal(isPublicOAuthRedirectBase("https://www.myboby.org"), true);
});

test("ce qui n'est jamais joignable publiquement reste refusé", () => {
  for (const base of [
    "https://localhost",
    "https://127.0.0.1",
    "https://[::1]",
    "https://boby.local", // mDNS : jamais routable
    "https://100.99.195.63", // IP de tailnet : CGNAT, aucun certificat
    "https://10.0.0.4",
    "https://172.16.3.9",
    "https://192.168.1.20",
    "https://169.254.1.1",
    "https://[fd7a:115c:a1e0::5035:c33f]", // ULA IPv6
  ]) {
    assert.equal(isPublicOAuthRedirectBase(base), false, `accepté à tort : ${base}`);
  }
});

test("le schéma reste exigé : http et une URL illisible sont refusés", () => {
  // Un fournisseur OAuth n'accepte pas un redirect_uri en clair, et une base
  // illisible ne peut rien rappeler.
  assert.equal(isPublicOAuthRedirectBase("http://myboby.org"), false);
  assert.equal(isPublicOAuthRedirectBase("http://vps-7111fde8.tail34b53c.ts.net"), false);
  assert.equal(isPublicOAuthRedirectBase("pas une url"), false);
});
