// boby pour Mac : processus principal Electron.
// Ouvre le boby choisi (en ligne ou sur ce Mac) dans une fenêtre native durcie,
// avec menus français et une seule instance.
// Aucune API n'est exposée à la page boby : elle tourne comme dans un navigateur.

import { app, BrowserWindow, ipcMain, Menu, session, shell, systemPreferences, type MenuItemConstructorOptions, type WebContents } from "electron";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { navigationAllowed, permissionAllowed, windowOpenDecision } from "./policy.ts";
import { parseTargetConfig, serializeTargetConfig, TARGETS, type Target } from "./target.ts";

const ROOT = join(__dirname, "..");
const PAGES = join(ROOT, "pages");
const PRELOAD = join(__dirname, "preload.cjs");
const IVORY = "#FAF8F4";

let target: Target | null = null;
let mainWindow: BrowserWindow | null = null;
let chooserWindow: BrowserWindow | null = null;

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
  const win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 900,
    minHeight: 600,
    title: "boby",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 18 },
    backgroundColor: IVORY,
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: true },
  });
  hardenContents(win.webContents);
  win.webContents.on("did-finish-load", () => {
    if (target && navigationAllowed(target.origin, win.webContents.getURL())) void win.webContents.insertCSS(TITLEBAR_CSS);
  });
  win.once("ready-to-show", () => win.show());
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });
  return win;
}

function openTarget(): void {
  if (!target) return showChooser();
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createMainWindow();
  void mainWindow.loadURL(`${target.origin}/`);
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

// --- Page locale : choix de la cible -------------------------------------

function localWindow(file: string, opts: Electron.BrowserWindowConstructorOptions): BrowserWindow {
  const win = new BrowserWindow({
    ...opts,
    backgroundColor: opts.transparent ? undefined : IVORY,
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: PRELOAD },
  });
  hardenContents(win.webContents);
  win.once("ready-to-show", () => win.show());
  void win.loadFile(join(PAGES, file));
  return win;
}

function showChooser(): void {
  if (chooserWindow && !chooserWindow.isDestroyed()) return chooserWindow.focus();
  chooserWindow = localWindow("choose.html", { width: 520, height: 380, resizable: false, titleBarStyle: "hiddenInset", title: "Choisir mon boby" });
  chooserWindow.on("closed", () => (chooserWindow = null));
}

/** Seules nos pages locales (file://…/pages/) parlent au processus principal. */
function fromLocalPage(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent, page: string): boolean {
  const url = event.senderFrame?.url ?? "";
  return url.startsWith("file://") && url.split("?")[0].endsWith(`/pages/${page}`);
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
    if (changed || !mainWindow) openTarget();
    showMain();
  });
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
      submenu: [{ label: "Ouvrir boby dans le navigateur", click: () => target && void shell.openExternal(`${target.origin}/`) }],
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
  // Fenêtres fermées : l'app reste ouverte, comme Mail (le Dock la rouvre).
  app.on("window-all-closed", () => {});
  void app.whenReady().then(() => {
    target = parseTargetConfig(readJson("target.json"));
    hardenSession();
    wireIpc();
    Menu.setApplicationMenu(appMenu());
    if (target) openTarget();
    else showChooser();
  });
}
