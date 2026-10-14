// Spec 025 PR 6 : T-TOCTOU-8, jeton remplacé (autre compte, ou même identifiant de credential dans une nouvelle version).
import { strict as assert } from "node:assert";
import { it } from "node:test";
import { compareGithubAccount, readGithubAccount } from "./github_account.ts";
import type { TransportResponse } from "./kinds/types.ts";

const frozen = { provider: "github", github_user_id: 42, login: "sami", credential_id: "cred_1", credential_version: 1 };
const user = (status: number, body?: object, headers: Record<string, string> = {}) => ({ get: async (path: string): Promise<TransportResponse> => {
  assert.equal(path, "/user");
  return { status, headers, ...(body ? { body: body as never } : {}) };
} });
const check = async (cred: { credential_id: string; version: number }, read: ReturnType<typeof user>) =>
  compareGithubAccount(frozen, await readGithubAccount(cred, read));

it("T-TOCTOU-8 : autre compte, nouvelle version ou autre credential → compte_change ; GitHub illisible → inconnu", async () => {
  const cred = { credential_id: "cred_1", version: 1 };
  assert.equal(await check(cred, user(200, { id: 42, login: "sami" })), "compatible");
  assert.equal(await check(cred, user(200, { id: 43, login: "sami" })), "compte_change");
  assert.equal(await check(cred, user(200, { id: 42, login: "sami-renomme" })), "compte_change");
  assert.equal(await check({ ...cred, version: 2 }, user(200, { id: 42, login: "sami" })), "compte_change");
  assert.equal(await check({ ...cred, credential_id: "cred_2" }, user(200, { id: 42, login: "sami" })), "compte_change");
  assert.equal(await check(cred, user(401)), "compte_change");
  for (const read of [user(502), user(200, { id: "42", login: "sami" }), user(200), { get: () => Promise.reject(new Error("réseau")) }]) {
    assert.equal(await check(cred, read as never), "inconnu");
  }
});

it("constat Codex P2 : limite de débit (403 ou 429, quota épuisé, Retry-After, limite secondaire) → inconnu, jamais compte_change", async () => {
  const cred = { credential_id: "cred_1", version: 1 };
  for (const read of [user(403, { message: "API rate limit exceeded for user ID 42." }, { "x-ratelimit-remaining": "0" }),
    user(403, { message: "You have exceeded a secondary rate limit." }), user(403, {}, { "retry-after": "60" }),
    user(429, {}, { "retry-after": "60" })]) assert.equal(await check(cred, read), "inconnu");
  assert.equal(await check(cred, user(403, { message: "Resource protected by organization SAML enforcement." }, { "x-ratelimit-remaining": "4999" })),
    "compte_change");
});
