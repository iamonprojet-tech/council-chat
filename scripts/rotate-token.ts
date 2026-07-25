#!/usr/bin/env node
// Rotation locale du token maître — la seule issue quand il a expiré.
//
// Pourquoi ce script existe (incident 25-juillet-2026) :
// AH2 refuse le login dès que le token dépasse TOKEN_MAX_AGE_DAYS, et le
// message d'erreur renvoyait vers `npm run rotate-token` — qui n'existait pas —
// ou vers POST /api/auth/rotate, qui exige une session… qu'on ne peut plus
// obtenir puisque le login est refusé. Impasse complète : Bibi s'est retrouvée
// enfermée hors de son propre cockpit, sans issue documentée.
//
// La rotation reste volontairement LOCALE : ouvrir /api/auth/rotate au public
// donnerait à n'importe qui sur Internet le pouvoir d'invalider le token
// maître. Exiger un accès au serveur est la bonne barrière pour cette action.

import { getAuthTokenAgeDays, rotateAuthToken, TOKEN_MAX_AGE_DAYS } from "../src/server/auth.ts";

const ageBefore = getAuthTokenAgeDays();
if (ageBefore !== null) {
  const etat = ageBefore > TOKEN_MAX_AGE_DAYS ? "EXPIRÉ" : "encore valide";
  console.log(`[rotate-token] Token actuel : ${ageBefore.toFixed(1)} j (${etat}, seuil ${TOKEN_MAX_AGE_DAYS} j).`);
} else {
  console.log("[rotate-token] Aucun token daté trouvé — on en génère un.");
}

const token = rotateAuthToken();

console.log("");
console.log("[rotate-token] Nouveau token (copie-le maintenant, il ne sera pas réaffiché) :");
console.log("");
console.log(`    ${token}`);
console.log("");
console.log("[rotate-token] L'ancien token est révoqué. Le serveur relit le secret à");
console.log("[rotate-token] chaque vérification : aucun redémarrage n'est nécessaire.");
