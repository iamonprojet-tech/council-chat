// Smoke offline du module Telegram. Aucun appel réseau — vérifie les
// helpers purs et la persistance SQLite des approvals.
//
// Lancer : node --experimental-strip-types src/server/telegram/smoke.ts
// (ou via npm run telegram:smoke)
//
// Notes :
//  - Réutilise la DB principale data/council.sqlite par convenience ;
//    les rows insérées portent un préfixe `smoke:` dans le subject pour
//    être nettoyables facilement si besoin.

import { _resetAllowedChatIds, getAllowedChatIds, isChatAllowed, loadAllowedChatIds, loadAllowedUserIds, isApprovalActorAllowed } from "./auth.ts";
import { _escapeMdForTest } from "./notify.ts";
import { createApproval, decideApproval, getApproval, listRecentApprovals } from "./approvals.ts";

let pass = 0;
let fail = 0;

function assert(cond: boolean, label: string): void {
  if (cond) {
    pass++;
    console.log(`  ✓ ${label}`);
  } else {
    fail++;
    console.error(`  ✗ ${label}`);
  }
}

function section(title: string): void {
  console.log(`\n[${title}]`);
}

// ---------------------------------------------------------------------------
section("auth.loadAllowedChatIds");
{
  _resetAllowedChatIds();
  const set = loadAllowedChatIds({ TELEGRAM_ALLOWED_CHAT_IDS: "" });
  assert(set.size === 0, "vide → set vide");
}
{
  _resetAllowedChatIds();
  const set = loadAllowedChatIds({ TELEGRAM_ALLOWED_CHAT_IDS: "123, 456 , 789" });
  assert(set.size === 3 && set.has(123) && set.has(456) && set.has(789), "CSV trois IDs");
}
{
  _resetAllowedChatIds();
  loadAllowedChatIds({ TELEGRAM_ALLOWED_CHAT_IDS: "42" });
  assert(isChatAllowed(42, "test") === true, "42 whitelisté → autorisé");
  assert(isChatAllowed(999, "test") === false, "999 absent → refusé");
}
{
  _resetAllowedChatIds();
  loadAllowedChatIds({ TELEGRAM_ALLOWED_CHAT_IDS: "abc,12, ,xy z,77" });
  const set = getAllowedChatIds();
  assert(set.size === 2 && set.has(12) && set.has(77), "ignore tokens non-numériques");
}

// ---------------------------------------------------------------------------
section("notify.escapeMd (MarkdownV2)");
{
  assert(_escapeMdForTest("hello") === "hello", "ASCII pur : pas d'escape");
  assert(_escapeMdForTest("a.b") === "a\\.b", "point escaped");
  assert(_escapeMdForTest("a_b*c") === "a\\_b\\*c", "souligné + astérisque");
  assert(_escapeMdForTest("(test)") === "\\(test\\)", "parenthèses");
  assert(_escapeMdForTest("a\\b") === "a\\\\b", "antislash literal");
}

// ---------------------------------------------------------------------------
section("approvals : CRUD + atomic transitions");
{
  const a = createApproval({ kind: "smoke", subject: "smoke: test create" });
  assert(a.status === "pending", "créé en pending");
  assert(a.id.length >= 8, "id court non vide");
  const fetched = getApproval(a.id);
  assert(fetched !== null && fetched.id === a.id, "fetch par id");

  const ok1 = decideApproval(a.id, "approve", { actor: "smoke:1" });
  assert(ok1 === true, "1ère décision : OK");
  const ok2 = decideApproval(a.id, "reject", { actor: "smoke:2" });
  assert(ok2 === false, "2e décision : refusée (déjà décidée)");

  const after = getApproval(a.id);
  assert(after?.status === "approved", "status final = approved (1ère décision gagne)");
  assert(after?.decided_by === "smoke:1", "decided_by = 1er acteur");
}

{
  const a = createApproval({ kind: "smoke", subject: "smoke: test reject" });
  assert(decideApproval(a.id, "reject", { actor: "smoke" }), "reject OK");
  assert(getApproval(a.id)?.status === "rejected", "status rejected");
}

{
  const a = createApproval({ kind: "smoke", subject: "smoke: test defer" });
  assert(decideApproval(a.id, "defer", { actor: "smoke" }), "defer OK");
  assert(getApproval(a.id)?.status === "deferred", "status deferred");
}

{
  // listRecentApprovals doit voir nos rows smoke.
  const recent = listRecentApprovals({ limit: 100 });
  const ours = recent.filter((r) => r.kind === "smoke");
  assert(ours.length >= 3, `≥3 approvals smoke listées (vu ${ours.length})`);
}

// ---------------------------------------------------------------------------
section("auth.isApprovalActorAllowed (fix audit : authz user sur callbacks)");
{
  _resetAllowedChatIds();
  // Sans TELEGRAM_ALLOWED_USER_IDS : seuls les chats PRIVÉS sont autorisés.
  loadAllowedUserIds({ TELEGRAM_ALLOWED_USER_IDS: "" });
  assert(isApprovalActorAllowed({ chatType: "private", userId: 7, chatId: 7 }) === true, "chat privé → autorisé");
  assert(isApprovalActorAllowed({ chatType: "group", userId: 7, chatId: -100 }) === false, "groupe sans allowlist user → refusé");
  assert(isApprovalActorAllowed({ chatType: "supergroup", userId: 7, chatId: -100 }) === false, "supergroup → refusé");
}
{
  _resetAllowedChatIds();
  // Avec allowlist user : seul l'utilisateur listé décide, même en groupe.
  loadAllowedUserIds({ TELEGRAM_ALLOWED_USER_IDS: "42" });
  assert(isApprovalActorAllowed({ chatType: "group", userId: 42, chatId: -100 }) === true, "user 42 listé → autorisé en groupe");
  assert(isApprovalActorAllowed({ chatType: "group", userId: 99, chatId: -100 }) === false, "user 99 absent → refusé");
  assert(isApprovalActorAllowed({ chatType: "private", userId: 99, chatId: 99 }) === false, "user 99 absent → refusé même en privé");
}

// ---------------------------------------------------------------------------
console.log(`\n=== ${pass} pass / ${fail} fail ===\n`);
process.exit(fail === 0 ? 0 : 1);
