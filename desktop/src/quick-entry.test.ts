import { strict as assert } from "node:assert";
import { test } from "node:test";
import { acceleratorFromKey, askReply, isAccelerator, parseSettings, QUICK_ENTRY_HEIGHT, QUICK_ENTRY_SHORTCUT, QUICK_ENTRY_WIDTH, quickEntryBounds, quickEntryText, registerQuickEntry, requestReceived, shortcutLabel } from "./quick-entry.ts";

test("raccourci déjà pris : signalé, jamais réenregistré", () => {
  const calls: string[] = [];
  const free = { isRegistered: () => false, register: (a: string) => (calls.push(a), true) };
  assert.equal(registerQuickEntry(free, "Alt+Space", () => {}), true);
  assert.equal(registerQuickEntry({ isRegistered: () => true, register: () => true }, "Alt+Space", () => {}), false);
  assert.equal(registerQuickEntry({ isRegistered: () => false, register: () => false }, "Alt+Space", () => {}), false);
  assert.equal(registerQuickEntry({ isRegistered: () => false, register: () => { throw new Error("x"); } }, "Alt+Space", () => {}), false);
  assert.deepEqual(calls, ["Alt+Space"]);
});

test("fenêtre centrée, dans l'écran", () => {
  assert.deepEqual(quickEntryBounds({ x: 0, y: 0, width: 1440, height: 900 }), { x: 380, y: 198, width: QUICK_ENTRY_WIDTH, height: QUICK_ENTRY_HEIGHT });
  const small = quickEntryBounds({ x: 100, y: 0, width: 500, height: 60 });
  assert.deepEqual(small, { x: 100, y: 0, width: 500, height: 60 });
});

test("texte envoyé : nettoyé, vide ou démesuré refusé", () => {
  assert.equal(quickEntryText("  Bonjour  "), "Bonjour");
  assert.equal(quickEntryText("x".repeat(16_000))?.length, 16_000);
  for (const raw of ["   ", 42, null, "x".repeat(16_001)]) assert.equal(quickEntryText(raw), null, "au-delà, le serveur la rejetterait");
});

test("défaut ⌃⌥Espace (⌥Espace est l'espace insécable des claviers français)", () => {
  assert.equal(QUICK_ENTRY_SHORTCUT, "Control+Alt+Space");
  assert.equal(shortcutLabel(QUICK_ENTRY_SHORTCUT), "⌃⌥Espace");
  assert.equal(shortcutLabel("Shift+Command+K"), "⇧⌘K");
});

test("raccourci tapé : touche physique, modificateur obligatoire, ordre du Mac", () => {
  const k = (code: string, m: Partial<{ ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }>) =>
    acceleratorFromKey({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...m });
  assert.equal(k("Space", { ctrlKey: true, altKey: true }), "Control+Alt+Space");
  assert.equal(k("KeyB", { metaKey: true, shiftKey: true }), "Shift+Command+B");
  assert.equal(k("Digit1", { altKey: true }), "Alt+1");
  assert.equal(k("ArrowUp", { ctrlKey: true }), "Control+Up");
  assert.equal(k("KeyB", { shiftKey: true }), null, "Maj seule taperait une majuscule");
  assert.equal(k("KeyB", {}), null);
  assert.equal(k("Escape", { metaKey: true }), null);
  assert.equal(k("ControlLeft", { ctrlKey: true }), null, "un modificateur seul n'est pas un raccourci");
  // AZERTY : la touche physique Q porte A ; la rangée des chiffres donne « & », on garde le chiffre.
  assert.equal(acceleratorFromKey({ code: "KeyQ", layoutKey: "a", ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }), "Control+A");
  assert.equal(acceleratorFromKey({ code: "Semicolon", layoutKey: "m", ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }), "Control+M", "AZERTY : M est sur la touche ;");
  assert.equal(acceleratorFromKey({ code: "Digit1", layoutKey: "&", ctrlKey: false, altKey: true, shiftKey: false, metaKey: false }), "Alt+1");
  assert.equal(acceleratorFromKey({ code: "Space", layoutKey: " ", ctrlKey: true, altKey: true, shiftKey: false, metaKey: false }), "Control+Alt+Space");
});

test("accélérateur contrôlé à la frontière IPC, réglages relus avec défauts", () => {
  for (const ok of ["Control+Alt+Space", "Command+B", "Alt+Shift+F12"]) assert.equal(isAccelerator(ok), true, ok);
  for (const bad of ["Space", "Shift+B", "Alt+Control+Space", "Control+Alt+Space+X", "Control+Esc", 42, "CommandOrControl+Q"]) assert.equal(isAccelerator(bad), false, String(bad));
  assert.deepEqual(parseSettings(null), { shortcut: "Control+Alt+Space", notifications: true });
  assert.deepEqual(parseSettings({ shortcut: "Command+B", notifications: false }), { shortcut: "Command+B", notifications: false });
  assert.deepEqual(parseSettings({ shortcut: "--inspect", notifications: "non" }), { shortcut: "Control+Alt+Space", notifications: true });
});

test("réponse de la page boby : conversation et demande partie ou gardée, rien d'autre", () => {
  assert.deepEqual(askReply({ conversationId: "c1", sent: true }), { conversationId: "c1", sent: true, rejected: false });
  assert.deepEqual(askReply({ conversationId: "c1", sent: false, x: 1 }), { conversationId: "c1", sent: false, rejected: false });
  assert.deepEqual(askReply({ conversationId: "c1", sent: false, rejected: true }), { conversationId: "c1", sent: false, rejected: true });
  for (const raw of [null, "sans-reponse", { conversationId: "", sent: true }, { conversationId: "c1" }, { conversationId: 1, sent: true }]) assert.equal(askReply(raw), null, JSON.stringify(raw));
});

test("« Envoyée » seulement si boby a enregistré la demande comme message de Bibi", () => {
  const body = (messages: unknown) => ({ conversation: { id: "c1" }, messages });
  assert.equal(requestReceived(body([{ role: "user", content: "Bonjour" }]), "Bonjour"), true);
  // Conversation créée mais message resté dans la file WebSocket : rien d'enregistré.
  assert.equal(requestReceived(body([]), "Bonjour"), false);
  assert.equal(requestReceived(body([{ role: "assistant", content: "Bonjour" }, { role: "user", content: "Bonjour !" }]), "Bonjour"), false);
  for (const raw of [null, {}, { messages: "x" }, body([null])]) assert.equal(requestReceived(raw, "Bonjour"), false);
});
