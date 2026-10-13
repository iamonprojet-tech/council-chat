import assert from "node:assert/strict";
import { test } from "node:test";
import { LOGIN_TOKEN_HINT } from "./login_hint.ts";

// Le serveur n'affiche JAMAIS le jeton (src/server/index.ts, pour ne pas
// l'écrire dans journald) : l'écran disait « affiché par le backend », et
// l'utilisateur cherchait un jeton qui n'apparaît nulle part.
test("l'indication de connexion dit où lire le jeton, sans prétendre qu'il est affiché", () => {
  assert.doesNotMatch(LOGIN_TOKEN_HINT, /affiché par le backend/);
  assert.match(LOGIN_TOKEN_HINT, /security find-generic-password -a auth-token -s council-chat -w/);
  assert.match(LOGIN_TOKEN_HINT, /~\/\.config\/council-chat\/secrets\.json/);
});
