// boby pour Mac : processus principal Electron.
// Ouvre le boby choisi (en ligne ou sur ce Mac) dans une fenêtre native durcie,
// et ajoute ce que le navigateur ne sait pas faire : badge du Dock, icône dans
// la barre des menus, notifications natives, raccourci global « Nouvelle demande ».
// Aucune API n'est exposée à la page boby : elle tourne comme dans un navigateur.

import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, Notification, protocol, screen, session, shell, systemPreferences, Tray, type MenuItemConstructorOptions, type WebContents } from "electron";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { badgeText, freshItems, parseDay, type Inbox } from "./inbox.ts";
import { navigationAllowed, permissionAllowed, windowOpenDecision } from "./policy.ts";
import { QUICK_ENTRY_SHORTCUT, quickEntryBounds, quickEntryText, registerQuickEntry } from "./quick-entry.ts";
import { ensureLocalServer, logFile, ownsServer, stopLocalServer } from "./server-host.ts";
import { parseTargetConfig, serializeTargetConfig, TARGETS, type Target } from "./target.ts";
import { MIN_HEIGHT, MIN_WIDTH, sanitizeWindowState, windowOptions } from "./window-state.ts";

const ROOT = join(__dirname, "..");
const PAGES = join(ROOT, "pages");
const PRELOAD = join(__dirname, "preload.cjs");
const IVORY = "#FAF8F4";
const POLL_MS = 30_000;

let target: Target | null = null;
let mainWindow: BrowserWindow | null = null;
let chooserWindow: BrowserWindow | null = null;
let quickWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let inbox: Inbox | null = null;
let seen: Set<string> | null = null;
let shortcutOk = false;

// Pages de l'app servies par boby://app/… et non file:// : le fusible GrantFileProtocolExtraPrivileges
// est coupé dans l'app empaquetée, et une origine propre se vérifie mieux (IPC, CSP 'self').
const PAGE_ORIGIN = "boby://app";
const PAGE_TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
protocol.registerSchemesAsPrivileged([{ scheme: "boby", privileges: { standard: true, secure: true } }]);

function pageUrl(file: string, query?: Record<string, string>): string {
  return `${PAGE_ORIGIN}/${file}${query ? `?${new URLSearchParams(query)}` : ""}`;
}

function servePages(): void {
  protocol.handle("boby", async (req) => {
    const u = new URL(req.url);
    const file = normalize(join(PAGES, decodeURIComponent(u.pathname)));
    const type = PAGE_TYPES[extname(file)];
    if (u.host !== "app" || !file.startsWith(PAGES + sep) || !type) return new Response("", { status: 404 });
    try {
      return new Response(await readFile(file), { headers: { "content-type": type } });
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
    backgroundColor: IVORY,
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
  // « Réessayer » depuis la page d'état : pour boby sur ce Mac, relancer aussi le serveur.
  win.webContents.on("will-navigate", (event) => {
    if (target?.id === "local" && win.webContents.getURL().startsWith(PAGE_ORIGIN)) {
      event.preventDefault();
      openTarget();
    }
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
  if (target) void win.loadURL(pageUrl("offline.html", { etat, cible: target.label, url: `${target.origin}/` }));
}

function openTarget(): void {
  if (!target) return showChooser();
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createMainWindow();
  const win = mainWindow;
  if (target.id !== "local") return void win.loadURL(`${target.origin}/`);
  // boby sur ce Mac : démarré par l'app s'il ne répond pas déjà.
  showStatus(win, "demarrage");
  // Abandon du serveur : prévenir la fenêtre principale du moment (elle a pu être fermée puis rouverte).
  const gaveUp = (): void => {
    if (mainWindow && !mainWindow.isDestroyed() && target?.id === "local") showStatus(mainWindow, "injoignable");
  };
  void ensureLocalServer(gaveUp).then((ok) => {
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

// shortcut: pilote l'interface v2 par ses libellés (« À valider », ⌘N) faute de lien
// profond ; à remplacer par une route `?nav=inbox` côté web quand elle existera.
async function openInbox(): Promise<void> {
  const win = showMain();
  const wc = win && (await bobyPage(win));
  if (!wc) return;
  await wc.executeJavaScript(`(() => {
    const b = [...document.querySelectorAll('nav[aria-label="Espaces"] button')].find((x) => x.querySelector("span")?.textContent === "À valider");
    if (b) b.click();
    return Boolean(b);
  })()`);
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

/** Envoie la demande dans une nouvelle conversation ; faux si elle n'a pas pu partir (le texte est alors gardé). */
async function sendRequest(text: string): Promise<boolean> {
  const win = showMain();
  const wc = win && (await bobyPage(win));
  if (!wc || !target) return false;
  const created = conversationCreated(wc, target.origin, 8000);
  // Le composer courant perd le focus d'abord : seul celui de la nouvelle conversation peut le reprendre.
  await wc.executeJavaScript(`document.activeElement?.blur(); window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", metaKey: true, bubbles: true }));`);
  if (!(await created)) return false;
  const ready = await wc.executeJavaScript(`new Promise((resolve) => {
    const t0 = Date.now();
    const poll = () => {
      const el = document.activeElement;
      if (el instanceof HTMLTextAreaElement && el.value === "") return resolve(true);
      if (Date.now() - t0 > 4000) return resolve(false);
      setTimeout(poll, 50);
    };
    poll();
  })`);
  if (!ready) return false;
  // Si le composer n'envoie pas (aucune IA choisie, confirmation de coût…), la demande reste
  // écrite dans le composer de la fenêtre boby, au premier plan : elle n'est pas perdue.
  await wc.insertText(text);
  wc.sendInputEvent({ type: "keyDown", keyCode: "Return" });
  wc.sendInputEvent({ type: "char", keyCode: "\r" });
  wc.sendInputEvent({ type: "keyUp", keyCode: "Return" });
  return true;
}

// --- Pages locales (choix de la cible, saisie rapide) ---------------------

function localWindow(file: string, opts: Electron.BrowserWindowConstructorOptions): BrowserWindow {
  const win = new BrowserWindow({
    ...opts,
    backgroundColor: opts.transparent ? undefined : IVORY,
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: PRELOAD },
  });
  hardenContents(win.webContents);
  win.once("ready-to-show", () => win.show());
  void win.loadURL(pageUrl(file));
  return win;
}

function showChooser(): void {
  if (chooserWindow && !chooserWindow.isDestroyed()) return chooserWindow.focus();
  chooserWindow = localWindow("choose.html", { width: 520, height: 380, resizable: false, titleBarStyle: "hiddenInset", title: "Choisir mon boby" });
  chooserWindow.on("closed", () => (chooserWindow = null));
}

function toggleQuickEntry(): void {
  if (quickWindow && !quickWindow.isDestroyed() && quickWindow.isVisible()) return quickWindow.hide();
  showQuickEntry();
}

function showQuickEntry(): void {
  if (!quickWindow || quickWindow.isDestroyed()) {
    quickWindow = localWindow("quick.html", {
      frame: false, resizable: false, movable: false, alwaysOnTop: true, skipTaskbar: true, fullscreenable: false,
      transparent: true, vibrancy: "popover", visualEffectState: "active", roundedCorners: true, hasShadow: true,
    });
    quickWindow.on("blur", () => quickWindow?.hide());
  }
  quickWindow.setBounds(quickEntryBounds(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea));
  quickWindow.show();
  quickWindow.focus();
}

/** Seules nos pages locales (boby://app/…) parlent au processus principal. */
function fromLocalPage(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent, page: string): boolean {
  const url = event.senderFrame?.url ?? "";
  return url.split("?")[0] === pageUrl(page);
}

function wireIpc(): void {
  ipcMain.handle("boby:targets", (e) => (fromLocalPage(e, "choose.html") ? { current: target?.id ?? null, targets: Object.values(TARGETS) } : null));
  ipcMain.on("boby:choose", (e, id: unknown) => {
    if (!fromLocalPage(e, "choose.html")) return;
    const next = parseTargetConfig({ target: id });
    if (!next) return;
    const changed = next.id !== target?.id;
    target = next;
    writeUserFile("target.json", serializeTargetConfig(next));
    chooserWindow?.close();
    if (changed) {
      inbox = null;
      seen = null;
      updateCounters();
    }
    if (changed && next.id !== "local") void stopLocalServer();
    if (changed || !mainWindow) openTarget();
    showMain();
  });
  ipcMain.handle("boby:quick-submit", async (e, raw: unknown) => {
    if (!fromLocalPage(e, "quick.html")) return false;
    const text = quickEntryText(raw);
    if (!text) return false;
    const sent = await sendRequest(text);
    // Échec : la saisie revient avec son texte, rien n'est perdu.
    if (!sent) showQuickEntry();
    return sent;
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
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: "Une IA demande votre accord", body: title, silent: false });
  n.on("click", () => void openInbox());
  n.show();
}

function updateCounters(): void {
  const total = inbox?.total ?? 0;
  app.dock?.setBadge(badgeText(total));
  if (tray) {
    tray.setTitle(total > 0 ? ` ${badgeText(total)}` : "");
    tray.setToolTip(total > 0 ? `boby : ${total} à valider` : "boby");
    tray.setContextMenu(trayMenu(total));
  }
}

function trayMenu(total: number): Menu {
  return Menu.buildFromTemplate([
    { label: total > 0 ? `À valider (${total})` : "À valider", click: () => void openInbox() },
    { label: "Nouvelle demande…", accelerator: shortcutOk ? QUICK_ENTRY_SHORTCUT : undefined, click: toggleQuickEntry },
    { type: "separator" },
    { label: "Ouvrir boby", click: () => showMain() },
    { label: "Changer de boby…", click: showChooser },
    { type: "separator" },
    { label: "Quitter boby", role: "quit" },
  ]);
}

// --- Menus ----------------------------------------------------------------

function appMenu(): Menu {
  const dev = !app.isPackaged;
  const template: MenuItemConstructorOptions[] = [
    {
      label: "boby",
      submenu: [
        { label: "À propos de boby", role: "about" },
        { type: "separator" },
        { label: "Nouvelle demande…", accelerator: shortcutOk ? QUICK_ENTRY_SHORTCUT : undefined, click: toggleQuickEntry },
        { label: "À valider", click: () => void openInbox() },
        { label: "Changer de boby…", click: showChooser },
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
    if (quit === "fait" || (quit === "non" && !ownsServer())) return;
    // Toute demande de fermeture attend la fin de l'arrêt, sinon le SIGKILL de secours partirait avec l'app.
    e.preventDefault();
    if (quit === "arret") return;
    quit = "arret";
    void stopLocalServer().finally(() => {
      quit = "fait";
      app.quit();
    });
  });
  void app.whenReady().then(() => {
    target = parseTargetConfig(readJson("target.json"));
    servePages();
    hardenSession();
    wireIpc();
    shortcutOk = registerQuickEntry(globalShortcut, QUICK_ENTRY_SHORTCUT, toggleQuickEntry);
    Menu.setApplicationMenu(appMenu());
    const icon = nativeImage.createFromPath(join(ROOT, "assets", "trayTemplate.png"));
    icon.setTemplateImage(true);
    tray = new Tray(icon);
    updateCounters();
    if (target) openTarget();
    else showChooser();
    void refreshInbox();
    setInterval(() => void refreshInbox(), POLL_MS);
  });
}
