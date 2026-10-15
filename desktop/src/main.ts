// boby pour Mac : processus principal Electron.
// Ouvre le boby choisi (en ligne ou sur ce Mac) dans une fenêtre native durcie,
// et ajoute ce que le navigateur ne sait pas faire : badge du Dock, icône dans
// la barre des menus, notifications natives, raccourci global « Nouvelle demande ».
// Aucune API n'est exposée à la page boby : elle tourne comme dans un navigateur.

import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, Notification, protocol, screen, session, shell, systemPreferences, Tray, type MenuItemConstructorOptions, type WebContents } from "electron";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isPage, PAGE_ORIGIN, pageUrl, resolvePage } from "./pages.ts";
import { badgeText, freshItems, parseDay, type Inbox } from "./inbox.ts";
import { navigationAllowed, permissionAllowed, windowOpenDecision } from "./policy.ts";
import { acceleratorFromKey, parseSettings, QUICK_ENTRY_SHORTCUT, quickEntryBounds, quickEntryText, registerQuickEntry, shortcutLabel, type AppSettings } from "./quick-entry.ts";
import { ensureLocalServer, installLocalCageTool, localCageState, logFile, ownsServer, prepareLocalCage, stopLocalServer } from "./server-host.ts";
import { parseTargetConfig, serializeTargetConfig, TARGETS, type Target } from "./target.ts";
import { MIN_HEIGHT, MIN_WIDTH, sanitizeWindowState, windowOptions } from "./window-state.ts";

const ROOT = join(__dirname, "..");
const PAGES = join(ROOT, "pages");
const PRELOAD = join(__dirname, "preload.cjs");
// Fond des fenêtres avant le premier rendu : celui des pages, clair ou sombre comme le système.
const background = (): string => (nativeTheme.shouldUseDarkColors ? "#191714" : "#FAF8F4");
const POLL_MS = 30_000;

let target: Target | null = null;
let mainWindow: BrowserWindow | null = null;
let chooserWindow: BrowserWindow | null = null;
let settingsWindow: BrowserWindow | null = null;
let quickWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let inbox: Inbox | null = null;
let seen: Set<string> | null = null;
let shortcutOk = false;
let settings: AppSettings = parseSettings(null);

protocol.registerSchemesAsPrivileged([{ scheme: "boby", privileges: { standard: true, secure: true } }]);

function servePages(): void {
  protocol.handle("boby", async (req) => {
    const page = resolvePage(PAGES, req.url);
    if (!page) return new Response("", { status: 404 });
    try {
      return new Response(await readFile(page.file), { headers: { "content-type": page.type } });
    } catch {
      return new Response("", { status: 404 });
    }
  });
}

const userFile = (name: string): string => join(app.getPath("userData"), name);

function readJson(name: string): unknown {
  try {
    return JSON.parse(readFileSync(userFile(name), "utf8"));
  } catch {
    return null;
  }
}

function writeUserFile(name: string, text: string): void {
  mkdirSync(app.getPath("userData"), { recursive: true });
  writeFileSync(userFile(name), text, { mode: 0o600 });
}

// --- Fenêtre principale ---------------------------------------------------

function hardenContents(wc: WebContents): void {
  wc.setWindowOpenHandler((details) => {
    const opener = wc.focusedFrame?.origin ?? null;
    const d = windowOpenDecision(target?.origin ?? "", opener, details.url);
    if (d.openExternally) void shell.openExternal(d.openExternally);
    return { action: d.action };
  });
  const guard = (event: Electron.Event, url: string): void => {
    if (target && navigationAllowed(target.origin, url)) return;
    event.preventDefault();
    const d = windowOpenDecision(target?.origin ?? "", wc.mainFrame.origin, url);
    if (d.openExternally) void shell.openExternal(d.openExternally);
  };
  wc.on("will-navigate", guard);
  wc.on("will-redirect", guard);
  wc.on("will-attach-webview", (event) => event.preventDefault());
}

function hardenSession(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const types = "mediaTypes" in details && details.mediaTypes ? details.mediaTypes : [];
    const ok = target !== null && permissionAllowed(target.origin, details.requestingUrl, permission, types);
    if (ok && permission === "media") void systemPreferences.askForMediaAccess("microphone").then(callback);
    else callback(ok);
  });
  ses.setPermissionCheckHandler((_wc, permission, origin, details) =>
    target !== null && permissionAllowed(target.origin, origin, permission, details.mediaType ? [details.mediaType] : []));
}

// Barre de titre intégrée : les feux macOS flottent sur la page ; on réserve leur place
// et on rend déplaçables la barre d'outils et le haut de la barre latérale (jamais leurs
// boutons). shortcut: suit les classes de l'interface (v2-side__top, bclaude__top,
// login-cl) ; si elles changent, la fenêtre se déplace encore par ses bords mais plus par le haut.
const TITLEBAR_CSS = `
.v2-side__top, .bclaude__brand { padding-left: 76px !important; -webkit-app-region: drag; }
.bclaude__top, .login-cl { -webkit-app-region: drag; }
:is(.bclaude__top, .login-cl, .v2-side__top) :is(button, a, input, select, textarea, label, [role="button"], [tabindex]) { -webkit-app-region: no-drag; }
`;

function createMainWindow(): BrowserWindow {
  const state = sanitizeWindowState(readJson("window-state.json"));
  const win = new BrowserWindow({
    ...windowOptions(state, screen.getAllDisplays().map((d) => d.workArea)),
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    title: "boby",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 18 },
    backgroundColor: background(),
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: true },
  });
  if (state?.isMaximized) win.maximize();
  hardenContents(win.webContents);
  win.webContents.on("did-finish-load", () => {
    if (target && navigationAllowed(target.origin, win.webContents.getURL())) void win.webContents.insertCSS(TITLEBAR_CSS);
  });
  win.webContents.on("did-fail-load", (_e, code, _desc, url, isMainFrame) => {
    // -3 = navigation annulée (rechargement rapide) : pas une panne.
    if (isMainFrame && code !== -3 && target && navigationAllowed(target.origin, url)) showStatus(win, "injoignable");
  });
  win.once("ready-to-show", () => win.show());
  // Actions de la page d'état (liens boby://app/do/…) : la page n'a aucune autre API.
  win.webContents.on("will-navigate", (event, url) => {
    if (!win.webContents.getURL().startsWith(PAGE_ORIGIN) || !url.startsWith(`${PAGE_ORIGIN}/do/`)) return;
    event.preventDefault();
    const action = url.slice(`${PAGE_ORIGIN}/do/`.length);
    if (action === "retry") openTarget();
    else if (action === "log") shell.showItemInFolder(logFile());
    else if (action === "choose") showSettings();
  });
  win.on("focus", () => void refreshInbox());
  const save = (): void => {
    const b = win.getNormalBounds();
    writeUserFile("window-state.json", JSON.stringify({ ...b, isMaximized: win.isMaximized() }));
  };
  win.on("close", save);
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });
  return win;
}

function showStatus(win: BrowserWindow, etat: "demarrage" | "injoignable"): void {
  if (target) void win.loadURL(pageUrl("offline.html", { etat, cible: target.id }));
}

/** Abandon du serveur local : prévenir la fenêtre principale du moment (elle a pu être fermée puis rouverte). */
function serverGaveUp(): void {
  if (mainWindow && !mainWindow.isDestroyed() && target?.id === "local") showStatus(mainWindow, "injoignable");
}

function openTarget(): void {
  if (!target) return showChooser();
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createMainWindow();
  const win = mainWindow;
  if (target.id !== "local") return void win.loadURL(`${target.origin}/`);
  // boby sur ce Mac : démarré par l'app s'il ne répond pas déjà.
  showStatus(win, "demarrage");
  void ensureLocalServer(serverGaveUp).then((ok) => {
    if (win.isDestroyed() || target?.id !== "local") return;
    if (ok) void win.loadURL(`${target.origin}/`);
    else showStatus(win, "injoignable");
  });
}

function showMain(): BrowserWindow | null {
  if (!target) {
    showChooser();
    return null;
  }
  if (!mainWindow || mainWindow.isDestroyed()) openTarget();
  const win = mainWindow;
  if (!win) return null;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  return win;
}

/** Page chargée et sur l'origine boby (pas la page « injoignable »). */
async function bobyPage(win: BrowserWindow): Promise<WebContents | null> {
  const wc = win.webContents;
  if (wc.isLoading()) await new Promise<void>((resolve) => wc.once("did-stop-loading", () => resolve()));
  return target && navigationAllowed(target.origin, wc.getURL()) ? wc : null;
}

/**
 * Lien direct de l'interface web (`?nav=inbox`, `?nav=new`), par history.pushState + popstate :
 * la page boby n'est pas rechargée. `null` si la fenêtre n'affiche pas boby (démarrage, panne).
 */
async function goTo(win: BrowserWindow, nav: "inbox" | "new"): Promise<WebContents | null> {
  const wc = await bobyPage(win);
  await wc?.executeJavaScript(`history.pushState(history.state, "", "/?nav=${nav}"); dispatchEvent(new PopStateEvent("popstate"));`);
  return wc;
}

async function openInbox(): Promise<void> {
  const win = showMain();
  if (win) await goTo(win, "inbox");
}

/** La création de la conversation (POST /api/conversations) a abouti dans la page boby. */
function conversationCreated(wc: WebContents, origin: string, timeoutMs: number): Promise<boolean> {
  const ses = wc.session;
  return new Promise((resolve) => {
    const done = (ok: boolean): void => {
      clearTimeout(timer);
      ses.webRequest.onCompleted(null);
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    ses.webRequest.onCompleted({ urls: [`${origin}/api/conversations`] }, (d) => {
      if (d.method === "POST" && d.webContentsId === wc.id) done(d.statusCode === 200);
    });
  });
}

/**
 * Envoie la demande dans une nouvelle conversation, fenêtre boby laissée en arrière-plan :
 * « envoyée » si le composer s'est vidé, « a-confirmer » s'il la garde (aucune IA choisie,
 * confirmation de coût… : la fenêtre boby passe alors devant), « echec » si elle n'a pas pu
 * partir (le texte reste dans Nouvelle demande).
 */
async function sendRequest(text: string): Promise<"envoyee" | "a-confirmer" | "echec"> {
  if (!target) return "echec";
  if (!mainWindow || mainWindow.isDestroyed()) openTarget();
  const win = mainWindow;
  if (!win) return "echec";
  if (!win.isVisible()) win.showInactive();
  const page = await bobyPage(win);
  if (!page) return "echec";
  const created = conversationCreated(page, target.origin, 8000);
  // Le composer courant perd le focus d'abord : seul celui de la nouvelle conversation peut le reprendre.
  await page.executeJavaScript("document.activeElement?.blur()");
  const wc = await goTo(win, "new");
  if (!wc || !(await created)) return "echec";
  const ready = await wc.executeJavaScript(`new Promise((resolve) => {
    const t0 = Date.now();
    const poll = () => {
      const el = document.activeElement;
      if (el instanceof HTMLTextAreaElement && el.value === "") {
        el.dataset.bobyDemande = "1";
        return resolve(true);
      }
      if (Date.now() - t0 > 4000) return resolve(false);
      setTimeout(poll, 50);
    };
    poll();
  })`);
  if (!ready) return "echec";
  // Saisie et Entrée envoyées dans la page elle-même : la fenêtre boby reste derrière, sans focus
  // (sendInputEvent exigerait une fenêtre au premier plan).
  await wc.executeJavaScript(`(() => {
    const el = document.querySelector("textarea[data-boby-demande]");
    if (!el) return;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, ${JSON.stringify(text)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
  })()`);
  // Envoyée = le composer où la demande a été tapée s'est vidé (ou a disparu avec l'envoi) ; un
  // dialogue de confirmation qui prend le focus laisse le texte en place.
  const emptied = await wc.executeJavaScript(`new Promise((resolve) => {
    const el = document.querySelector("textarea[data-boby-demande]");
    const t0 = Date.now();
    const poll = () => {
      if (!el || !el.isConnected || el.value === "") return resolve(true);
      if (Date.now() - t0 > 1500) return resolve(false);
      setTimeout(poll, 50);
    };
    poll();
  }).finally(() => document.querySelector("textarea[data-boby-demande]")?.removeAttribute("data-boby-demande"))`);
  if (emptied) return "envoyee";
  showMain();
  return "a-confirmer";
}

// --- Pages locales (choix de la cible, saisie rapide) ---------------------

function localWindow(file: string, opts: Electron.BrowserWindowConstructorOptions, showWhenReady = true): BrowserWindow {
  const win = new BrowserWindow({
    ...opts,
    backgroundColor: opts.backgroundColor ?? background(),
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: PRELOAD },
  });
  hardenContents(win.webContents);
  if (showWhenReady) win.once("ready-to-show", () => win.show());
  void win.loadURL(pageUrl(file));
  return win;
}

function showChooser(): void {
  if (chooserWindow && !chooserWindow.isDestroyed()) return chooserWindow.focus();
  chooserWindow = localWindow("choose.html", { width: 560, height: 420, resizable: false, fullscreenable: false, titleBarStyle: "hiddenInset", trafficLightPosition: { x: 16, y: 18 }, title: "Bienvenue dans boby" });
  chooserWindow.on("closed", () => (chooserWindow = null));
}

function toggleQuickEntry(): void {
  if (quickWindow && !quickWindow.isDestroyed() && quickWindow.isVisible()) return quickWindow.hide();
  showQuickEntry();
}

/** Créée cachée au lancement : elle apparaît alors sans attendre de chargement. */
function createQuickWindow(): BrowserWindow {
  const win = localWindow("quick.html", {
    frame: false, resizable: false, movable: false, alwaysOnTop: true, skipTaskbar: true, fullscreenable: false,
    roundedCorners: true, hasShadow: true, backgroundColor: nativeTheme.shouldUseDarkColors ? "#221F1C" : "#FFFFFF",
  }, false);
  win.on("blur", () => win.hide());
  return win;
}

/** IA prêtes du boby courant (GET /api/connectors), pour Nouvelle demande ; `null` si boby ne répond pas. */
async function readyTeam(): Promise<{ ready: string[] } | null> {
  if (!target) return null;
  try {
    const r = await session.defaultSession.fetch(`${target.origin}/api/connectors`, { credentials: "include", signal: AbortSignal.timeout(5000) });
    if (!r.ok) return null;
    const { connectors } = (await r.json()) as { connectors?: { displayName?: unknown; enabled?: unknown; request_ready?: unknown }[] };
    return { ready: (connectors ?? []).filter((c) => c.enabled === true && c.request_ready === true && typeof c.displayName === "string").map((c) => c.displayName as string) };
  } catch {
    return null;
  }
}

function showQuickEntry(): void {
  if (!quickWindow || quickWindow.isDestroyed()) quickWindow = createQuickWindow();
  quickWindow.setBounds(quickEntryBounds(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea));
  quickWindow.show();
  quickWindow.focus();
}

/** Seules nos pages locales (boby://app/…) parlent au processus principal. */
function fromLocalPage(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent, page: string): boolean {
  return isPage(event.senderFrame?.url ?? "", page);
}

// Une seule installation ou préparation à la fois : un second clic (Réglages rouverts) attend la
// première. Quitter l'app l'interrompt (sous-processus tués) et attend sa fin.
let cageWork: Promise<boolean> | null = null;
let cageAbort: AbortController | null = null;
function once(work: (signal: AbortSignal) => Promise<boolean>): Promise<boolean> {
  if (!cageWork) {
    const abort = new AbortController();
    cageAbort = abort;
    cageWork = work(abort.signal).finally(() => {
      cageWork = null;
      cageAbort = null;
    });
  }
  return cageWork;
}

/** Change de boby (choix au premier lancement ou Réglages) ; faux si l'identifiant est inconnu. */
function applyTarget(id: unknown): boolean {
  const next = parseTargetConfig({ target: id });
  if (!next) return false;
  const changed = next.id !== target?.id;
  target = next;
  writeUserFile("target.json", serializeTargetConfig(next));
  if (changed) {
    inbox = null;
    seen = null;
    updateCounters();
  }
  if (changed && next.id !== "local") void stopLocalServer();
  if (changed || !mainWindow) openTarget();
  return true;
}

async function settingsPayload(): Promise<Record<string, unknown>> {
  return {
    target: target?.id ?? null,
    shortcut: settings.shortcut,
    shortcutLabel: shortcutLabel(settings.shortcut),
    shortcutIsDefault: settings.shortcut === QUICK_ENTRY_SHORTCUT,
    shortcutError: shortcutOk ? null : takenMessage(settings.shortcut),
    notifications: settings.notifications,
    openAtLogin: app.isPackaged && app.getLoginItemSettings().openAtLogin,
    cage: target?.id === "local" ? await localCageState() : null,
  };
}

const saveSettings = (): void => writeUserFile("settings.json", `${JSON.stringify(settings)}\n`);
const takenMessage = (acc: string): string => `${shortcutLabel(acc)} est déjà pris par une autre app ou par macOS. Choisissez un autre raccourci.`;

/** Nouveau raccourci (touches tapées, ou `null` pour le défaut) ; message d'erreur, ou `null` s'il est actif. */
function changeShortcut(keys: unknown): string | null {
  const k = keys as Parameters<typeof acceleratorFromKey>[0] | null;
  const acc = keys === null ? QUICK_ENTRY_SHORTCUT
    : k && typeof k === "object" && typeof k.code === "string" ? acceleratorFromKey({ code: k.code, layoutKey: typeof k.layoutKey === "string" ? k.layoutKey : undefined, ctrlKey: k.ctrlKey === true, altKey: k.altKey === true, shiftKey: k.shiftKey === true, metaKey: k.metaKey === true })
    : null;
  if (!acc) return "Ce raccourci n'est pas utilisable : ⌃, ⌥ ou ⌘, avec une lettre, un chiffre, une touche F ou Espace.";
  if (acc === settings.shortcut && shortcutOk) return null;
  if (shortcutOk) globalShortcut.unregister(settings.shortcut);
  if (!registerQuickEntry(globalShortcut, acc, toggleQuickEntry)) {
    shortcutOk = registerQuickEntry(globalShortcut, settings.shortcut, toggleQuickEntry);
    return takenMessage(acc);
  }
  settings = { ...settings, shortcut: acc };
  shortcutOk = true;
  saveSettings();
  refreshMenus();
  return null;
}

function showSettings(): void {
  if (settingsWindow && !settingsWindow.isDestroyed()) return settingsWindow.focus();
  settingsWindow = localWindow("settings.html", {
    width: 600, height: 580, resizable: false, minimizable: false, fullscreenable: false,
    titleBarStyle: "hiddenInset", trafficLightPosition: { x: 16, y: 18 }, title: "Réglages",
  });
  settingsWindow.on("closed", () => (settingsWindow = null));
}

function wireIpc(): void {
  ipcMain.handle("boby:targets", (e) => (fromLocalPage(e, "choose.html") ? { current: target?.id ?? null, targets: Object.values(TARGETS) } : null));
  ipcMain.on("boby:choose", (e, id: unknown) => {
    if (!fromLocalPage(e, "choose.html")) return;
    if (!applyTarget(id)) return;
    chooserWindow?.close();
    showMain();
  });
  ipcMain.handle("boby:settings", (e) => (fromLocalPage(e, "settings.html") ? settingsPayload() : null));
  ipcMain.handle("boby:set-target", (e, id: unknown) => {
    if (!fromLocalPage(e, "settings.html")) return null;
    applyTarget(id);
    return settingsPayload();
  });
  ipcMain.handle("boby:set-shortcut", async (e, keys: unknown) => {
    if (!fromLocalPage(e, "settings.html")) return null;
    const error = changeShortcut(keys);
    return { settings: await settingsPayload(), error };
  });
  ipcMain.handle("boby:set-notifications", (e, on: unknown) => {
    if (!fromLocalPage(e, "settings.html")) return null;
    settings = { ...settings, notifications: on === true };
    saveSettings();
    updateCounters();
    return settingsPayload();
  });
  ipcMain.handle("boby:set-open-at-login", (e, on: unknown) => {
    if (!fromLocalPage(e, "settings.html")) return null;
    // En développement, l'app serait l'exécutable Electron nu : jamais inscrit à l'ouverture de session.
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: on === true });
    return settingsPayload();
  });
  ipcMain.handle("boby:install-tools", async (e) => {
    if (!fromLocalPage(e, "settings.html")) return null;
    const ok = await once(installLocalCageTool);
    return { ...(await settingsPayload()), ...(ok ? {} : { cage: "echec-installation" }) };
  });
  ipcMain.handle("boby:prepare-cage", async (e) => {
    if (!fromLocalPage(e, "settings.html")) return null;
    const ok = await once(prepareLocalCage);
    // Le serveur prend la cage à son démarrage : on le relance s'il tourne déjà.
    if (ok && target?.id === "local") {
      await stopLocalServer();
      openTarget();
    }
    return { ...(await settingsPayload()), ...(ok ? {} : { cage: "echec" }) };
  });
  ipcMain.handle("boby:quick-submit", async (e, raw: unknown) => {
    if (!fromLocalPage(e, "quick.html")) return "echec";
    const text = quickEntryText(raw);
    if (!text) return "echec";
    // Échec : la saisie garde son texte, rien n'est perdu.
    return sendRequest(text);
  });
  ipcMain.handle("boby:quick-info", (e) => (fromLocalPage(e, "quick.html") ? readyTeam() : null));
  ipcMain.on("boby:quick-open", (e) => {
    if (!fromLocalPage(e, "quick.html")) return;
    quickWindow?.hide();
    showMain();
  });
  ipcMain.on("boby:quick-close", (e) => {
    if (fromLocalPage(e, "quick.html")) quickWindow?.hide();
  });
}

// --- À valider : badge, barre des menus, notifications --------------------

async function refreshInbox(): Promise<void> {
  if (!target) return;
  const origin = target.origin;
  let next: Inbox | null = null;
  let loggedOut = false;
  try {
    const r = await session.defaultSession.fetch(`${origin}/api/day`, { credentials: "include", signal: AbortSignal.timeout(10_000) });
    loggedOut = r.status === 401;
    next = loggedOut ? { total: 0, items: [] } : r.ok ? parseDay(await r.json()) : null;
  } catch {
    next = null;
  }
  if (!next || target?.origin !== origin) return;
  for (const item of freshItems(seen, next.items).slice(0, 3)) notify(item.title);
  // Déconnecté : aucune référence, sinon les demandes déjà là passeraient pour nouvelles à la connexion.
  seen = loggedOut ? null : new Set(next.items.map((i) => i.id));
  inbox = next;
  updateCounters();
}

function notify(title: string): void {
  if (!settings.notifications || !Notification.isSupported()) return;
  const n = new Notification({ title: "Une IA demande votre accord", body: title, silent: false });
  n.on("click", () => void openInbox());
  n.show();
}

function updateCounters(): void {
  const total = inbox?.total ?? 0;
  app.dock?.setBadge(settings.notifications ? badgeText(total) : "");
  if (tray) {
    tray.setTitle(total > 0 ? ` ${badgeText(total)}` : "");
    tray.setToolTip(total > 0 ? `boby : ${total} à valider` : "boby");
    tray.setContextMenu(trayMenu(total));
  }
}

function trayMenu(total: number): Menu {
  return Menu.buildFromTemplate([
    { label: total > 0 ? `À valider (${total})` : "À valider", click: () => void openInbox() },
    { label: "Nouvelle demande…", accelerator: shortcutOk ? settings.shortcut : undefined, click: toggleQuickEntry },
    { type: "separator" },
    { label: "Ouvrir boby", click: () => showMain() },
    { label: "Réglages…", click: showSettings },
    { type: "separator" },
    { label: "Quitter boby", role: "quit" },
  ]);
}

// --- Menus ----------------------------------------------------------------

function refreshMenus(): void {
  Menu.setApplicationMenu(appMenu());
  updateCounters();
}

function appMenu(): Menu {
  const dev = !app.isPackaged;
  const template: MenuItemConstructorOptions[] = [
    {
      label: "boby",
      submenu: [
        { label: "À propos de boby", role: "about" },
        { type: "separator" },
        { label: "Nouvelle demande…", accelerator: shortcutOk ? settings.shortcut : undefined, click: toggleQuickEntry },
        { label: "À valider", click: () => void openInbox() },
        { label: "Réglages…", accelerator: "Command+,", click: showSettings },
        { type: "separator" },
        { label: "Services", role: "services" },
        { type: "separator" },
        { label: "Masquer boby", role: "hide" },
        { label: "Masquer les autres", role: "hideOthers" },
        { label: "Tout afficher", role: "unhide" },
        { type: "separator" },
        { label: "Quitter boby", role: "quit" },
      ],
    },
    {
      label: "Édition",
      submenu: [
        { label: "Annuler", role: "undo" },
        { label: "Rétablir", role: "redo" },
        { type: "separator" },
        { label: "Couper", role: "cut" },
        { label: "Copier", role: "copy" },
        { label: "Coller", role: "paste" },
        { label: "Coller et conserver le style", role: "pasteAndMatchStyle" },
        { label: "Supprimer", role: "delete" },
        { label: "Tout sélectionner", role: "selectAll" },
      ],
    },
    {
      label: "Affichage",
      submenu: [
        { label: "Recharger", role: "reload" },
        ...(dev ? [{ label: "Outils de développement", role: "toggleDevTools" } as const] : []),
        { type: "separator" },
        { label: "Taille réelle", role: "resetZoom" },
        { label: "Zoom avant", role: "zoomIn" },
        { label: "Zoom arrière", role: "zoomOut" },
        { type: "separator" },
        { label: "Plein écran", role: "togglefullscreen" },
      ],
    },
    {
      label: "Fenêtre",
      role: "windowMenu",
      submenu: [
        { label: "Réduire", role: "minimize" },
        { label: "Zoom", role: "zoom" },
        { label: "Fermer", role: "close" },
        { type: "separator" },
        { label: "boby", click: () => showMain() },
        { label: "Tout ramener au premier plan", role: "front" },
      ],
    },
    {
      label: "Aide",
      role: "help",
      submenu: [
        { label: "Ouvrir boby dans le navigateur", click: () => target && void shell.openExternal(`${target.origin}/`) },
        { label: "Afficher le journal du serveur boby", click: () => shell.showItemInFolder(logFile()) },
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

// --- Démarrage --------------------------------------------------------------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setName("boby");
  app.on("second-instance", () => showMain());
  app.on("activate", () => showMain());
  // Fenêtres fermées : l'app reste dans la barre des menus (compteur, notifications), comme Mail.
  app.on("window-all-closed", () => {});
  app.on("will-quit", () => globalShortcut.unregisterAll());
  // Le serveur démarré par l'app s'arrête proprement avec elle (jamais un serveur lancé à la main).
  let quit: "non" | "arret" | "fait" = "non";
  app.on("before-quit", (e) => {
    if (quit === "fait" || (quit === "non" && !ownsServer() && !cageWork)) return;
    // Toute demande de fermeture attend la fin de l'arrêt, sinon le SIGKILL de secours partirait avec l'app.
    e.preventDefault();
    if (quit === "arret") return;
    quit = "arret";
    cageAbort?.abort();
    void Promise.allSettled([cageWork, stopLocalServer()]).finally(() => {
      quit = "fait";
      app.quit();
    });
  });
  void app.whenReady().then(() => {
    target = parseTargetConfig(readJson("target.json"));
    servePages();
    hardenSession();
    wireIpc();
    settings = parseSettings(readJson("settings.json"));
    shortcutOk = registerQuickEntry(globalShortcut, settings.shortcut, toggleQuickEntry);
    if (!shortcutOk && Notification.isSupported()) {
      const n = new Notification({ title: "Raccourci indisponible", body: takenMessage(settings.shortcut) });
      n.on("click", showSettings);
      n.show();
    }
    Menu.setApplicationMenu(appMenu());
    const icon = nativeImage.createFromPath(join(ROOT, "assets", "trayTemplate.png"));
    icon.setTemplateImage(true);
    tray = new Tray(icon);
    quickWindow = createQuickWindow();
    updateCounters();
    // Lancé à l'ouverture de session : boby attend dans la barre des menus, sans fenêtre.
    const atLogin = app.isPackaged && app.getLoginItemSettings().wasOpenedAtLogin === true;
    if (!target) showChooser();
    else if (!atLogin) openTarget();
    else if (target.id === "local") void ensureLocalServer(serverGaveUp);
    void refreshInbox();
    setInterval(() => void refreshInbox(), POLL_MS);
  });
}
