// scripts/verify_audit_chain.ts — vérifie l'intégrité de la chaîne d'audit
// (audit_events) telle que le serveur l'écrit : SHA-256, puis HMAC-SHA256
// (sous-clé HKDF) à partir de `audit.chain.hmac_from_rowid`, ancrage genesis
// compris.
//
// Délègue à verifyAuditChain() (db.ts), la vérification qu'utilisent déjà le
// boot, continuity et l'ancrage WORM : une seule implémentation. La clé est
// résolue comme au boot (BOBY_GATEWAY_KEY, sinon la clé de dev en base), mais le
// script n'en crée jamais : sans clé, un segment HMAC est signalé en rupture.
//
// Usage : node scripts/verify_audit_chain.ts   (BOBY_DB_PATH pour une autre base)
// Exit 0 si chain ok, 1 si rupture détectée.

import { setAuditKeyResolver } from "../src/server/audit_key.ts";
import { getSetting, verifyAuditChain } from "../src/server/db.ts";
import { getGatewayMasterKey } from "../src/server/mcp/gateway/credentials.ts";

// getGatewayMasterKey génère et stocke une clé neuve s'il n'en trouve aucune de
// valide (hors production) : on ne l'injecte donc que si une clé valide existe.
const KEY_HEX = /^[0-9a-fA-F]{64}$/;
if (KEY_HEX.test(process.env.BOBY_GATEWAY_KEY ?? "") || KEY_HEX.test(getSetting("gateway.master_key") ?? "")) {
  setAuditKeyResolver(getGatewayMasterKey);
}

const r = verifyAuditChain();

console.log(`=== Audit chain verification ===`);
console.log(`Total events  : ${r.total}`);
console.log(`Hashed ok     : ${r.hashedOk}`);
console.log(`Unhashed      : ${r.unhashed} (legacy ou pré-genesis)`);
console.log(`Breaks        : ${r.breaks}`);

if (!r.ok) {
  const b = r.firstBreak;
  if (b) console.error(`\nPremière rupture : id=${b.id} ts=${b.ts} kind=${b.kind} — ${b.reason}`);
  console.error(`FAIL: ${r.breaks} chain integrity violation(s) detected.`);
  process.exit(1);
}
console.log(`\nOK: audit chain integrity verified.`);
process.exit(0);
