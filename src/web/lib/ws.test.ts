import { test } from "node:test";
import assert from "node:assert/strict";
import { connectWs } from "./ws.ts";
import { onSessionLost } from "./session_lost.ts";

class FauxSocket {
  static instances: FauxSocket[] = [];
  static OPEN = 1;
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onmessage: unknown = null;
  onerror: unknown = null;
  constructor() { FauxSocket.instances.push(this); }
  send(data: string): void { this.sent.push(data); }
  close(): void {}
  ouvre(): void { this.readyState = 1; this.onopen?.(); }
  ferme(code: number): void { this.readyState = 3; this.onclose?.({ code }); }
}

test("ws : rien n'est gardé pendant une coupure, et une fermeture 1008 ramène à la connexion sans réessayer", async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  const avant = { WebSocket: g.WebSocket, location: g.location };
  g.WebSocket = FauxSocket;
  g.location = { protocol: "http:", host: "x" };
  let perdu = 0;
  const off = onSessionLost(() => { perdu += 1; });
  try {
    const client = connectWs(() => {});
    const premiere = FauxSocket.instances[0]!;
    assert.equal(client.send({ type: "send" }), false, "socket pas encore ouverte : la commande n'est pas partie");
    premiere.ouvre();
    assert.deepEqual(premiere.sent, [], "la commande refusée n'est pas renvoyée seule à l'ouverture");
    assert.equal(client.send({ type: "send" }), true);
    assert.equal(premiere.sent.length, 1);
    premiere.ferme(1006);
    assert.equal(client.send({ type: "send" }), false, "coupée : refusée");
    assert.equal(perdu, 0);
    await new Promise((r) => setTimeout(r, 1700));
    const seconde = FauxSocket.instances[1]!;
    assert.ok(seconde, "une coupure ordinaire se rouvre toute seule");
    seconde.ouvre();
    assert.deepEqual(seconde.sent, [], "rien n'est parti seul à la reconnexion");
    seconde.ferme(1008);
    assert.equal(perdu, 1, "1008 : session perdue");
    await new Promise((r) => setTimeout(r, 1700));
    assert.equal(FauxSocket.instances.length, 2, "pas de réouverture en boucle après 1008");
    client.close();
  } finally {
    off();
    g.WebSocket = avant.WebSocket;
    g.location = avant.location;
  }
});
