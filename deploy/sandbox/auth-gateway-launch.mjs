// Entrée du sidecar gateway (P0 brique 3). Démarre le gateway d'injection d'auth
// Anthropic en lisant la clé + le token run depuis l'env (ANTHROPIC_API_KEY,
// BOBY_AUTH_GATEWAY_TOKEN), écoute sur 0.0.0.0 (réseau interne de la cage).
import { startAuthGatewayFromEnv } from "./auth_gateway.ts";

startAuthGatewayFromEnv();
// Pas de secret loggé : juste le signal de vie.
console.error(
  JSON.stringify({ kind: "auth_gateway", msg: "listening", port: process.env.BOBY_AUTH_GATEWAY_PORT || "8791" }),
);
