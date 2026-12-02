// Le délai d'une réponse en flux porte sur l'inactivité, pas sur la durée totale (DeepSeek/GLM en direct).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { streamOpenAICompatible } from "./openrouter_base.ts";

const sse = (t: string): string => `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`;

async function serveur(onReq: (res: import("node:http").ServerResponse) => void): Promise<{ url: string; close: () => void }> {
  const s: Server = createServer((_req, res) => { res.writeHead(200, { "content-type": "text/event-stream" }); onReq(res); });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, close: () => { s.closeAllConnections(); s.close(); } };
}
const appel = (baseUrl: string) => streamOpenAICompatible({ baseUrl, apiKey: "k", model: "m", messages: [{ role: "user", content: "x" }], timeoutMs: 200 });

test("un flux plus long que le délai mais qui avance est lu en entier", async () => {
  const s = await serveur((res) => {
    let n = 0;
    const t = setInterval(() => { res.write(sse(`b${n++} `)); if (n === 10) { clearInterval(t); res.end("data: [DONE]\n\n"); } }, 60); // ~600 ms > 200 ms
  });
  try {
    let texte = "";
    for await (const c of appel(s.url)) texte += c.delta;
    assert.equal(texte, "b0 b1 b2 b3 b4 b5 b6 b7 b8 b9 ");
  } finally { s.close(); }
});

test("un flux qui se fige est coupé après le délai d'inactivité", async () => {
  const s = await serveur((res) => res.write(sse("début")));
  try {
    const t0 = Date.now();
    let texte = "";
    await assert.rejects(async () => { for await (const c of appel(s.url)) texte += c.delta; }, /abort|timeout/i);
    assert.equal(texte, "début");
    assert.ok(Date.now() - t0 < 2000);
  } finally { s.close(); }
});

test("une réponse partielle exige une fin réussie du fournisseur", async (t) => {
  for (const [label, fin] of [
    ["EOF sans confirmation", ""],
    ["erreur de protocole", 'data: {"error":{"message":"fixture"}}\n\ndata: [DONE]\n\n'],
    ["erreur dans le choix", 'data: {"choices":[{"delta":{},"finish_reason":"error"}]}\n\ndata: [DONE]\n\n'],
    ["sortie limitée", 'data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\n'],
    ["événement illisible", 'data: {incomplet}\n\ndata: [DONE]\n\n'],
  ]) await t.test(label, async () => {
    const s = await serveur((res) => res.end(sse("premier fragment") + fin));
    try {
      let texte = "";
      await assert.rejects(async () => { for await (const chunk of appel(s.url)) texte += chunk.delta; });
      assert.equal(texte, "premier fragment");
    } finally { s.close(); }
  });

  for (const fin of ['data: [DONE]\n\n', 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n']) {
    const s = await serveur((res) => res.end(sse("complet") + fin));
    try {
      let texte = "";
      for await (const chunk of appel(s.url)) texte += chunk.delta;
      assert.equal(texte, "complet");
    } finally { s.close(); }
  }
});
