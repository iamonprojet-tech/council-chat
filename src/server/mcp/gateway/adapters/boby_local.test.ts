import assert from "node:assert/strict";
import { test } from "node:test";
import { BobyLocalAdapter } from "./boby_local.ts";

test("boby_local sans configuration serveur ne tente aucun réseau et ignore config utilisateur", async () => {
  const previous = globalThis.fetch;
  const oldUrl = process.env.BOBY_LOCAL_VLLM_URL;
  delete process.env.BOBY_LOCAL_VLLM_URL;
  let fetched = false;
  globalThis.fetch = async () => {
    fetched = true;
    return new Response("{}", { status: 200 });
  };
  try {
    const adapter = new BobyLocalAdapter();
    const result = await adapter.connect({ baseUrl: "https://93.184.216.34" });
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /non configurée|aucune connexion/i);
    assert.equal(fetched, false);
  } finally {
    globalThis.fetch = previous;
    if (oldUrl) process.env.BOBY_LOCAL_VLLM_URL = oldUrl;
    else delete process.env.BOBY_LOCAL_VLLM_URL;
  }
});

test("boby_local ne se dit connecté qu'après une sonde /v1/models réussie", async () => {
  const previous = globalThis.fetch;
  let requested = "";
  globalThis.fetch = async (input) => {
    requested = String(input);
    return new Response(JSON.stringify({ data: [{ id: "boby-code" }] }), { status: 200 });
  };
  process.env.BOBY_LOCAL_VLLM_URL = "https://93.184.216.34";
  try {
    const adapter = new BobyLocalAdapter();
    const result = await adapter.connect();
    assert.equal(result.ok, true);
    assert.equal(adapter.isConnected(), true);
    assert.equal(requested, "https://93.184.216.34/v1/models");
  } finally {
    globalThis.fetch = previous;
    delete process.env.BOBY_LOCAL_VLLM_URL;
  }
});

test("boby_local reste déconnecté si la sonde réseau échoue", async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("offline"); };
  process.env.BOBY_LOCAL_VLLM_URL = "https://93.184.216.34";
  try {
    const adapter = new BobyLocalAdapter();
    const result = await adapter.connect();
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /offline/);
    assert.equal(adapter.isConnected(), false);
  } finally {
    globalThis.fetch = previous;
    delete process.env.BOBY_LOCAL_VLLM_URL;
  }
});

test("boby_local refuse un HTTP 200 sans le modèle attendu", async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ data: [{ id: "other-model" }] }), { status: 200 });
  process.env.BOBY_LOCAL_VLLM_URL = "https://93.184.216.34";
  try {
    const adapter = new BobyLocalAdapter();
    const result = await adapter.connect();
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /boby-code absent/);
    assert.equal(adapter.isConnected(), false);
  } finally {
    globalThis.fetch = previous;
    delete process.env.BOBY_LOCAL_VLLM_URL;
  }
});

test("boby_local refuse userinfo, chemin, query et fragment sans fetch", async () => {
  const previous = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return new Response("{}", { status: 200 });
  };
  try {
    for (const url of [
      "https://user:pass@93.184.216.34",
      "https://93.184.216.34/custom",
      "https://93.184.216.34?token=x",
      "https://93.184.216.34#fragment",
    ]) {
      process.env.BOBY_LOCAL_VLLM_URL = url;
      assert.equal((await new BobyLocalAdapter().connect()).ok, false, url);
    }
    assert.equal(fetchCount, 0);
  } finally {
    globalThis.fetch = previous;
    delete process.env.BOBY_LOCAL_VLLM_URL;
  }
});

test("boby_local refuse une URL privée avant tout fetch", async () => {
  const previous = globalThis.fetch;
  let fetched = false;
  globalThis.fetch = async () => {
    fetched = true;
    return new Response("{}", { status: 200 });
  };
  process.env.BOBY_LOCAL_VLLM_URL = "http://203.0.113.10:8123";
  try {
    const adapter = new BobyLocalAdapter();
    const result = await adapter.connect();
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /HTTPS obligatoire/i);
    assert.equal(adapter.isConnected(), false);
    assert.equal(fetched, false, "aucune requête ne doit partir vers une adresse interdite");
  } finally {
    globalThis.fetch = previous;
    delete process.env.BOBY_LOCAL_VLLM_URL;
  }
});

test("boby_local interdit tout suivi de redirection sur la sonde et le chat", async () => {
  const previous = globalThis.fetch;
  const redirects: Array<RequestRedirect | undefined> = [];
  globalThis.fetch = async (_input, init) => {
    redirects.push(init?.redirect);
    if (redirects.length === 1) {
      return new Response(JSON.stringify({ data: [{ id: "boby-code" }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ choices: [] }), { status: 200 });
  };
  process.env.BOBY_LOCAL_VLLM_URL = "https://93.184.216.34";
  try {
    const adapter = new BobyLocalAdapter();
    assert.equal((await adapter.connect()).ok, true);
    assert.equal((await adapter.call("boby_local.chat", { prompt: "test" })).ok, true);
    assert.deepEqual(redirects, ["error", "error"]);
  } finally {
    globalThis.fetch = previous;
    delete process.env.BOBY_LOCAL_VLLM_URL;
  }
});

test("boby_local revalide l'endpoint avant chaque chat", async () => {
  const previous = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return new Response(JSON.stringify({ data: [{ id: "boby-code" }] }), { status: 200 });
  };
  process.env.BOBY_LOCAL_VLLM_URL = "https://93.184.216.34";
  try {
    const adapter = new BobyLocalAdapter();
    assert.equal((await adapter.connect()).ok, true);
    (adapter as unknown as { baseUrl: string }).baseUrl = "http://169.254.169.254";
    const result = await adapter.call("boby_local.chat", { prompt: "test" });
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /private|interne|link-local|blocked/i);
    assert.equal(fetchCount, 1, "aucun fetch chat ne part après la revalidation refusée");
    assert.equal(adapter.isConnected(), false);
  } finally {
    globalThis.fetch = previous;
    delete process.env.BOBY_LOCAL_VLLM_URL;
  }
});

test("boby_local refuse une sonde HTTP non-2xx sans se déclarer connecté", async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async () => new Response("nope", { status: 503 });
  process.env.BOBY_LOCAL_VLLM_URL = "https://93.184.216.34";
  try {
    const adapter = new BobyLocalAdapter();
    const result = await adapter.connect();
    assert.deepEqual(result, { ok: false, error: "boby_local probe HTTP 503" });
    assert.equal(adapter.isConnected(), false);
  } finally {
    globalThis.fetch = previous;
    delete process.env.BOBY_LOCAL_VLLM_URL;
  }
});

test("boby_local honore BOBY_LOCAL_MODEL pour la sonde et le chat", async () => {
  const previous = globalThis.fetch;
  const oldModel = process.env.BOBY_LOCAL_MODEL;
  process.env.BOBY_LOCAL_VLLM_URL = "https://93.184.216.34";
  process.env.BOBY_LOCAL_MODEL = "boby-code-lora-v2";
  let chatBody: Record<string, unknown> = {};
  globalThis.fetch = async (input, init) => {
    if (String(input).endsWith("/v1/models")) {
      return new Response(JSON.stringify({ data: [{ id: "boby-code-lora-v2" }] }), { status: 200 });
    }
    chatBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return new Response(JSON.stringify({ choices: [] }), { status: 200 });
  };
  try {
    const adapter = new BobyLocalAdapter();
    assert.equal((await adapter.connect()).ok, true);
    const called = await adapter.call("boby_local.chat", { prompt: "salut" });
    assert.equal(called.ok, true);
    assert.equal(chatBody.model, "boby-code-lora-v2");
    // Un modèle non prouvé par la sonde reste refusé sans effet réseau.
    const refused = await adapter.call("boby_local.chat", { prompt: "salut", model: "autre-modele" });
    assert.deepEqual(refused, {
      ok: false,
      error: "modèle demandé non vérifié par la sonde boby_local",
    });
  } finally {
    globalThis.fetch = previous;
    delete process.env.BOBY_LOCAL_VLLM_URL;
    if (oldModel === undefined) delete process.env.BOBY_LOCAL_MODEL;
    else process.env.BOBY_LOCAL_MODEL = oldModel;
  }
});

test("boby_local remonte un HTTP non-2xx du chat sans données inventées", async () => {
  const previous = globalThis.fetch;
  process.env.BOBY_LOCAL_VLLM_URL = "https://93.184.216.34";
  globalThis.fetch = async (input) => (String(input).endsWith("/v1/models")
    ? new Response(JSON.stringify({ data: [{ id: "boby-code" }] }), { status: 200 })
    : new Response("boom", { status: 500 }));
  try {
    const adapter = new BobyLocalAdapter();
    assert.equal((await adapter.connect()).ok, true);
    assert.deepEqual(await adapter.call("boby_local.chat", { prompt: "salut" }), {
      ok: false,
      error: "boby_local HTTP 500",
    });
  } finally {
    globalThis.fetch = previous;
    delete process.env.BOBY_LOCAL_VLLM_URL;
  }
});
