// Redactor central : masque les secrets avant log/trace/flux WS.
// Régression audit sécu 2026-06-15 (F2) : les `PREFIX_*_API_KEY=` fuyaient en
// clair car la frontière `\b` du motif credential-assign ne se déclenche pas
// après un `_`.
//
// NB : les valeurs de fixtures sont VOLONTAIREMENT basse-entropie (`xxxx…`) pour
// ne pas déclencher gitleaks (ce ne sont pas des secrets), tout en restant assez
// longues pour matcher les motifs de redaction.

import { generateKeyPairSync, randomBytes } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { looksLikeSecret, redact, redactText } from "./redact.ts";

test("redact F2 : tous les PREFIX_*_API_KEY= sont masqués", () => {
  const cases: Array<[string, string]> = [
    ["PERPLEXITY_API_KEY=pplx-xxxxxxxxxxxxxxxxxxxxxxxx", "pplx-x"],
    ["COMPOSIO_API_KEY=comp_sk_xxxxxxxxxxxxxxxx", "comp_sk_x"],
    ["OPENROUTER_API_KEY=sk-or-v1-xxxxxxxxxxxxxxxxxxxxxxxx", "sk-or-"],
    ["BRAVE_SEARCH_API_KEY=BSAxxxxxxxxxxxxxxxxxxx", "BSAxxxx"],
    ["TAVILY_API_KEY=tvly-xxxxxxxxxxxxxxxx", "tvly-x"],
    ["FAL_KEY=falxxxxxxxxxxxxxxxxxx", "falxxxx"],
    ["E2B_API_KEY=e2b_xxxxxxxxxxxxxxxx", "e2b_x"],
  ];
  for (const [input, secretFragment] of cases) {
    const out = redactText(input);
    assert.ok(!out.includes(secretFragment), `secret en clair non masqué : ${input} -> ${out}`);
    assert.ok(out.includes("[REDACTED"), `pas de marqueur REDACTED : ${input} -> ${out}`);
    // Le nom de la variable reste lisible (on ne masque que la valeur).
    const varName = input.split("=")[0]!;
    assert.ok(out.startsWith(varName), `le nom de variable doit rester : ${out}`);
  }
});

test("redact F2 : COMPOSIO_API_KEY (accès Gmail/GitHub) masqué dans un objet imbriqué", () => {
  const obj = { log: "env: COMPOSIO_API_KEY=comp_sk_xxxxxxxxxxxxxxxx set" };
  const { hits } = redact(obj.log);
  assert.ok(hits >= 1, "au moins un hit");
  assert.ok(!redactText(obj.log).includes("comp_sk_xxxx"), "valeur Composio masquée");
});

test("redact : tokens nus à préfixe distinctif (sans KEY=)", () => {
  assert.ok(!redactText("token leaked: pplx-xxxxxxxxxxxxxxxxxxxxxxxx").includes("pplx-xxxx"));
  assert.ok(!redactText("see comp_sk_xxxxxxxxxxxxxxxx here").includes("comp_sk_xxxx"));
  assert.ok(!redactText("tvly-xxxxxxxxxxxxxxxx").includes("tvly-xxxx"));
});

test("redact : pas de régression sur les motifs existants", () => {
  assert.ok(redactText("sk-ant-xxxxxxxxxxxxxxxxxxxxxxxx").includes("[REDACTED:anthropic-key]"));
  assert.ok(redactText("Authorization: Bearer abc").includes("[REDACTED"));
  assert.equal(redactText("réponse normale sans secret"), "réponse normale sans secret");
});

test("redact : l'en-tête Authorization masque la valeur entière, pas seulement Bearer/Basic", () => {
  const tok = ["Zk3j", "abcdefghij1234567890", "wxyz"].join("");
  for (const header of [`Authorization: Bearer ${tok}`, `Authorization: Basic ${tok}==`, `Authorization: Token ${tok}`, `Authorization: ${tok}`, `{"Authorization": "Bearer ${tok}"}`,
    `Authorization: Digest username="bob", realm="x", nonce="${tok}", response="${tok}"`]) {
    const out = redactText(`en-tête : ${header} fin`);
    assert.ok(!out.includes(tok), out);
    assert.ok(out.includes("[REDACTED"), out);
  }
});

test("looksLikeSecret : clés récentes, PEM, Bearer, mots de passe affectés ; pas le code ordinaire", () => {
  const tok = "Exemple9" + randomBytes(18).toString("hex");
  const pem = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const secrets = [["sk", "ant", "api03", tok].join("-"), ["sk", "proj", tok].join("-"), pem,
    `Authorization: Bearer ${tok}`, `password=${tok} api_key=${tok}`, `token=${tok}`, `password: "${tok}"`];
  for (const s of secrets) assert.equal(looksLikeSecret(s), true);
  for (const s of ["const token = getToken();", "normal code = const a = 1", "task-management-system-for-prod-users", "token: string", "secret = process.env.SECRET_VALUE"]) {
    assert.equal(looksLikeSecret(s), false, s);
  }
});
