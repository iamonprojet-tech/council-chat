// Service worker (public/sw.js) : le cache du shell porte la version courante
// et l'activation purge les caches des versions précédentes.
import assert from "node:assert/strict";
import { test } from "node:test";

type Handler = (event: { waitUntil: (p: Promise<unknown>) => void }) => void;

test("cache boby-shell-v8 ouvert à l'installation, ancienne version purgée à l'activation", async () => {
  const handlers = new Map<string, Handler>();
  const opened: string[] = [];
  const deleted: string[] = [];
  const g = globalThis as Record<string, unknown>;
  g.self = {
    addEventListener: (type: string, fn: Handler) => handlers.set(type, fn),
    skipWaiting: () => undefined,
    clients: { claim: () => undefined },
  };
  g.caches = {
    open: async (name: string) => { opened.push(name); return { addAll: async () => undefined }; },
    keys: async () => ["boby-shell-v7", "boby-shell-v8"],
    delete: async (name: string) => { deleted.push(name); return true; },
  };
  try {
    await import(new URL("../public/sw.js", import.meta.url).href);
    const pending: Promise<unknown>[] = [];
    const event = { waitUntil: (p: Promise<unknown>) => { pending.push(p); } };
    handlers.get("install")?.(event);
    handlers.get("activate")?.(event);
    await Promise.all(pending);
    assert.deepEqual(opened, ["boby-shell-v8"]);
    assert.deepEqual(deleted, ["boby-shell-v7"]);
  } finally {
    delete g.self;
    delete g.caches;
  }
});
